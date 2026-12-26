#!/usr/bin/env node
// Fails when a federated entry's pinned tag no longer resolves to the content
// we recorded having verified.
//
// The gap this closes: check-federated-pins.mjs asks "does this tag resolve,
// and does its plugin.json declare the version the pin names". Both stay true
// when a tag is deleted and recreated over different content, because the pin
// is by tag NAME and a tag name is mutable. Every consumer silently follows
// the move. That is not hypothetical - lore-cli and quest-cli both had v0.6.0
// destroyed and recreated on 2026-09-10/11 (OMARK-43). The content turned out
// to be unchanged, and nothing in CI could have told us if it had not been.
//
// So this check resolves the chain the way you would by hand -
//   refs/tags/<ref> -> tag object -> commit -> root tree
// - and compares the root tree SHA against `tree` in
// scripts/federated-pin-baselines.json. Every entry ships its whole repository
// at the tag, so the root tree is everything a plugin ships, a folder added
// later included. A git tree SHA is a hash of the content beneath it, so an
// equal SHA is proof of byte-identity, not evidence of it.
//
// The no-edit property for legitimate re-tags is kept on purpose: re-creating a
// tag over IDENTICAL content resolves to the same root tree and passes
// untouched. Only a repoint that actually changes the content fails.

import { readSource } from './federated-source.mjs';

const DEFAULT_API_BASE = 'https://api.github.com';

function headers() {
  const h = { 'User-Agent': 'opum-marketplace-ci', Accept: 'application/vnd.github+json' };
  // Unauthenticated is 60 requests/hour and this spends up to 3 per entry. CI has
  // GITHUB_TOKEN; locally, `GITHUB_TOKEN=$(gh auth token)` avoids the cliff.
  const token = process.env.GITHUB_TOKEN;
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

// Resolves one hop. Returns {json} or {error} - never throws, so a network
// problem reads as a named failure rather than a stack trace in CI.
async function get(apiBase, path) {
  let res;
  try {
    res = await fetch(`${apiBase}${path}`, { headers: headers() });
  } catch (e) {
    return { error: `could not reach ${path} (${e.message})` };
  }
  if (!res.ok) {
    return { error: `${path} returned HTTP ${res.status}` };
  }
  try {
    return { json: await res.json() };
  } catch {
    return { error: `${path} did not return valid JSON` };
  }
}

// tag ref -> tag object (if annotated) -> commit -> root tree.
// Returns {tree, commit}, or {error}.
export async function resolveTree(apiBase, repo, ref) {
  const tagName = ref.replace(/^refs\/tags\//, '');
  const refRes = await get(apiBase, `/repos/${repo}/git/ref/tags/${encodeURIComponent(tagName)}`);
  if (refRes.error) return { error: refRes.error };

  const obj = refRes.json.object || {};
  let commitSha = obj.sha;
  if (obj.type === 'tag') {
    // Annotated tag: peel it. A lightweight tag points straight at the commit.
    const tagRes = await get(apiBase, `/repos/${repo}/git/tags/${obj.sha}`);
    if (tagRes.error) return { error: tagRes.error };
    commitSha = tagRes.json.object?.sha;
  }
  if (!commitSha) return { error: `${ref} in ${repo} did not peel to a commit` };

  const commitRes = await get(apiBase, `/repos/${repo}/git/commits/${commitSha}`);
  if (commitRes.error) return { error: commitRes.error };
  const rootTree = commitRes.json.tree?.sha;
  if (!rootTree) return { error: `commit ${commitSha} in ${repo} has no tree` };

  return { tree: rootTree, commit: commitSha };
}

// null = the entry is good; a string = the problem.
export async function checkEntry(p, baselines, apiBase = DEFAULT_API_BASE) {
  // The source is read by the same function as in the pin checker, so no entry
  // can be checked by one of them and passed over by the other (OMARK-57, OMARK-117).
  const s = readSource(p.source);
  if (s.error) return `${p.name}: ${s.error}`;

  const baseline = baselines[p.name];
  if (!baseline) {
    return `${p.name}: pinned to ${s.ref} but scripts/federated-pin-baselines.json records no verified content for it. Resolve ${s.ref}'s root tree, confirm the content is what you mean to ship, and record it as "tree" - an unrecorded pin cannot be told apart from a repointed one.`;
  }
  if (baseline.ref !== s.ref) {
    return `${p.name}: pin moved to ${s.ref} but the recorded baseline is still for ${baseline.ref}. Re-verify the new tag's content and update scripts/federated-pin-baselines.json in the same change that moves the pin.`;
  }

  // A baseline that cannot be compared is an error: an entry that compared
  // nothing would still be counted as verified (OMARK-96, OMARK-93 review NIT 5).
  if ('trees' in baseline) {
    return `${p.name}: the baseline for ${s.ref} has a leftover "trees" key, which is no longer read. Remove it and record "tree", the root tree SHA of the commit ${s.ref} peels to, in scripts/federated-pin-baselines.json.`;
  }
  if (typeof baseline.tree !== 'string' || !/^[0-9a-f]{40}$/.test(baseline.tree)) {
    return `${p.name}: the baseline for ${s.ref} has no valid tree, so there is nothing to compare. Record "tree", the root tree SHA (40 lowercase hex characters) of the commit ${s.ref} peels to, in scripts/federated-pin-baselines.json.`;
  }
  const got = await resolveTree(apiBase, s.repo, s.ref);
  if (got.error) return `${p.name}: ${got.error}`;
  if (got.tree !== baseline.tree) {
    return `${p.name}: ${s.ref} in ${s.repo} now resolves to root tree ${got.tree}, but the verified baseline is ${baseline.tree}. The tag was repointed at different content - a tag name is mutable, so this moved without any change to this repository. Re-verify the content and update the baseline deliberately if the move was intended; do not update it to make this check pass.`;
  }
  return null;
}

export async function checkMarketplace(market, baselines, apiBase = DEFAULT_API_BASE) {
  const problems = [];
  const verified = [];
  for (const p of market.plugins) {
    const problem = await checkEntry(p, baselines, apiBase);
    if (problem) problems.push(problem);
    // verified means "this run resolved its root tree and it matched", not
    // "a baseline exists for it". The old code reported the baselines file's
    // KEYS, so it named entries as verified on a run that fetched none of them.
    else verified.push(p.name);
  }
  // The reverse direction: a baseline for a name the list does not have was not
  // compared with anything (OMARK-117).
  const listed = new Set(market.plugins.map((p) => p.name));
  for (const name of Object.keys(baselines)) {
    if (!name.startsWith('$') && !listed.has(name)) {
      problems.push(`${name}: scripts/federated-pin-baselines.json has a baseline, but the list has no entry of that name, so nothing was compared. Remove the baseline, or restore the entry.`);
    }
  }
  if (market.plugins.length === 0) problems.push('the list has no entries, so nothing was resolved');
  return { problems, verified };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFileSync } = await import('node:fs');
  const market = JSON.parse(readFileSync('.claude-plugin/marketplace.json', 'utf8'));
  const baselines = JSON.parse(readFileSync('scripts/federated-pin-baselines.json', 'utf8'));
  // Env override mirrors FEDERATED_PIN_RAW_BASE in the pin checker, and exists
  // for the same reason: without it the CLI path - where the summary is
  // composed - is unreachable by any test, which is exactly the gap OMARK-57
  // was filed about.
  const apiBase = process.env.FEDERATED_CONTENT_API_BASE || DEFAULT_API_BASE;
  const { problems, verified } = await checkMarketplace(market, baselines, apiBase);
  if (problems.length) {
    for (const p of problems) console.log(`::error::${p}`);
    process.exit(1);
  }
  console.log(`federated content OK (${verified.length} of ${market.plugins.length} entries resolved and matched their baseline: ${verified.join(', ')})`);
}
