# Opum Marketplace

Opum's public Claude Code plugin index: federated entries for the Opum Tasks
and Opum Context CLI skills (`opum-lore` and `opum-quest` are their earlier
names, frozen at 0.15.1), original Claude Code output styles,
plain-english-styles for clear, jargon-free reporting built on Simplified
Technical English, diagram-skills for explaining and diagramming
architectures, processes, decisions, data and plans with Mermaid,
proof-skills for formal verification with TLA+ and Lean, housekeeping-skills
for safe project, git, and harness cleanup, test-skills for sustainable test
suites with rigor profiles and CI gates, and yaml-lsp for YAML language
server support.

In Claude Code:

Needs Claude Code 2.1.288 or newer. To update: `claude update`.

```
/plugin marketplace add opum-ai/opum-marketplace
/plugin install opum-tasks@opum
/plugin install opum-context@opum
/plugin install opum-output-styles@opum
/plugin install plain-english-styles@opum
/plugin install diagram-skills@opum
/plugin install proof-skills@opum
/plugin install housekeeping-skills@opum
/plugin install test-skills@opum
/plugin install yaml-lsp@opum
```

In Codex:

Needs Codex 0.138.0 or newer. To update, if you installed Codex with npm: `npm install -g @openai/codex@latest`.

```
codex plugin marketplace add opum-ai/opum-marketplace
codex plugin add opum-tasks@opum
codex plugin add opum-context@opum
```

Install the other skill plugins the same way.

## What is here

| Plugin | Lives in | Ships |
|---|---|---|
| `opum-tasks` | `opum-ai/opum-tasks` | the `tasks` and `migrate-from-backlog` skills and the board pane, from the repository's plugin folder at a fixed commit: the same plugin files as the CLI release they describe |
| `opum-context` | `opum-ai/opum-context` | the `context` skill, cut by the same tag as the CLI it describes |
| `opum-output-styles` | `opum-ai/opum-output-styles` | original Claude Code output styles, including "Show Your Checks" |
| `plain-english-styles` | `opum-ai/plain-english-styles` | three output styles (Beginner, Intermediate, Advanced) that report in clear, jargon-free language built on ASD-STE100 Simplified Technical English, pinned to the plugin's own release tag |
| `diagram-skills` | `opum-ai/diagram-skills` | explain and diagram architectures, processes, decisions, data and plans with Mermaid in Markdown, pitched to the reader's level and checked for syntax, legibility, accessibility and truth |
| `proof-skills` | `opum-ai/proof-skills` | formal verification skills (TLA+, Lean 4) for finding, reproducing, and fixing concurrency and state bugs, cut by the same tag as the plugin it describes |
| `housekeeping-skills` | `opum-ai/housekeeping-skills` | project housekeeping for agentic engineering at five levels (Minimal to Immaculate): Opum Tasks and Opum Context sync, safe git landing and pruning with containment proofs, workspace, runtime and Claude Code harness cleanup, through a plan/apply engine with safety classes and undo |
| `test-skills` | `opum-ai/test-skills` | sustainable test suites for agentic engineering: a test constitution with rigor profiles (R1 Minimal to R5 High-Assurance), lean test planning, mutation-kill-matrix audits, certified test-suite reduction with probation, CI gates and provable-coverage claims |
| `yaml-lsp` | `opum-ai/yaml-lsp` | a YAML language server for Claude Code, powered by yaml-language-server: diagnostics, completions, hover, and validation for `.yaml` and `.yml`, pinned to the plugin's own release tag |
| `opum-lore` | `opum-ai/lore-cli` | earlier name of `opum-context`, frozen at 0.15.1 for projects that still use the 0.15 CLI; for Opum Context 1.0 and later install `opum-context@opum` |
| `opum-quest` | `opum-ai/quest-cli` | earlier name of `opum-tasks`, frozen at 0.15.1 for projects that still use the 0.15 CLI; for Opum Tasks 1.0 and later install `opum-tasks@opum` |

## Why the index is federated

A marketplace's `marketplace.json` can point each plugin at a different
repository, so this repository is an **index**, not a home for plugin content.
Every entry here lives with the thing it describes.

That is not tidiness. A skill that documents a CLI has to ship with the CLI
release it describes, or it drifts into describing a version nobody has installed. Keeping
the `context` skill inside `opum-context` makes that structurally impossible
rather than merely discouraged.

A federated entry is added **in the same change that creates the plugin it names**.
An index that lists a plugin which does not resolve is broken for everyone who
adds the marketplace, so a federated entry is absent from `marketplace.json`
until its plugin exists at the pinned tag or commit. `opum-tasks`, `opum-context`,
`opum-output-styles`, `plain-english-styles`, `diagram-skills`, `proof-skills`,
`housekeeping-skills`, `test-skills`, and `yaml-lsp` all resolve now, as do the
frozen `opum-lore` and `opum-quest` at 0.15.1.

## Moving from opum-lore and opum-quest

Opum Tasks and Opum Context replace Quest and Lore, and the plugins
`opum-tasks` and `opum-context` replace `opum-quest` and `opum-lore`.

1. Install the 1.0 CLIs: `npm install -g @opum-ai/tasks @opum-ai/context`.
   They install beside `quest` and `lore`.
2. Install the new plugins, as shown above.
3. Move each project: commit your work, run `opum-tasks migrate` and commit,
   then `opum-context migrate` and commit. Add `--dry-run` to see the plan
   first. Until you run `migrate`, 1.0 reads a 0.15 project but refuses to
   write to it. In a project that has moved, 0.15 stops. Do not run `quest init`
   or `lore init` there: that creates a second, empty folder.
4. Remove the old plugins only when all of your projects have moved. A plugin
   installed for your user applies to every project you open, and a project
   that still uses the 0.15 CLI needs the old one.

While both are installed, each job is described by two skills. Name the one
you want: `quest` and `lore` for a project that has not moved, `tasks` and
`context` for one that has.

When your last project has moved, in Claude Code:

```
/plugin uninstall opum-quest@opum
/plugin uninstall opum-lore@opum
```

In Codex:

```
codex plugin remove opum-quest@opum
codex plugin remove opum-lore@opum
```

`opum-quest` and `opum-lore` stay listed at 0.15.1 for now and will leave this
marketplace later.

## Contributing

This repository owns no plugin content directly — there is nothing to author
or eval here. To change what ships:

- **A skill's own behaviour** is a change in `opum-context` or `opum-tasks`,
  not here.
- **The index itself** — adding a plugin, moving a pin forward, correcting a
  description — is a change to `.claude-plugin/marketplace.json`. `check ·
  manifests` validates every entry's shape and, on a PR touching the file, the baselines,
  the source reader or the pin checker, fetches each pin live to confirm its own `plugin.json` actually
  declares the version being pinned. It also installs every entry with Claude
  Code without an SSH key, so each source is an `https` URL. A plugin in a
  folder of its repository can be listed as `git-subdir`, pinned to a release
  tag or a full commit id (see
  `docs/reference/federated-pin-verification.md`).

**This repository is public.** Nothing in it may carry an absolute machine
path, a username, an internal hostname, or a credential.

## Staying current

Adding this marketplace clones it once; nothing after that keeps the clone in
sync automatically. `claude plugin marketplace list --json` reports only a
marketplace's name, source, and install path — no version, commit, or
last-synced timestamp — so a session has no built-in signal that its local
clone is behind this repository's `main`. Before relying on a recent change
here, refresh explicitly:

```
/plugin marketplace update opum
```

There is no cheaper mechanism than that manual refresh: nothing in this
repository executes inside a consumer's session, so it cannot push a
staleness warning into one, and the Claude Code CLI itself does not currently
expose a way to compare a cloned marketplace against its source.

## Licence

MIT. See `LICENSE`.
