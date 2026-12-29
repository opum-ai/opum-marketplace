#!/usr/bin/env node
// Regression test for ../check-federated-pins.mjs. Proves the guard actually
// fails on the v0.4.3-shaped defect (ref names one version, plugin.json
// declares another) and passes when they agree - a guard that cannot fail
// has the shape of a gate without the effect. No network: serves fixtures
// from a local server and points the checker at it via FEDERATED_PIN_RAW_BASE.
import { createServer } from 'node:http';
import { checkMarketplace } from '../check-federated-pins.mjs';
import { readSource } from '../federated-source.mjs';

// OMARK-57: checkMarketplace now returns { problems, checked/verified, skipped }
// so the CLI can report what it actually measured. These cases assert the
// problem list only; the report itself is covered by report.test.mjs.
const problemsOf = async (...a) => (await checkMarketplace(...a)).problems;


const entry = (name, repo, ref) => ({ name, source: { source: 'url', url: `https://github.com/${repo}.git`, ref } });

const fixtures = {
  '/opum-ai/good-cli/v1.2.3/.claude-plugin/plugin.json': { version: '1.2.3' },
  // The real defect's shape: the tag is v0.4.3 but plugin.json never moved off 0.4.2.
  '/opum-ai/stale-cli/v0.4.3/.claude-plugin/plugin.json': { version: '0.4.2' },
  '/opum-ai/broken-cli/v1.0.0/.claude-plugin/plugin.json': 'not json',
  // Folder entries: the root has another version than the folder, so reading the wrong file shows.
  [`/opum-ai/good-cli/${'a'.repeat(40)}/plugins/tool/.claude-plugin/plugin.json`]: { version: '2.0.0' },
  '/opum-ai/good-cli/v1.2.3/plugins/tool/.claude-plugin/plugin.json': { version: '9.9.9' },
  '/opum-ai/good-cli/v9.9.9/plugins/tool/.claude-plugin/plugin.json': { version: '9.9.9' },
};

const server = createServer((req, res) => {
  const body = fixtures[req.url];
  if (body === undefined) {
    res.writeHead(404);
    res.end();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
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

await new Promise((resolve) => server.listen(0, resolve));
const { port } = server.address();
process.env.FEDERATED_PIN_RAW_BASE = `http://127.0.0.1:${port}`;

try {
  let problems = await problemsOf({
    plugins: [entry('good', 'opum-ai/good-cli', 'v1.2.3')],
  });
  problems.length === 0
    ? ok('a pin matching its plugin.json version passes')
    : bad(`good pin flagged: ${JSON.stringify(problems)}`);

  problems = await problemsOf({
    plugins: [entry('stale', 'opum-ai/stale-cli', 'v0.4.3')],
  });
  problems.length === 1 && /pinned to v0.4.3 but its plugin.json version is "0.4.2"/.test(problems[0])
    ? ok('a stale plugin.json (the real v0.4.3 defect) is caught')
    : bad(`stale pin not caught: ${JSON.stringify(problems)}`);

  // OMARK-117: nothing is skipped. Each of these is a problem that names the
  // entry. The fixture server serves good-cli at v1.2.3, so a checker that read
  // one of the look-alike URLs as that repository would report no problem.
  const good = 'https://github.com/opum-ai/good-cli.git';
  const url = (u, extra = {}) => ({ source: 'url', url: u, ref: 'v1.2.3', ...extra });
  for (const [label, source, needle] of [
    ['a "github" source', { source: 'github', repo: 'opum-ai/good-cli', ref: 'v1.2.3' }, /needs an SSH key/],
    ['a foreign host', url('https://example.com/opum-ai/good-cli.git'), /is not exactly https/],
    ['a host that only starts like GitHub', url('https://github.com.example.com/opum-ai/good-cli.git'), /is not exactly https/],
    ['a user name before the host', url('https://x@github.com/opum-ai/good-cli.git'), /is not exactly https/],
    ['http', url('http://github.com/opum-ai/good-cli.git'), /is not exactly https/],
    ['an SSH address', url('git@github.com:opum-ai/good-cli.git'), /is not exactly https/],
    ['a URL without .git', url('https://github.com/opum-ai/good-cli'), /is not exactly https/],
    ['a longer path', url('https://github.com/opum-ai/good-cli/x.git'), /is not exactly https/],
    ['a trailing newline', url(`${good}\n`), /is not exactly https/],
    ['a sha beside the tag', url(good, { sha: 'deadbeef' }), /nothing here checks: sha/],
    ['a sha and no ref', { source: 'url', url: good, sha: 'deadbeef' }, /nothing here checks: sha/],
    ['no ref', { source: 'url', url: good }, /is not a release tag/],
    ['a branch pin', url(good, { ref: 'main' }), /is not a release tag/],
    ['a tag without its "v"', url(good, { ref: '1.2.3' }), /is not a release tag/],
    ['another source kind', { source: 'npm', package: 'x' }, /is not "url" or "git-subdir"/],
    ['a local path', './', /not a federated source object/],
  ]) {
    problems = await problemsOf({ plugins: [{ name: 'odd', source }] });
    problems.length === 1 && problems[0].startsWith('odd: ') && needle.test(problems[0])
      ? ok(`${label} fails by name`)
      : bad(`${label} not caught: ${JSON.stringify(problems)}`);
  }

  // OMARK-119: the folder forms. Each accepted form, and each refusal by its own words.
  const C = 'a'.repeat(40);
  const dir = (extra) => ({ source: 'git-subdir', url: good, path: 'plugins/tool', ...extra });
  for (const [label, source, want] of [
    ['url + ref', url(good), { repo: 'opum-ai/good-cli', ref: 'v1.2.3' }],
    ['git-subdir + sha', dir({ sha: C }), { repo: 'opum-ai/good-cli', path: 'plugins/tool', sha: C }],
    ['git-subdir + ref', dir({ ref: 'v1.2.3' }), { repo: 'opum-ai/good-cli', path: 'plugins/tool', ref: 'v1.2.3' }],
    ['a hidden folder', dir({ path: '.plugin', sha: C }), { repo: 'opum-ai/good-cli', path: '.plugin', sha: C }],
  ]) {
    const got = readSource(source);
    JSON.stringify(got) === JSON.stringify(want) ? ok(`${label} is read`) : bad(`${label}: ${JSON.stringify(got)}`);
  }
  const badPath = /^path .* is not a folder inside the repository/;
  for (const [label, source, needle] of [
    ['both ref and sha', dir({ sha: C, ref: 'v1.2.3' }), /both "ref" and "sha"/],
    ['neither ref nor sha', dir({}), /neither "sha" nor "ref"/],
    ['no path', { source: 'git-subdir', url: good, sha: C }, badPath],
    ...['', '.', './', './tool', 'a/./b', '..', 'a/../b', '/a', 'a/', 'a//b', 'a b', 'a?ref=x', 'a%2e', 'a#b', 'a\\b', ['a']].map((path) => [
      `the path ${JSON.stringify(path)}`, dir({ path, sha: C }), badPath,
    ]),
    ['a short sha', dir({ sha: C.slice(0, 12) }), /not a full commit id/],
    ['an upper-case sha', dir({ sha: C.toUpperCase() }), /not a full commit id/],
    ['a sha that is not a string', dir({ sha: [C] }), /not a full commit id/],
    ['an empty sha beside no ref', dir({ sha: '' }), /not a full commit id/],
    ['a branch ref on a folder', dir({ ref: 'main' }), /is not a release tag/],
    ['an unknown key on a folder', dir({ sha: C, branch: 'dev' }), /nothing here checks: branch/],
    ['a foreign host on a folder', dir({ sha: C, url: 'https://example.com/o/r.git' }), /is not exactly https/],
    ['a path beside url + ref', url(good, { path: 'plugins/tool' }), /nothing here checks: path/],
  ]) {
    const got = readSource(source);
    needle.test(got.error ?? '') ? ok(`${label} is refused by name`) : bad(`${label}: ${JSON.stringify(got)}`);
  }

  // The version of a folder entry is read in the folder; a commit pin's comes from the baseline.
  const byCommit = { plugins: [{ name: 'tool', source: dir({ sha: C }) }] };
  const base = (extra) => ({ tool: { sha: C, path: 'plugins/tool', version: '2.0.0', ...extra } });
  for (const [label, baselines, needle] of [
    ['a commit pin at the recorded version passes', base(), null],
    ['another version in the folder is caught', base({ version: '2.0.1' }), /records version 2\.0\.1 .* declares "2\.0\.0"/],
    ['no baseline', {}, /no baseline for folder/],
    ['a baseline for another commit', base({ sha: 'b'.repeat(40) }), /no baseline for folder/],
    ['a baseline for another folder', base({ path: 'plugins' }), /no baseline for folder/],
    ['a baseline without version', base({ version: undefined }), /no valid "version"/],
    ['a baseline version that is not x.y.z', base({ version: '2.0' }), /no valid "version"/],
  ]) {
    problems = await problemsOf(byCommit, baselines);
    (needle ? problems.length === 1 && needle.test(problems[0]) : problems.length === 0)
      ? ok(label)
      : bad(`${label}: ${JSON.stringify(problems)}`);
  }
  problems = await problemsOf({ plugins: [{ name: 'tool', source: dir({ ref: 'v1.2.3' }) }] });
  problems.length === 1 && /version is "9\.9\.9"/.test(problems[0])
    ? ok('a tag pin on a folder compares the folder version with the tag')
    : bad(`folder tag pin: ${JSON.stringify(problems)}`);
  problems = await problemsOf({ plugins: [{ name: 'tool', source: dir({ ref: 'v9.9.9' }) }] });
  problems.length === 0 ? ok('a tag pin on a folder with the tag version passes') : bad(`folder tag pin: ${JSON.stringify(problems)}`);

  problems = await problemsOf({ plugins: [] });
  problems.length === 1 && /nothing was checked/.test(problems[0])
    ? ok('an empty list fails')
    : bad(`empty list: ${JSON.stringify(problems)}`);

  problems = await problemsOf({
    plugins: [entry('missing', 'opum-ai/nope', 'v9.9.9')],
  });
  problems.length === 1 && /HTTP 404/.test(problems[0])
    ? ok('an unfetchable pin fails, not passes silently')
    : bad(`unfetchable pin: ${JSON.stringify(problems)}`);

  problems = await problemsOf({
    plugins: [entry('broken', 'opum-ai/broken-cli', 'v1.0.0')],
  });
  problems.length === 1 && /not valid JSON/.test(problems[0])
    ? ok('invalid JSON at the ref fails, not passes silently')
    : bad(`invalid JSON case: ${JSON.stringify(problems)}`);
} finally {
  server.close();
}

console.log('');
console.log(`passed ${pass}, failed ${fail}`);
process.exit(fail === 0 ? 0 : 1);
