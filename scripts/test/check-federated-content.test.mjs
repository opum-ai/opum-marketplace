#!/usr/bin/env node
// Regression test for ../check-federated-content.mjs. Proves the guard
// actually fails on a repointed tag, a stale baseline and a missing one - a
// guard that cannot fail has the shape of a gate without the effect. No
// network: serves a fake GitHub git-database API from a local server.
//
// The fixtures model the real chain, annotated tag included, because peeling
// the tag object is the step most likely to be got wrong and the step that
// silently "works" if you skip it on a lightweight tag.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { checkMarketplace } from '../check-federated-content.mjs';

// OMARK-57: checkMarketplace now returns { problems, checked/verified, skipped }
// so the CLI can report what it actually measured. These cases assert the
// problem list only; the report itself is covered by report.test.mjs.
const problemsOf = async (...a) => (await checkMarketplace(...a)).problems;

// As in git, the root tree SHA follows from everything beneath it, so a fixture
// that changes or adds one folder gets a different root tree without saying so.
const treeOf = (folders) =>
  createHash('sha1').update(JSON.stringify(Object.entries(folders).sort())).digest('hex');

const VERIFIED = { skills: 'skills-1', hooks: 'hooks-1' };
const TREE_VERIFIED = treeOf(VERIFIED);

// repo -> the chain its v1.0.0 resolves through.
const chain = (n, folders, annotated = true) => ({
  ...(annotated ? { tagObj: `tag${n}` } : {}),
  commit: `commit${n}`,
  tree: treeOf(folders),
});
const repos = {
  'opum-ai/steady-cli': chain(1, VERIFIED),
  // Same tag name, different skill content.
  'opum-ai/repointed-cli': chain(2, { ...VERIFIED, skills: 'skills-2' }),
  // Lightweight tag: the ref points straight at the commit, no tag object.
  'opum-ai/light-cli': chain(3, VERIFIED, false),
  // Same skill content, different hook code.
  'opum-ai/rehooked-cli': chain(4, { ...VERIFIED, hooks: 'hooks-2' }),
  // Everything verified is unchanged, and there is one folder more.
  'opum-ai/grown-cli': chain(5, { ...VERIFIED, agents: 'agents-1' }),
};

const server = createServer((req, res) => {
  const send = (body) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  for (const [repo, c] of Object.entries(repos)) {
    if (req.url === `/repos/${repo}/git/ref/tags/v1.0.0`) {
      return send({ object: c.tagObj ? { type: 'tag', sha: c.tagObj } : { type: 'commit', sha: c.commit } });
    }
    if (c.tagObj && req.url === `/repos/${repo}/git/tags/${c.tagObj}`) {
      return send({ object: { type: 'commit', sha: c.commit } });
    }
    if (req.url === `/repos/${repo}/git/commits/${c.commit}`) {
      return send({ tree: { sha: c.tree } });
    }
  }
  res.writeHead(404);
  res.end();
});

let pass = 0;
let fail = 0;
const ok = (label) => {
  pass++;
  console.log(`  ok   ${label}`);
};
const bad = (label) => {
  fail++;
  console.log(`  FAIL ${label}`);
};

const entry = (name, repo) => ({ name, source: { source: 'url', url: `https://github.com/${repo}.git`, ref: 'v1.0.0' } });
const baselineFor = (name, ref = 'v1.0.0') => ({ [name]: { ref, tree: TREE_VERIFIED } });

await new Promise((resolve) => server.listen(0, resolve));
const { port } = server.address();
const api = `http://127.0.0.1:${port}`;

// Runs one entry against one baseline record.
const run = (name, repo, baselines = baselineFor(name)) =>
  problemsOf({ plugins: [entry(name, repo)] }, baselines, api);

try {
  let problems = await run('steady', 'opum-ai/steady-cli');
  problems.length === 0
    ? ok('an unchanged tag still resolving to the verified root tree passes')
    : bad(`steady pin flagged: ${JSON.stringify(problems)}`);

  problems = await run('light', 'opum-ai/light-cli');
  problems.length === 0
    ? ok('a lightweight tag resolves without a tag object to peel')
    : bad(`lightweight tag mishandled: ${JSON.stringify(problems)}`);

  // The whole point of the guard.
  for (const [name, label] of [
    ['repointed', 'a tag repointed at different skill content is caught, naming both SHAs'],
    ['rehooked', 'a tag with the same skills and different hook code is caught, naming both SHAs'],
    ['grown', 'a tag with a new folder is caught, naming both SHAs'],
  ]) {
    const repo = `opum-ai/${name}-cli`;
    problems = await run(name, repo);
    problems.length === 1 &&
    /repointed at different content/.test(problems[0]) &&
    problems[0].includes(repos[repo].tree) &&
    problems[0].includes(TREE_VERIFIED)
      ? ok(label)
      : bad(`${name} tag not caught: ${JSON.stringify(problems)}`);
  }

  // A baseline that cannot be compared is an error, never a pass.
  for (const [shape, record] of [
    ['no tree', {}],
    ['an empty tree', { tree: '' }],
    ['a short tree', { tree: TREE_VERIFIED.slice(0, 12) }],
    ['an upper-case tree', { tree: TREE_VERIFIED.toUpperCase() }],
    ['a tree that is not a string', { tree: [TREE_VERIFIED] }],
  ]) {
    problems = await run('steady', 'opum-ai/steady-cli', { steady: { ref: 'v1.0.0', ...record } });
    problems.length === 1 && /no valid tree/.test(problems[0])
      ? ok(`a baseline with ${shape} fails instead of counting as verified`)
      : bad(`${shape} not caught: ${JSON.stringify(problems)}`);
  }

  for (const [shape, record] of [
    ['only a leftover trees key', { trees: { skills: 'skills-1' } }],
    ['a leftover trees key beside a matching tree', { tree: TREE_VERIFIED, trees: {} }],
  ]) {
    problems = await run('steady', 'opum-ai/steady-cli', { steady: { ref: 'v1.0.0', ...record } });
    problems.length === 1 && /leftover "trees" key/.test(problems[0]) && /root tree SHA/.test(problems[0])
      ? ok(`a baseline with ${shape} fails and says what to record`)
      : bad(`${shape} not caught: ${JSON.stringify(problems)}`);
  }

  problems = await run('steady', 'opum-ai/steady-cli', baselineFor('steady', 'v0.9.0'));
  problems.length === 1 && /baseline is still for v0\.9\.0/.test(problems[0])
    ? ok('a pin bumped past its baseline fails instead of checking the wrong tag')
    : bad(`stale baseline not caught: ${JSON.stringify(problems)}`);

  problems = await run('steady', 'opum-ai/steady-cli', {});
  problems.length === 1 && /records no verified content/.test(problems[0])
    ? ok('a v-pin with no baseline at all fails, so a new entry cannot skip the check')
    : bad(`missing baseline not caught: ${JSON.stringify(problems)}`);

  // OMARK-117: an entry this checker cannot read is a problem, with a baseline or without.
  for (const [shape, source] of [
    ['a "github" source', { source: 'github', repo: 'opum-ai/steady-cli', ref: 'v1.0.0' }],
    ['a branch pin', { source: 'url', url: 'https://github.com/opum-ai/steady-cli.git', ref: 'main' }],
    ['a local path', './'],
  ]) {
    problems = await problemsOf({ plugins: [{ name: 'odd', source }] }, baselineFor('odd'), api);
    problems.length === 1 && problems[0].startsWith('odd: ')
      ? ok(`${shape} fails by name`)
      : bad(`${shape} not caught: ${JSON.stringify(problems)}`);
  }

  problems = await run('steady', 'opum-ai/steady-cli', { $comment: ['x'], ...baselineFor('steady'), ...baselineFor('removed') });
  problems.length === 1 && /^removed: .*no entry of that name/.test(problems[0])
    ? ok('a baseline for an entry that the list does not have fails by name')
    : bad(`orphan baseline not caught: ${JSON.stringify(problems)}`);

  problems = await problemsOf({ plugins: [] }, {}, api);
  problems.length === 1 && /nothing was resolved/.test(problems[0])
    ? ok('an empty list fails')
    : bad(`empty list: ${JSON.stringify(problems)}`);

  problems = await run('gone', 'opum-ai/deleted-cli');
  problems.length === 1 && /HTTP 404/.test(problems[0])
    ? ok('an unresolvable tag fails, not passes silently')
    : bad(`unresolvable tag: ${JSON.stringify(problems)}`);
} finally {
  server.close();
}

console.log('');
console.log(`passed ${pass}, failed ${fail}`);
process.exit(fail === 0 ? 0 : 1);
