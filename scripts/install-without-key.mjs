#!/usr/bin/env node
// Installs every entry of THIS checkout's marketplace with the real `claude`, in
// an environment that has no SSH key, no token and an empty config, and fails
// unless each one is then listed at the version its tag names (OMARK-117).
//
// Without a key, `claude plugin install` failed for every "github" source with
// "Permission denied (publickey)". A shape check cannot see that; an install can.
//
// CLAUDE_BIN names the claude to run (default: `claude` on PATH). A .js/.cjs/.mjs
// path is run with this node, which is how a package installed with
// --ignore-scripts is started (its cli-wrapper.cjs).
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ssh is started with no config, no key file and no agent, so no key on this
// machine can make an SSH clone work.
const NO_KEY_SSH = 'ssh -F /dev/null -o IdentitiesOnly=yes -o IdentityFile=/dev/null -o IdentityAgent=none -o BatchMode=yes';

// Built from nothing, not copied from the caller: no token, no SSH_AUTH_SOCK,
// and an empty HOME, so no git config or credential helper of the caller's applies.
export function isolatedEnv(dir, from = process.env) {
  return {
    PATH: from.PATH ?? '',
    HOME: join(dir, 'home'),
    CLAUDE_CONFIG_DIR: join(dir, 'config'),
    DISABLE_AUTOUPDATER: '1',
    GIT_SSH_COMMAND: NO_KEY_SSH,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };
}

// run(args) -> {code, out}. Returns {problems, installed}: installed holds the
// names that installed AND are listed at the right version.
export async function installAll(market, run) {
  const problems = [];
  const expected = [];
  if (market.plugins.length === 0) return { problems: ['the list has no entries, so nothing was installed'], installed: [] };

  const added = await run(['plugin', 'marketplace', 'add', './']);
  if (added.code !== 0) return { problems: [`adding the marketplace from this checkout failed (exit ${added.code}): ${added.out.trim()}`], installed: [] };

  // The source form is not judged here (the checkers do that): every entry is
  // installed, so this stays evidence of what claude really does with the list.
  for (const p of market.plugins) {
    const res = await run(['plugin', 'install', `${p.name}@${market.name}`]);
    if (res.code !== 0) problems.push(`${p.name}: install failed (exit ${res.code}): ${res.out.trim()}`);
    else if (typeof p.source?.ref !== 'string') problems.push(`${p.name}: the entry has no ref, so there is no listed version to compare`);
    else expected.push({ name: p.name, version: p.source.ref.replace(/^v/, '') });
  }

  // What is listed is what counts: an install that exits 0 and leaves nothing
  // behind is not an install.
  const installed = [];
  const list = await run(['plugin', 'list', '--json']);
  let listed;
  try {
    listed = JSON.parse(list.out);
  } catch {
    listed = null;
  }
  if (list.code !== 0 || !Array.isArray(listed)) {
    problems.push(`claude plugin list --json did not return a list (exit ${list.code}): ${list.out.trim().slice(0, 500)}`);
    return { problems, installed };
  }
  for (const { name, version } of expected) {
    const found = listed.find((x) => x.id === `${name}@${market.name}`);
    if (!found) problems.push(`${name}: install exited 0 but it is not in the installed list`);
    else if (found.version !== version) problems.push(`${name}: installed version is "${found.version}", the list pins ${version}`);
    else installed.push(name);
  }
  return { problems, installed };
}

async function main() {
  const root = resolve(fileURLToPath(import.meta.url), '..', '..');
  const market = JSON.parse(readFileSync(join(root, '.claude-plugin/marketplace.json'), 'utf8'));
  const bin = process.env.CLAUDE_BIN || 'claude';
  const [cmd, pre] = /\.[cm]?js$/.test(bin) ? [process.execPath, [resolve(bin)]] : [bin, []];
  const dir = mkdtempSync(join(tmpdir(), 'install-without-key-'));
  mkdirSync(join(dir, 'home'));
  mkdirSync(join(dir, 'config'));
  const env = isolatedEnv(dir);
  const run = (args) =>
    new Promise((done) => {
      execFile(cmd, [...pre, ...args], { cwd: root, env, timeout: 180000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        const code = error ? (error.code ?? error.signal) : 0;
        // The list is parsed from stdout alone; a failure reports both streams.
        done({ code, out: error ? `${stdout}${stderr}` || error.message : stdout });
      });
    });

  try {
    const version = await run(['--version']);
    if (version.code !== 0) {
      console.log(`::error::claude did not start (${bin}, exit ${version.code}): ${version.out.trim()}`);
      return 1;
    }
    console.log(`claude ${version.out.trim()}`);
    const { problems, installed } = await installAll(market, run);
    for (const p of problems) console.log(`::error::${p.replace(/\r?\n/g, ' ')}`);
    console.log(`${installed.length} of ${market.plugins.length} installed without a key`);
    return problems.length === 0 && installed.length === market.plugins.length ? 0 : 1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// realpath on both sides: a guard that is silently false would exit 0 having
// installed nothing.
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  process.exit(await main());
}
