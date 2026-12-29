// Trial only, never merged (OMARK-121 step 5): new install, update, way back and offline
// install of opum-tasks in Claude Code and Codex, each in its own empty home.
//
//   node measure.mjs <work dir> <claude> <codex> <list repo> <old sha> <new sha>
//
// <old sha> is the list with the whole-repository pin, <new sha> the list with the folder pin.
// The clients use their normal source "opum-ai/opum-marketplace"; a url rewrite in the
// temporary git config serves it from a local copy whose "dev" branch this script moves.
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [workArg, claudeArg, codexArg, listArg, OLD, NEW] = process.argv.slice(2);
// Absolute paths: every command runs inside its scenario's folder.
const [work, claude, codex, listRepo] = [workArg, claudeArg, codexArg, listArg].map((p) => resolve(p));
const win = process.platform === 'win32';
const PIN = '41a813782133fe22494c621b24733cc401768d9c';
const NAME = 'opum-tasks@opum';
const results = {};

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

function home(id) {
  const root = join(work, id);
  if (existsSync(root)) throw new Error(`${root} already exists`);
  const dirs = Object.fromEntries(['home', 'cc', 'cx', 'npm', 'tmp', 'proj'].map((d) => [d, join(root, d)]));
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  const list = join(root, 'list.git');
  git('clone', '-q', '--bare', listRepo, list);
  git('-C', list, 'symbolic-ref', 'HEAD', 'refs/heads/dev');
  const back = git('-C', list, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', 'commit-tree', `${OLD}^{tree}`, '-p', NEW, '-m', 'way back');
  const at = { OLD, NEW, BACK: back };
  const config = join(dirs.home, '.gitconfig');
  const to = pathToFileURL(list).href;
  writeFileSync(config, `[url "${to}"]\n${['https://github.com/opum-ai/opum-marketplace.git', 'https://github.com/opum-ai/opum-marketplace', 'git@github.com:opum-ai/opum-marketplace.git'].map((u) => `\tinsteadOf = ${u}\n`).join('')}`);

  // Built from nothing: no token, no key, no agent, and every folder inside this scenario.
  const keep = win ? ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramData', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'] : [];
  const env = Object.fromEntries(keep.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
  Object.assign(env, {
    PATH: win ? process.env.PATH : [dirname(process.execPath), '/usr/bin', '/bin'].join(delimiter),
    HOME: dirs.home, USERPROFILE: dirs.home, APPDATA: join(dirs.home, 'AppData', 'Roaming'), LOCALAPPDATA: join(dirs.home, 'AppData', 'Local'),
    TMPDIR: dirs.tmp, TEMP: dirs.tmp, TMP: dirs.tmp,
    CLAUDE_CONFIG_DIR: dirs.cc, CODEX_HOME: dirs.cx, npm_config_prefix: dirs.npm,
    DISABLE_AUTOUPDATER: '1', GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: 'ssh -F /dev/null -o IdentitiesOnly=yes -o IdentityFile=/dev/null -o IdentityAgent=none -o BatchMode=yes',
  });
  const npm = execFileSync(win ? 'npm.cmd prefix -g' : 'npm', win ? [] : ['prefix', '-g'], { env, encoding: 'utf8', shell: win }).trim();
  console.log(`[${id}] npm global folder: ${npm}`);
  if (resolve(npm).toLowerCase() !== resolve(dirs.npm).toLowerCase()) throw new Error(`[${id}] npm would use ${npm}, not the temporary folder`);
  results[id] = [];
  const h = { id, root, dirs, env, list, at };
  h.set = (which) => git('-C', list, 'update-ref', 'refs/heads/dev', at[which]);
  return h;
}

function run(h, bin, args, extra = {}) {
  const js = /\.[cm]?js$/.test(bin);
  const started = Date.now();
  return new Promise((done) => {
    const child = execFile(js ? process.execPath : bin, js ? [bin, ...args] : args, { cwd: h.dirs.proj, env: { ...h.env, ...extra }, timeout: 900000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) =>
      done({ code: error ? (error.code ?? error.signal) : 0, stdout, out: `${stdout}${stderr}`, s: (Date.now() - started) / 1000 }));
    child.stdin.end();
  });
}

function size(path) {
  if (!existsSync(path)) return 0;
  const st = lstatSync(path);
  if (!st.isDirectory()) return st.size;
  return readdirSync(path).reduce((n, e) => n + size(join(path, e)), 0);
}
const mb = (path) => Math.round(size(path) / 1e4) / 100;

// Every installed copy of the plugin: size, and whether it is the whole repository or the folder.
function copies(base) {
  if (!existsSync(base)) return [];
  return readdirSync(base).map((v) => ({
    dir: v, MB: mb(join(base, v)),
    kind: existsSync(join(base, v, 'package.json')) ? 'whole repository' : existsSync(join(base, v, 'skills')) ? 'plugin folder' : 'other',
    marked: existsSync(join(base, v, '.orphaned_at')) || undefined,
  }));
}

async function claudeState(h) {
  const debug = join(h.root, `debug-${results[h.id].length}.log`);
  const res = await run(h, claude, ['-p', 'hi', '--output-format', 'stream-json', '--verbose', '--debug-file', debug]);
  const init = res.stdout.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((e) => e?.subtype === 'init');
  const log = existsSync(debug) ? readFileSync(debug, 'utf8') : '';
  let record = [];
  const file = join(h.dirs.cc, 'plugins', 'installed_plugins.json');
  if (existsSync(file)) record = (JSON.parse(readFileSync(file, 'utf8')).plugins?.[NAME] ?? []).map((r) => `${r.version} ${r.gitCommitSha}`);
  return {
    record,
    loadedPlugins: init ? init.plugins.filter((p) => p.name === 'opum-tasks').map((p) => p.version) : 'no init event',
    skills: init?.skills.filter((s) => s.startsWith('opum-tasks:')),
    tool: init?.tools.filter((t) => t.startsWith('mcp__opum-tasks__')),
    hooks: log.match(/hooks module opum-tasks@opum loaded[^\n]*events: ([^\n]+)/)?.[1] ?? 'none',
    cacheMB: mb(join(h.dirs.cc, 'plugins', 'cache')), pluginsMB: mb(join(h.dirs.cc, 'plugins')),
    copies: copies(join(h.dirs.cc, 'plugins', 'cache', 'opum', 'opum-tasks')),
  };
}

async function codexState(h) {
  const listed = await run(h, codex, ['plugin', 'list']);
  const prompt = await run(h, codex, ['debug', 'prompt-input']);
  const skills = ['tasks', 'migrate-from-backlog'].map((s) => `${s} x${prompt.stdout.split(`- opum-tasks:${s}:`).length - 1}`);
  const config = join(h.dirs.cx, 'config.toml');
  return {
    listed: listed.out.split('\n').find((l) => l.startsWith(NAME))?.replace(/\s+/g, ' ') ?? 'not listed',
    commitRecorded: existsSync(config) && readFileSync(config, 'utf8').includes(PIN),
    skills,
    cacheMB: mb(join(h.dirs.cx, 'plugins', 'cache')), homeMB: mb(h.dirs.cx),
    copies: copies(join(h.dirs.cx, 'plugins', 'cache', 'opum', 'opum-tasks')),
  };
}

// One command, then the state it leaves.
async function step(h, label, bin, args, extra) {
  const r = await run(h, bin, args, extra);
  const state = await (bin === claude ? claudeState(h) : codexState(h));
  const row = { label, command: `${bin === claude ? 'claude' : 'codex'} ${args.join(' ')}`, exit: r.code, seconds: r.s, said: r.out.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-600), ...state };
  results[h.id].push(row);
  console.log(`[${h.id}] ${JSON.stringify(row)}`);
  return r;
}

const add = ['plugin', 'marketplace', 'add', 'opum-ai/opum-marketplace'];
const offline = Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'].map((k) => [k, 'http://127.0.0.1:9']));
const C = {
  install: ['plugin', 'install', NAME], uninstall: ['plugin', 'uninstall', NAME], update: ['plugin', 'update', NAME], refresh: ['plugin', 'marketplace', 'update', 'opum'],
};
const X = { install: ['plugin', 'add', NAME], refresh: ['plugin', 'marketplace', 'upgrade', 'opum'], remove: ['plugin', 'remove', NAME] };

const scenarios = {
  async claudeNewAndBack() {
    const h = home('claude-new');
    h.set('NEW');
    await step(h, 'a: add list', claude, add);
    await step(h, 'a: new install', claude, C.install);
    h.set('BACK');
    await step(h, 'c: refresh to the present list', claude, C.refresh);
    await step(h, 'c: update', claude, C.update);
    await step(h, 'c: uninstall', claude, C.uninstall);
    await step(h, 'c: install again', claude, C.install);
  },
  async claudeUpdate() {
    const h = home('claude-update');
    h.set('OLD');
    await step(h, 'b: add present list', claude, add);
    await step(h, 'b: present install', claude, C.install);
    h.set('NEW');
    await step(h, 'b1: refresh the list', claude, C.refresh);
    await step(h, 'b2: plugin update', claude, C.update);
    await step(h, 'b3: plugin install again', claude, C.install);
    await step(h, 'b4: uninstall', claude, C.uninstall);
    await step(h, 'b5: install', claude, C.install);
  },
  async claudeOffline() {
    const h = home('claude-offline');
    h.set('NEW');
    await step(h, 'd: add list', claude, add);
    await step(h, 'd: install with no network', claude, C.install, offline);
    await step(h, 'd: same install with network again', claude, C.install);
  },
  async codexNewAndBack() {
    const h = home('codex-new');
    h.set('NEW');
    await step(h, 'a: add list', codex, add);
    await step(h, 'a: new install', codex, X.install);
    h.set('BACK');
    await step(h, 'c: upgrade to the present list', codex, X.refresh);
    await step(h, 'c: plugin add again', codex, X.install);
  },
  async codexUpdate() {
    const h = home('codex-update');
    h.set('OLD');
    await step(h, 'b: add present list', codex, add);
    await step(h, 'b: present install', codex, X.install);
    h.set('NEW');
    await step(h, 'b1: upgrade the list', codex, X.refresh);
    await step(h, 'b2: plugin add again', codex, X.install);
  },
  async codexOffline() {
    const h = home('codex-offline');
    h.set('NEW');
    await step(h, 'd: add list', codex, add);
    await step(h, 'd: install with no network', codex, X.install, offline);
    await step(h, 'd: same install with network again', codex, X.install);
  },
};

mkdirSync(work, { recursive: true });
// Positive control: a client that does not start would make every row below mean nothing.
for (const bin of [claude, codex]) {
  const js = /\.[cm]?js$/.test(bin);
  console.log(`${bin}: ${execFileSync(js ? process.execPath : bin, js ? [bin, '--version'] : ['--version'], { encoding: 'utf8' }).trim()}`);
}
let failed = 0;
const guard = (name) => scenarios[name]().catch((e) => { failed++; console.log(`SCENARIO ${name} FAILED: ${e.stack}`); });
// The two new installs run alone, so their times are not shared with another download.
await guard('claudeNewAndBack');
await guard('codexNewAndBack');
await Promise.all(['claudeUpdate', 'claudeOffline', 'codexUpdate', 'codexOffline'].map(guard));
writeFileSync(join(work, 'results.json'), JSON.stringify(results, null, 1));
console.log(`done: ${Object.values(results).flat().length} steps, ${failed} scenario(s) failed`);
process.exit(failed ? 1 : 0);
