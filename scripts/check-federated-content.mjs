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
// scripts/federated-pin-baselines.json. An entry that ships its whole repository
// is compared by the root tree; an entry that ships one folder ("git-subdir") is
// compared by that folder's tree. Either is everything the plugin ships, a folder
// added later included. A git tree SHA is a hash of the content beneath it, so an
// equal SHA is proof of byte-identity, not evidence of it.
//
// The no-edit property for legitimate re-tags is kept on purpose: re-creating a
// tag over IDENTICAL content resolves to the same root tree and passes
// untouched. Only a repoint that actually changes the content fails.
//
// A commit pin cannot move, but GitHub also serves a commit that exists only in a
// fork, which a tag cannot point at without write access to the repository. So a
// commit pin must also be in the history of the repository's default branch.

import { commitPinVersion, readSource } from './federated-source.mjs';

const DEFAULT_API_BASE = 'https://api.github.com';

function headers() {
  const h = { 'User-Agent': 'opum-marketplace-ci', Accept: 'application/vnd.github+json' };
  // Unauthenticated is 60 requests/hour and this spends 3 per entry, more for a folder. CI has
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
// Returns {tree, commit, answered}, or {error}.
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

  return commitTree(apiBase, repo, commitSha);
}

// commit -> root tree. {tree, commit, answered} or {error}; `answered` is the
// commit id GitHub says it returned.
async function commitTree(apiBase, repo, commitSha) {
  const commitRes = await get(apiBase, `/repos/${repo}/git/commits/${commitSha}`);
  if (commitRes.error) return { error: commitRes.error };
  const rootTree = commitRes.json.tree?.sha;
  if (!rootTree) return { error: `commit ${commitSha} in ${repo} has no tree` };

  return { tree: rootTree, commit: commitSha, answered: commitRes.json.sha };
}

// root tree -> the tree of the folder at `path`, one name at a time. Only a
// complete listing with a folder of that name is read; anything else is an error.
async function folderTree(apiBase, repo, rootTree, path) {
  let tree = rootTree;
  for (const name of path.split('/')) {
    const res = await get(apiBase, `/repos/${repo}/git/trees/${tree}`);
    if (res.error) return { error: res.error };
    if (!Array.isArray(res.json?.tree) || res.json.truncated !== false) {
      return { error: `tree ${tree} in ${repo} was not returned as a complete listing` };
    }
    const found = res.json.tree.find((e) => e.path === name);
    if (!found) return { error: `there is no folder "${path}" in ${repo}: "${name}" is missing` };
    if (found.type !== 'tree' || typeof found.sha !== 'string') {
      return { error: `"${path}" in ${repo} is not a folder: "${name}" is a ${found.type}` };
    }
    tree = found.sha;
  }
  const problem = await linkInside(apiBase, repo, tree, path);
  return problem ? { error: problem } : { tree };
}

// null when the folder holds no symbolic link, else the problem. A link's target
// can lie outside the folder, so the folder's tree would not cover what it reads.
async function linkInside(apiBase, repo, tree, path) {
  const res = await get(apiBase, `/repos/${repo}/git/trees/${tree}?recursive=1`);
  if (res.error) return res.error;
  const all = res.json?.tree;
  if (!Array.isArray(all) || res.json.truncated !== false || !all.every((e) => typeof e.mode === 'string')) {
    return `the files of "${path}" in ${repo} were not returned as a complete listing`;
  }
  const link = all.find((e) => e.mode === '120000');
  return link ? `"${path}" in ${repo} holds a symbolic link, "${link.path}", whose target may lie outside the folder` : null;
}

// null when the commit is the head of the default branch or an ancestor of it,
// else the problem. The branch head is read first, so that a tag with the
// branch's name cannot stand in for it in the compare.
async function outsideHistory(apiBase, repo, sha) {
  const meta = await get(apiBase, `/repos/${repo}`);
  if (meta.error) return meta.error;
  const branch = meta.json?.default_branch;
  if (typeof branch !== 'string' || !branch) return `${repo} did not name its default branch`;
  const ref = await get(apiBase, `/repos/${repo}/git/ref/heads/${branch.split('/').map(encodeURIComponent).join('/')}`);
  if (ref.error) return ref.error;
  const head = ref.json?.object?.sha;
  if (typeof head !== 'string' || !head) return `${repo} did not give the head of ${branch}`;
  const cmp = await get(apiBase, `/repos/${repo}/compare/${head}...${sha}?per_page=1`);
  if (cmp.error) return cmp.error;
  const { status, merge_base_commit: base } = cmp.json ?? {};
  if ((status !== 'identical' && status !== 'behind') || base?.sha !== sha) {
    return `commit ${sha} is not in the history of ${repo}'s default branch ${branch} (compare answered "${status}"). Pin a commit that the branch contains.`;
  }
  return null;
}

// What the entry's source ships: the tree to compare, or {error}.
async function shippedTree(apiBase, s) {
  let got;
  if (s.sha) {
    got = await commitTree(apiBase, s.repo, s.sha);
    if (got.error) return got;
    if (got.answered !== s.sha) return { error: `asked ${s.repo} for commit ${s.sha} and it answered with ${got.answered}` };
    const outside = await outsideHistory(apiBase, s.repo, s.sha);
    if (outside) return { error: outside };
  } else {
    got = await resolveTree(apiBase, s.repo, s.ref);
    if (got.error) return got;
  }
  return s.path ? folderTree(apiBase, s.repo, got.tree, s.path) : got;
}

// null = the entry is good; a string = the problem.
export async function checkEntry(p, baselines, apiBase = DEFAULT_API_BASE) {
  // The source is read by the same function as in the pin checker, so no entry
  // can be checked by one of them and passed over by the other (OMARK-57, OMARK-117).
  const s = readSource(p.source);
  if (s.error) return `${p.name}: ${s.error}`;

  const at = s.ref ?? s.sha;
  const kind = s.path ? `tree of the folder "${s.path}"` : 'root tree';
  const baseline = baselines[p.name];
  if (!baseline) {
    return `${p.name}: pinned to ${at} but scripts/federated-pin-baselines.json records no verified content for it. Resolve the ${kind} at ${at}, confirm the content is what you mean to ship, and record it as "tree" - an unrecorded pin cannot be told apart from a repointed one.`;
  }
  if (s.ref && baseline.ref !== s.ref) {
    return `${p.name}: pin moved to ${s.ref} but the recorded baseline is still for ${baseline.ref}. Re-verify the new tag's content and update scripts/federated-pin-baselines.json in the same change that moves the pin.`;
  }
  // The baseline says exactly what the list pins: a key that only one of them has is a difference.
  for (const key of ['ref', 'sha', 'path']) {
    if (baseline[key] !== s[key]) {
      return `${p.name}: the list and the baseline differ in "${key}" (list ${JSON.stringify(s[key]) ?? 'none'}, baseline ${JSON.stringify(baseline[key]) ?? 'none'}). Re-verify the content and record what the list pins.`;
    }
  }
  if (s.sha) {
    const v = commitPinVersion(s, baseline);
    if (v.error) return `${p.name}: ${v.error}`;
  }

  // A baseline that cannot be compared is an error: an entry that compared
  // nothing would still be counted as verified (OMARK-96, OMARK-93 review NIT 5).
  if ('trees' in baseline) {
    return `${p.name}: the baseline for ${at} has a leftover "trees" key, which is no longer read. Remove it and record "tree", the ${kind} SHA of the commit ${at} peels to, in scripts/federated-pin-baselines.json.`;
  }
  if (typeof baseline.tree !== 'string' || !/^[0-9a-f]{40}$/.test(baseline.tree)) {
    return `${p.name}: the baseline for ${at} has no valid tree, so there is nothing to compare. Record "tree", the ${kind} SHA (40 lowercase hex characters) of the commit ${at} peels to, in scripts/federated-pin-baselines.json.`;
  }
  const got = await shippedTree(apiBase, s);
  if (got.error) return `${p.name}: ${got.error}`;
  if (got.tree !== baseline.tree) {
    if (s.path) {
      return `${p.name}: ${at} in ${s.repo} has the tree ${got.tree} for the folder "${s.path}", but the verified baseline is ${baseline.tree}. Re-verify the content and update the baseline deliberately; do not update it to make this check pass.`;
    }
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
