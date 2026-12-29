#!/usr/bin/env node
// Checks installer.json, the file `opum setup` reads to decide which plugins it
// offers, against the two marketplace lists. A merge into dev reaches users at
// once, so a file that setup would only partly use is refused here. No network.
//
// Usage: node scripts/check-installer-data.mjs [repository root]

import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readSource } from './federated-source.mjs';

const AGENT_LISTS = {
  claude: '.claude-plugin/marketplace.json',
  codex: '.agents/plugins/marketplace.json',
};
const PRODUCTS = ['opum-tasks', 'opum-context']; // the Core modules
const RETIRED = ['opum-lore', 'opum-quest']; // earlier names, never offered
// `opum setup` ignores a field it does not know. Here it is refused, so that a
// misspelled `hold` cannot offer a held skill: a new field is added here first.
const ENTRY_FIELDS = ['text', 'needs', 'agents', 'notes', 'hold'];
const HOLD_FIELDS = ['ref', 'reason'];
const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]*$/;
const MAX_TEXT = 60; // text, needs
const MAX_NOTE = 80; // a remark, and a hold's reason
// The oldest version of an agent the plugins work in. `opum setup` ignores
// anything but digits and dots.
const VERSION = /^\d+\.\d+\.\d+$/;
const MAX_VERSION = 20;
const isVersion = (v) => typeof v === 'string' && v.length <= MAX_VERSION && VERSION.test(v);
// Anything that could move the cursor, recolour or reorder a terminal line.
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Length is counted in UTF-16 units, never fewer than the characters.
function textError(value, max) {
  if (typeof value !== 'string' || value.trim() === '') return 'is not a non-empty string';
  if (UNPRINTABLE.test(value)) return 'has a control character';
  if (value.length > max) return `is longer than ${max} characters`;
  return null;
}

// A name fit to print: nothing outside printable ASCII reaches the log raw.
const quoted = (name) => JSON.stringify(name).replace(/[^ -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function entryErrors(entry, listed, section) {
  if (!isObject(entry)) return ['the entry is not an object'];
  const errors = [];
  const text = (field, value, max) => {
    const error = textError(value, max);
    if (error) errors.push(`${field} ${error}`);
  };

  const fields = (object, known, prefix) => {
    for (const field of Object.keys(object))
      if (!known.includes(field)) errors.push(`${prefix}has the unknown field ${JSON.stringify(field)}`);
  };

  fields(entry, ENTRY_FIELDS, '');
  text('text', entry.text, MAX_TEXT);
  if ('needs' in entry) text('needs', entry.needs, MAX_TEXT);

  const agents = Array.isArray(entry.agents) ? entry.agents : [];
  if (agents.length === 0) errors.push('agents is not a non-empty array');
  if (new Set(agents).size !== agents.length) errors.push('agents names one agent twice');
  for (const agent of agents) {
    if (!Object.hasOwn(AGENT_LISTS, agent)) errors.push(`agents has the unknown agent ${JSON.stringify(agent)}`);
    else if (!listed[agent]) errors.push(`agents has ${agent}, whose list does not have this plugin`);
  }

  if ('notes' in entry) {
    if (!isObject(entry.notes)) errors.push('notes is not an object');
    else
      for (const [agent, note] of Object.entries(entry.notes)) {
        if (!agents.includes(agent)) errors.push(`notes has a remark for ${JSON.stringify(agent)}, which is not in agents`);
        text(`notes.${JSON.stringify(agent)}`, note, MAX_NOTE);
      }
  }

  if ('hold' in entry) {
    if (section === 'products') errors.push('a product cannot have a hold');
    else if (!isObject(entry.hold)) errors.push('hold is not an object');
    else {
      fields(entry.hold, HOLD_FIELDS, 'hold ');
      text('hold.reason', entry.hold.reason, MAX_NOTE);
      // A release tag, or the commit id of a plugin pinned by commit.
      const source = listed.claude ? readSource(listed.claude.source) : {};
      const pinned = source.ref ?? source.sha;
      if (!pinned || entry.hold.ref !== pinned)
        errors.push(
          `hold is for ${JSON.stringify(entry.hold.ref)}, the list has ${JSON.stringify(pinned)}: decide in this change whether the new version is offered`,
        );
    }
  }
  return errors;
}

// lists: {claude: <parsed marketplace.json>, codex: <parsed marketplace.json>}.
function minVersionErrors(minVersions) {
  if (minVersions === undefined) return [];
  if (!isObject(minVersions)) return ['minVersions is not an object'];
  return Object.entries(minVersions).flatMap(([agent, version]) => {
    if (!Object.hasOwn(AGENT_LISTS, agent)) return [`minVersions has the unknown agent ${quoted(agent)}`];
    return isVersion(version) ? [] : [`minVersions.${agent} is not a version like 1.2.3`];
  });
}

// The README names each agent's number where the marketplace is added.
const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex' };
export function readmeErrors(data, readme) {
  return Object.entries(AGENT_NAMES).flatMap(([agent, name]) => {
    const version = data?.minVersions?.[agent];
    if (version !== undefined && !isVersion(version)) return []; // refused above
    const named = [...readme.matchAll(new RegExp(`Needs ${name} (\\S+) or newer\\.`, 'g'))].map((match) => match[1]);
    const wanted = version === undefined ? [] : [version];
    if (JSON.stringify(named) === JSON.stringify(wanted)) return [];
    const shown = named.length ? quoted(named.join(', ')) : 'no version';
    return [`README.md names ${shown} as needed, minVersions.${agent} is ${version === undefined ? 'absent' : quoted(version)}`];
  });
}

// Returns {errors, read, total}; `read` counts plugins whose entry was examined.
export function checkInstallerData(data, lists) {
  const errors = [];
  const plugins = new Map(); // name -> {claude?: entry, codex?: entry}
  for (const agent of Object.keys(AGENT_LISTS)) {
    const list = lists[agent]?.plugins;
    if (!Array.isArray(list)) {
      errors.push(`${AGENT_LISTS[agent]}: plugins is not an array`);
      continue;
    }
    for (const p of list) plugins.set(p.name, { ...plugins.get(p.name), [agent]: p });
  }
  const wanted = [...plugins.keys()].filter((name) => !RETIRED.includes(name));
  if (wanted.length === 0) errors.push('the lists name no plugin that needs an entry: nothing was checked');

  if (!isObject(data)) return { errors: [...errors, 'installer.json is not an object'], read: 0, total: wanted.length };
  if (data.schemaVersion !== 1) errors.push(`schemaVersion is ${JSON.stringify(data.schemaVersion)}, not 1`);

  errors.push(...minVersionErrors(data.minVersions));

  const sections = {};
  for (const section of ['products', 'skills']) {
    if (isObject(data[section])) sections[section] = data[section];
    else {
      errors.push(`${section} is not an object`);
      sections[section] = {};
    }
    for (const name of Object.keys(sections[section])) {
      if (!PLUGIN_NAME.test(name)) errors.push(`${section}: ${quoted(name)} is not a plugin name`);
      else if (RETIRED.includes(name)) errors.push(`${section}.${name}: an earlier name must have no entry`);
      else if (!plugins.has(name)) errors.push(`${section}.${name}: no list has a plugin of this name`);
      else if (PRODUCTS.includes(name) !== (section === 'products'))
        errors.push(`${section}.${name}: belongs under ${PRODUCTS.includes(name) ? 'products' : 'skills'}`);
    }
  }

  let read = 0;
  for (const name of wanted) {
    const section = PRODUCTS.includes(name) ? 'products' : 'skills';
    if (!Object.hasOwn(sections[section], name)) {
      errors.push(`${quoted(name)}: has no entry under ${section}`);
      continue;
    }
    read += 1;
    errors.push(...entryErrors(sections[section][name], plugins.get(name), section).map((e) => `${section}.${name}: ${e}`));
  }
  return { errors, read, total: wanted.length };
}

// The resolved path, so that a symlinked folder cannot skip the check and exit 0.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = process.argv[2] ?? '.';
  const fail = (lines, tail) => {
    for (const line of lines) console.log(`::error::${line}`);
    console.log(tail);
    process.exit(1);
  };
  const load = (file) => {
    try {
      return JSON.parse(readFileSync(join(root, file), 'utf8'));
    } catch (error) {
      return fail([`${file} cannot be read: ${error.message.replace(/\s+/g, ' ')}`], 'installer data: nothing was checked');
    }
  };
  const data = load('installer.json');
  const lists = { claude: load(AGENT_LISTS.claude), codex: load(AGENT_LISTS.codex) };
  const { errors, read, total } = checkInstallerData(data, lists);
  let readme;
  try {
    readme = readFileSync(join(root, 'README.md'), 'utf8');
  } catch {
    fail(['README.md cannot be read'], 'installer data: nothing was checked');
  }
  errors.push(...readmeErrors(data, readme));
  const count = `installer data: read the entry of ${read} of ${total} plugin(s)`;
  if (errors.length) fail(errors, `${count}, ${errors.length} error(s)`);
  console.log(`${count}, no error`);
}
