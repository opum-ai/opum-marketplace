#!/usr/bin/env node
// Regression test for ../install-without-key.mjs. No network and no real claude:
// a fake runner for the decisions, and a fake claude binary for the CLI block.
import { execFile } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { installAll, isolatedEnv } from '../install-without-key.mjs';

let pass = 0;
let fail = 0;
const ok = (label) => (pass++, console.log(`  ok   ${label}`));
const bad = (label, detail) => (fail++, console.log(`  FAIL ${label}: ${detail}`));

const entry = (name) => ({ name, source: { source: 'url', url: `https://github.com/opum-ai/${name}.git`, ref: 'v1.2.3' } });
const market = { name: 'opum', plugins: [entry('a'), entry('b')] };
const row = (name, version = '1.2.3') => ({ id: `${name}@opum`, version });

// A claude that succeeds, except where an override says otherwise.
const fake = ({ list = [row('a'), row('b')], fails = [], listOut } = {}) => async (args) => {
  const line = args.join(' ');
  if (fails.includes(line)) return { code: 1, out: 'Permission denied (publickey)' };
  if (line === 'plugin list --json') return { code: 0, out: listOut ?? JSON.stringify(list) };
  return { code: 0, out: '' };
};

const cases = [
  ['every entry installed and listed passes', market, {}, 2, null],
  ['a failed install turns it red, by name', market, { fails: ['plugin install b@opum'], list: [row('a')] }, 1, /^b: install failed .*publickey/],
  ['an install that is not listed turns it red', market, { list: [row('a')] }, 1, /^b: .*not in the installed list/],
  ['the wrong version turns it red', market, { list: [row('a'), row('b', '1.2.2')] }, 1, /^b: installed version is "1\.2\.2", the list pins 1\.2\.3/],
  ['a failed marketplace add turns it red', market, { fails: ['plugin marketplace add ./'] }, 0, /adding the marketplace/],
  ['unreadable list output turns it red', market, { listOut: 'no plugins' }, 0, /did not return a list/],
  ['an entry with no ref turns it red', { name: 'opum', plugins: [entry('a'), { name: 'b', source: './' }] }, {}, 1, /^b: the entry has no ref/],
  ['an empty list turns it red', { name: 'opum', plugins: [] }, {}, 0, /nothing was installed/],
];
for (const [label, m, options, count, needle] of cases) {
  const { problems, installed } = await installAll(m, fake(options));
  const good = installed.length === count && (needle ? problems.length === 1 && needle.test(problems[0]) : problems.length === 0);
  good ? ok(label) : bad(label, JSON.stringify({ problems, installed }));
}

// OMARK-119: a commit pin is listed at the baseline's version and recorded at the pinned commit.
{
  const sha = 'a'.repeat(40);
  const pinned = { name: 'a', source: { source: 'git-subdir', url: 'https://github.com/opum-ai/a.git', path: 'plugin', sha } };
  const tagged = { name: 'a', source: { source: 'git-subdir', url: 'https://github.com/opum-ai/a.git', path: 'plugin', ref: 'v1.2.3' } };
  const baselines = { a: { sha, path: 'plugin', version: '1.2.3' } };
  const record = (...shas) => () => ({ plugins: { 'a@opum': shas.map((gitCommitSha) => ({ gitCommitSha })) } });
  const one = (plugin) => ({ name: 'opum', plugins: [plugin] });
  for (const [label, plugin, extra, list, needle] of [
    ['a commit pin recorded at the pinned commit passes', pinned, { baselines, records: record(sha) }, [row('a')], null],
    ['a tag pin on a folder needs no record', tagged, {}, [row('a')], null],
    ['another installed commit turns it red', pinned, { baselines, records: record('b'.repeat(40)) }, [row('a')], /^a: installed commit is "b+", the list pins a+$/],
    ['a second record at another commit turns it red', pinned, { baselines, records: record(sha, 'b'.repeat(40)) }, [row('a')], /installed commit is "b/],
    ['a record without a commit turns it red', pinned, { baselines, records: record(undefined) }, [row('a')], /installed commit is "undefined"/],
    ['no record of the plugin turns it red', pinned, { baselines, records: () => ({ plugins: {} }) }, [row('a')], /has no record of it/],
    ['an empty record turns it red', pinned, { baselines, records: record() }, [row('a')], /has no record of it/],
    ['an unreadable record file turns it red', pinned, { baselines, records: () => JSON.parse('{') }, [row('a')], /could not be read/],
    ['no record reader turns it red', pinned, { baselines }, [row('a')], /has no record of it/],
    ['a commit pin with no baseline turns it red', pinned, { records: record(sha) }, [row('a')], /^a: .*no baseline for folder/],
    ['the version is the baseline one', pinned, { baselines, records: record(sha) }, [row('a', '1.2.2')], /installed version is "1\.2\.2", the list pins 1\.2\.3/],
    ['a commit pin in a refused form turns it red', { name: 'a', source: { ...pinned.source, ref: 'v1.2.3' } }, { baselines, records: record(sha) }, [row('a')], /both "ref" and "sha"/],
  ]) {
    const { problems, installed } = await installAll(one(plugin), fake({ list }), extra);
    const good = needle ? installed.length === 0 && problems.length === 1 && needle.test(problems[0]) : installed.length === 1 && problems.length === 0;
    good ? ok(label) : bad(label, JSON.stringify({ problems, installed }));
  }
}

{
  const env = isolatedEnv('/x', { PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 't', GH_TOKEN: 't', ANTHROPIC_API_KEY: 'k', SSH_AUTH_SOCK: '/s' });
  const leaked = Object.keys(env).filter((k) => /TOKEN|KEY|SECRET|SSH_AUTH/.test(k));
  leaked.length === 0 && env.HOME !== '/h' && /IdentityAgent=none/.test(env.GIT_SSH_COMMAND) && env.DISABLE_AUTOUPDATER === '1'
    ? ok('the environment has no token, no agent and no SSH key')
    : bad('environment not isolated', JSON.stringify(env));
}

// The CLI block, as a subprocess: the script is copied into a fixture checkout.
const dir = mkdtempSync(join(tmpdir(), 'omark117-'));
try {
  mkdirSync(join(dir, '.claude-plugin'));
  mkdirSync(join(dir, 'scripts'));
  writeFileSync(join(dir, '.claude-plugin/marketplace.json'), JSON.stringify(market));
  for (const f of ['install-without-key.mjs', 'federated-source.mjs']) cpSync(resolve(import.meta.dirname, '..', f), join(dir, 'scripts', f));
  writeFileSync(join(dir, 'scripts/federated-pin-baselines.json'), '{}');
  const claude = (rows) => {
    const file = join(dir, 'claude.cjs');
    writeFileSync(file, `if (process.argv.includes('list')) console.log(${JSON.stringify(JSON.stringify(rows))});\n`);
    return file;
  };
  const run = async (rows) => {
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [join(dir, 'scripts/install-without-key.mjs')], { env: { ...process.env, CLAUDE_BIN: claude(rows) } });
      return { code: 0, out: stdout };
    } catch (e) {
      return { code: e.code, out: e.stdout };
    }
  };

  const sha = 'a'.repeat(40);
  const commitMarket = { name: 'opum', plugins: [{ name: 'a', source: { source: 'git-subdir', url: 'https://github.com/opum-ai/a.git', path: 'plugin', sha } }] };
  const commitRun = async (recorded) => {
    writeFileSync(join(dir, '.claude-plugin/marketplace.json'), JSON.stringify(commitMarket));
    writeFileSync(join(dir, 'scripts/federated-pin-baselines.json'), JSON.stringify({ a: { sha, path: 'plugin', version: '1.2.3' } }));
    const file = join(dir, 'claude.cjs');
    writeFileSync(file, `const fs = require('fs'), path = require('path');
const at = path.join(process.env.CLAUDE_CONFIG_DIR, 'plugins');
fs.mkdirSync(at, { recursive: true });
fs.writeFileSync(path.join(at, 'installed_plugins.json'), ${JSON.stringify(JSON.stringify({ plugins: { 'a@opum': [{ gitCommitSha: recorded }] } }))});
if (process.argv.includes('list')) console.log(${JSON.stringify(JSON.stringify([row('a')]))});
`);
    try {
      const { stdout } = await promisify(execFile)(process.execPath, [join(dir, 'scripts/install-without-key.mjs')], { env: { ...process.env, CLAUDE_BIN: file } });
      return { code: 0, out: stdout };
    } catch (e) {
      return { code: e.code, out: e.stdout };
    }
  };
  let c = await commitRun(sha);
  c.code === 0 && /1 of 1 installed/.test(c.out) ? ok('the command accepts the recorded pinned commit') : bad('command, commit pin', JSON.stringify(c));
  c = await commitRun('b'.repeat(40));
  c.code === 1 && /installed commit is/.test(c.out) ? ok('the command exits 1 on another recorded commit') : bad('command, other commit', JSON.stringify(c));
  writeFileSync(join(dir, '.claude-plugin/marketplace.json'), JSON.stringify(market));
  writeFileSync(join(dir, 'scripts/federated-pin-baselines.json'), '{}');

  let r = await run([row('a'), row('b')]);
  r.code === 0 && /2 of 2 installed without a key/.test(r.out)
    ? ok('the command prints the count and exits 0')
    : bad('command, all installed', JSON.stringify(r));

  r = await run([row('a')]);
  r.code === 1 && /1 of 2 installed without a key/.test(r.out)
    ? ok('the command exits 1 when fewer installed than the list has')
    : bad('command, one missing', JSON.stringify(r));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log('');
console.log(`passed ${pass}, failed ${fail}`);
process.exit(fail === 0 ? 0 : 1);
