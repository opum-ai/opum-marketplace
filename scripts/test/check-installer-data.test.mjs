#!/usr/bin/env node
// Runs scripts/check-installer-data.mjs as CI does, on fixture folders: one
// clean case, and one case per refusal asserting the line it prints and that it
// is the only error. It never reads this repository's own installer.json.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';

const SCRIPTS = resolve(import.meta.dirname, '..');
const SCRIPT = join(SCRIPTS, 'check-installer-data.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'installer-data-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const plugin = (name, ref = 'v1.2.3') => ({ name, source: { source: 'url', url: `https://github.com/opum-ai/${name}.git`, ref } });
const NAMES = ['opum-tasks', 'opum-context', 'opum-lore', 'opum-quest', 'held-skills'];
const market = (names = NAMES) => ({ name: 'opum', plugins: names.map((n) => plugin(n)) });
const good = () => ({
  schemaVersion: 1,
  products: {
    'opum-tasks': { text: 'Task tracker', agents: ['claude', 'codex'], notes: { codex: 'Skills only.' } },
    'opum-context': { text: 'Documents', agents: ['claude'] },
  },
  skills: {
    'held-skills': { text: 'Held', needs: 'Python', agents: ['claude'], hold: { ref: 'v1.2.3', reason: 'old names' } },
  },
});

const needs = (version, codex) =>
  `# x\n\nNeeds Claude Code ${version} or newer. To update: \`claude update\`.\n` +
  (codex ? `Needs Codex ${codex} or newer. To update: \`codex update\`.\n` : '');

function run({ data = good(), claude = market(), codex = market(), script = SCRIPT, readme = '# x\n' } = {}) {
  const root = mkdtempSync(join(scratch, 'case-'));
  const files = { 'installer.json': data, '.claude-plugin/marketplace.json': claude, '.agents/plugins/marketplace.json': codex, 'README.md': readme };
  for (const [file, content] of Object.entries(files)) {
    if (content === null) continue;
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), typeof content === 'string' ? content : JSON.stringify(content));
  }
  try {
    return { code: 0, out: execFileSync(process.execPath, [script, root], { encoding: 'utf8' }) };
  } catch (error) {
    return { code: error.status, out: error.stdout };
  }
}

function refused(options, line, count = 1) {
  const { code, out } = run(options);
  assert.equal(code, 1, out);
  assert.ok(out.includes(`::error::${line}`), `expected "${line}" in:\n${out}`);
  assert.ok(out.includes(`, ${count} error(s)`), out);
}

const changed = (change) => {
  const data = good();
  change(data);
  return { data };
};
const skill = (change) => changed((d) => change(d.skills['held-skills']));

test('a good file passes and says how much was read', () => {
  assert.deepEqual(run(), { code: 0, out: 'installer data: read the entry of 3 of 3 plugin(s), no error\n' });
});

test('an unknown field outside the entries is allowed, and so is a text of exactly the limit', () => {
  const { code, out } = run(
    changed((d) => {
      d.later = true;
      Object.assign(d.skills['held-skills'], { text: 'x'.repeat(60), needs: 'x'.repeat(60) });
      d.products['opum-tasks'].notes.codex = 'x'.repeat(80);
    }),
  );
  assert.equal(code, 0, out);
});

test('minVersions passes when the README names the same number', () => {
  const file = changed((d) => (d.minVersions = { claude: '2.1.288', codex: '0.180.0' }));
  const { code, out } = run({ ...file, readme: needs('2.1.288', '0.180.0') });
  assert.equal(code, 0, out);
});

for (const [what, value, line] of [
  ['not an object', '2.1.288', 'minVersions is not an object'],
  ['an unknown agent', { cursor: '1.0.0' }, 'minVersions has the unknown agent "cursor"'],
  ['a range', { codex: '>=1.0.0' }, 'minVersions.codex is not a version like 1.2.3'],
  ['two parts', { codex: '1.0' }, 'minVersions.codex is not a version like 1.2.3'],
  ['a number', { codex: 2 }, 'minVersions.codex is not a version like 1.2.3'],
  ['a long one', { codex: `1.0.${'1'.repeat(17)}` }, 'minVersions.codex is not a version like 1.2.3'],
]) {
  test(`minVersions with ${what} is refused`, () => {
    refused(changed((d) => (d.minVersions = value)), line);
  });
}

for (const [what, version, readme, line] of [
  ['another number', '2.1.288', needs('2.1.100'), 'README.md names "2.1.100" as needed, minVersions.claude is "2.1.288"'],
  ['no line', '2.1.288', '# x\n', 'README.md names no version as needed, minVersions.claude is "2.1.288"'],
  ['a line and no field', undefined, needs('2.1.288'), 'README.md names "2.1.288" as needed, minVersions.claude is absent'],
]) {
  test(`a README with ${what} is refused`, () => {
    refused({ ...changed((d) => version && (d.minVersions = { claude: version })), readme }, line);
  });
}

test('a README with another Codex number is refused', () => {
  const file = changed((d) => (d.minVersions = { claude: '2.1.288', codex: '0.138.0' }));
  refused({ ...file, readme: needs('2.1.288', '0.131.0') }, 'README.md names "0.131.0" as needed, minVersions.codex is "0.138.0"');
});

test('started through a symlinked folder it still checks', () => {
  const link = join(scratch, 'linked-scripts');
  symlinkSync(SCRIPTS, link);
  const { out } = run({ script: join(link, 'check-installer-data.mjs') });
  assert.match(out, /read the entry of 3 of 3/);
});

for (const [what, file] of [['installer.json', 'data'], ['the Claude list', 'claude'], ['the Codex list', 'codex']]) {
  for (const [how, content] of [['missing', null], ['not JSON', '{']]) {
    test(`${what} ${how} is refused`, () => {
      const { code, out } = run({ [file]: content });
      assert.equal(code, 1, out);
      assert.match(out, /::error::.*cannot be read: .*\ninstaller data: nothing was checked\n$/);
    });
  }
}

test('a file that is not an object is refused', () => {
  const { code, out } = run({ data: '[]' });
  assert.equal(code, 1);
  assert.match(out, /::error::installer\.json is not an object\ninstaller data: read the entry of 0 of 3/);
});

test('a list without a plugins array is refused', () => {
  const { code, out } = run({ codex: { name: 'opum' } });
  assert.equal(code, 1);
  assert.match(out, /::error::\.agents\/plugins\/marketplace\.json: plugins is not an array/);
});

test('lists that name no plugin needing an entry are refused', () => {
  const lists = market(['opum-lore']);
  refused(
    { data: { schemaVersion: 1, products: {}, skills: {} }, claude: lists, codex: lists },
    'the lists name no plugin that needs an entry: nothing was checked',
  );
});

test('a newer schema version is refused', () => {
  refused(changed((d) => (d.schemaVersion = 2)), 'schemaVersion is 2, not 1');
});

test('a schema version given as text is refused', () => {
  refused(changed((d) => (d.schemaVersion = '1')), 'schemaVersion is "1", not 1');
});

test('a section that is not an object is refused', () => {
  refused(changed((d) => (d.skills = [])), 'skills is not an object', 2);
});

test('a plugin without an entry is refused', () => {
  const lists = market([...NAMES, 'constructor']);
  refused({ claude: lists, codex: lists }, '"constructor": has no entry under skills');
});

test('an unexpected name from a list is printed escaped', () => {
  const lists = market([...NAMES, 'a\u001b[2J']);
  refused({ claude: lists, codex: lists }, '"a\\u001b[2J": has no entry under skills');
});

test('a plugin that only the Codex list has needs an entry too', () => {
  refused({ codex: market([...NAMES, 'codex-only']) }, '"codex-only": has no entry under skills');
});

test('an entry without a plugin is refused', () => {
  refused(changed((d) => (d.skills.gone = d.skills['held-skills'])), 'skills.gone: no list has a plugin of this name');
});

for (const name of ['opum-lore', 'opum-quest']) {
  test(`an entry for ${name} is refused`, () => {
    refused(changed((d) => (d.skills[name] = { text: 'x', agents: ['claude'] })), `skills.${name}: an earlier name must have no entry`);
  });
}

test('a product listed as a skill is refused', () => {
  refused(
    changed((d) => (d.skills['opum-tasks'] = d.products['opum-tasks'])),
    'skills.opum-tasks: belongs under products',
  );
});

test('a skill listed as a product is refused', () => {
  refused(changed((d) => (d.products['held-skills'] = d.skills['held-skills'])), 'products.held-skills: belongs under skills');
});

test('an entry that is not an object is refused', () => {
  refused(changed((d) => (d.skills['held-skills'] = null)), 'skills.held-skills: the entry is not an object');
});

const AT = 'skills.held-skills: ';
const CASES = [
  ['a misspelled hold', (e) => ((e.holds = e.hold), delete e.hold), 'has the unknown field "holds"'],
  ['an unknown field in a hold', (e) => (e.hold.until = 'x'), 'hold has the unknown field "until"'],
  ['a missing text', (e) => delete e.text, 'text is not a non-empty string'],
  ['a blank text', (e) => (e.text = '  '), 'text is not a non-empty string'],
  ['a long text', (e) => (e.text = 'x'.repeat(61)), 'text is longer than 60 characters'],
  ['an empty need', (e) => (e.needs = ''), 'needs is not a non-empty string'],
  ['a long need', (e) => (e.needs = 'x'.repeat(61)), 'needs is longer than 60 characters'],
  ['an escape sequence', (e) => (e.text = 'a\u001b[2J'), 'text has a control character'],
  ['a C1 control', (e) => (e.needs = 'a\u009b'), 'needs has a control character'],
  ['a direction override', (e) => (e.text = 'a\u202e'), 'text has a control character'],
  ['a lone surrogate', (e) => (e.text = 'a\ud800'), 'text has a control character'],
  ['a line separator', (e) => (e.text = 'a\u2028b'), 'text has a control character'],
  ['no agents', (e) => delete e.agents, 'agents is not a non-empty array'],
  ['empty agents', (e) => (e.agents = []), 'agents is not a non-empty array'],
  ['an agent twice', (e) => (e.agents = ['claude', 'claude']), 'agents names one agent twice'],
  ['an unknown agent', (e) => (e.agents = ['claude', 'constructor']), 'agents has the unknown agent "constructor"'],
  ['notes that are not an object', (e) => (e.notes = []), 'notes is not an object'],
  ['a remark for an agent not offered', (e) => (e.notes = { codex: 'x' }), 'notes has a remark for "codex", which is not in agents'],
  ['a long remark', (e) => (e.notes = { claude: 'x'.repeat(81) }), 'notes."claude" is longer than 80 characters'],
  ['a remark with a newline', (e) => (e.notes = { claude: 'a\nb' }), 'notes."claude" has a control character'],
  ['a hold that is not an object', (e) => (e.hold = true), 'hold is not an object'],
  ['a hold without a reason', (e) => delete e.hold.reason, 'hold.reason is not a non-empty string'],
  ['a long reason', (e) => (e.hold.reason = 'x'.repeat(81)), 'hold.reason is longer than 80 characters'],
  ['a hold for another version', (e) => (e.hold.ref = 'v1.2.2'), 'hold is for "v1.2.2", the list has "v1.2.3"'],
  ['a hold version that is not text', (e) => (e.hold.ref = ['v1.2.3']), 'hold is for ["v1.2.3"], the list has "v1.2.3"'],
  ['a hold without a version', (e) => delete e.hold.ref, 'hold is for undefined, the list has "v1.2.3"'],
];
for (const [what, change, line] of CASES) {
  test(`${what} is refused`, () => refused(skill(change), AT + line));
}

test('a hold without a version is refused when the Claude list gives none', () => {
  const data = good();
  data.skills['held-skills'].agents = ['codex'];
  delete data.skills['held-skills'].hold.ref;
  refused({ data, claude: market(NAMES.slice(0, -1)) }, `${AT}hold is for undefined, the list has undefined`);
});

const SHA = 'a'.repeat(40);
const commitPinned = () => {
  const list = market();
  list.plugins.at(-1).source = { source: 'git-subdir', url: 'https://github.com/opum-ai/held-skills.git', path: 'plugin', sha: SHA };
  return list;
};

test('a hold on a plugin pinned by commit names that commit', () => {
  const list = commitPinned();
  const { code, out } = run({ ...skill((e) => (e.hold.ref = SHA)), claude: list, codex: list });
  assert.equal(code, 0, out);
});

test('a hold for another commit is refused', () => {
  const list = commitPinned();
  const other = 'b'.repeat(40);
  refused(
    { ...skill((e) => (e.hold.ref = other)), claude: list, codex: list },
    `${AT}hold is for "${other}", the list has "${SHA}"`,
  );
});

test('a hold on a product is refused', () => {
  refused(
    changed((d) => (d.products['opum-context'].hold = { ref: 'v1.2.3', reason: 'x' })),
    'products.opum-context: a product cannot have a hold',
  );
});

for (const [what, name, shown] of [
  ['an option', '--force', '"--force"'],
  ['a path', '../x', '"../x"'],
  ['a command', 'a;id', '"a;id"'],
  ['an escape sequence', 'a\u001b[2J', '"a\\u001b[2J"'],
  ['a C1 control', 'a\u009b', '"a\\u009b"'],
]) {
  test(`${what} as a plugin name is refused`, () => {
    refused(changed((d) => (d.skills[name] = d.skills['held-skills'])), `skills: ${shown} is not a plugin name`);
  });
}

test('a moved pin turns a kept hold red', () => {
  const lists = market();
  lists.plugins.at(-1).source.ref = 'v2.0.0';
  refused({ claude: lists, codex: lists }, `${AT}hold is for "v1.2.3", the list has "v2.0.0"`);
});

test('an agent whose list lacks the plugin is refused', () => {
  refused(
    { codex: market(NAMES.filter((n) => n !== 'opum-tasks')) },
    'products.opum-tasks: agents has codex, whose list does not have this plugin',
  );
});

test('an unknown field in a product entry is refused', () => {
  refused(changed((d) => (d.products['opum-context'].note = {})), 'products.opum-context: has the unknown field "note"');
});

test('a product entry is checked like a skill entry', () => {
  refused(changed((d) => (d.products['opum-context'].text = '')), 'products.opum-context: text is not a non-empty string');
});
