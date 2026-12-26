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
  cpSync(resolve(import.meta.dirname, '..', 'install-without-key.mjs'), join(dir, 'scripts/install-without-key.mjs'));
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
