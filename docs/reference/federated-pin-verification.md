---
# yaml-language-server: $schema=../../.lore/schemas/reference.schema.json
type: Reference
title: Federated pin verification
summary: Why a green shape-check on marketplace.json is not enough, what scripts/federated-pin-baselines.json actually pins, and the playbook for bumping a federated pin without silently trusting a moved tag.
generated:
  by: lore/0.9.2
  at: 2026-09-25T12:44:14.104Z
---

# Federated pin verification

## Two different things a "pin" needs checked

`check · manifests` (`.github/workflows/ci.yml`) validates every
`marketplace.json` entry's shape, and on a PR touching the file, the baselines,
the source reader or the pin checker, fetches each pin live to confirm its own `plugin.json` actually
declares the version being pinned. That answers "does the pin say what we claim" — it does
not answer "is the tag still the content we verified", because a tag name is
mutable: re-creating one over different content is silent, and every
consumer of this marketplace follows it without knowing it moved
(OMARK-43/OMARK-44).

`scripts/federated-pin-baselines.json` is the second check. For each pinned
entry it records `tree`, a git tree SHA, not the tag name. For an entry that
ships its whole repository it is the root tree of the commit the pin names; for
a folder entry it is the tree of that folder. Either covers everything the
plugin ships, a folder added later included.
`scripts/check-federated-content.mjs` re-resolves the live pin and compares it
against the recorded baseline.

## The three source forms

Both checkers and the Codex generator read `source` with
`scripts/federated-source.mjs`, which accepts exactly these, where `url` is
`https://github.com/<owner>/<repo>.git`:

| `source` keys | Baseline keys that must equal the list | `tree` | Version comes from |
| --- | --- | --- | --- |
| `"url"`, `url`, `ref` (`v<x.y.z>`) | `ref` | root tree | the tag name |
| `"git-subdir"`, `url`, `path`, `sha` (full commit id) | `path`, `sha` | folder tree | the baseline's `version` |
| `"git-subdir"`, `url`, `path`, `ref` (`v<x.y.z>`) | `path`, `ref` | folder tree | the tag name |

`path` is the folder's names joined by `/`, without a leading or trailing `/`,
`.` or `..`. A folder entry's `plugin.json` is read from that folder. Everything
else fails by the entry's name: `ref` and `sha` together (the clients ignore the
`ref`), a missing `path`, an unknown key, a `github` source, a branch pin or
another host. A baseline with no entry of its name fails too (OMARK-117). No
entry is out of scope.

A tag can be moved, a commit cannot. But GitHub also serves a commit that exists
only in a fork, so a commit pin must also be in the history of the repository's
default branch (GitHub's compare answer `identical` or `behind`). A folder that
holds a symbolic link is refused, because the link's target can lie outside the
folder and then outside the compared tree. The check runs
daily, so a rewritten branch that drops the commit turns it red. An answer that
cannot be read in full, such as a cut-off tree listing, is red as well.

## The install proof

A pin that reads correctly can still fail to install. `check · manifests` runs
`scripts/install-without-key.mjs`, which adds this checkout as a marketplace,
installs every entry with Claude Code using an empty config and no SSH key or
token, and fails unless each one is listed at the version its tag names. For a
commit pin the version is the baseline's `version`, and the `gitCommitSha` that
Claude Code records in `installed_plugins.json` must be the pinned commit. It
runs on a PR that changes the list, the baselines, the source reader, that
script or the workflow, on the daily schedule and on pushes to `dev`/`main`.

## The playbook for bumping a pin

Bumping `marketplace.json`'s pinned tag for an entry and updating
`scripts/federated-pin-baselines.json` are **one change, not two**:

1. Confirm the new tag's `plugin.json` declares the version being pinned
   (what `check · manifests`'s live-fetch step verifies).
2. Re-verify that the new tag's content is what you intend to ship — read
   it, don't assume the version bump alone means the plugin content is right.
3. Update `scripts/federated-pin-baselines.json` with the newly-resolved
   root tree SHA in the **same commit** as the pin bump.

For a folder entry, step 3 records the folder's tree
(`git rev-parse <pin>:<path>`) together with `path`.

For a commit pin:

1. Choose a commit that the default branch contains: the commit on that branch,
   not the head of a squash-merged pull request.
2. Read the content at `path`, and the version in its
   `.claude-plugin/plugin.json`.
3. In one change, set `sha` in the list, record `path`, `sha`, `version` and the
   folder's `tree` in the baselines, and regenerate the Codex list.

Skipping step 3 fails the content check on purpose, rather than silently
passing against the wrong tag — that is the point of the baseline file
existing at all, and it is deliberate friction, not a bug to route around.

An entry that `installer.json` holds names its pin in `hold.ref`, the tag or the
commit id: move it with the pin and decide then whether `opum setup` offers the
new one, or `scripts/check-installer-data.mjs` turns `check · manifests` red.

### What the acceptance criterion asks for as proof (DEC-227)

The checker has no control mode: `checkEntry` rejects any baseline whose ref is
not the pin, so a live resolve of a different tag cannot run in the same
invocation, and none is built (DEC-227 declined it). A pin-bump task's
acceptance criterion asks for two things instead:

1. The `scripts/test/check-federated-content.test.mjs` run. Its repointed-tag
   case is the mismatch proof: it shows the checker catches a tag that
   resolves to different content.
2. The live run's summary line on that same change, quoted, naming the bumped
   entry among those "resolved and matched their baseline". That is the
   in-invocation evidence the run actually read the bumped entry, rather than
   reaching `NOTHING WAS RESOLVED` or skipping it as out of scope.

A baseline without a valid `tree` (40 lowercase hex characters), or with a
leftover `trees` key, is itself refused (OMARK-96, OMARK-116), so an entry
cannot read as verified with nothing compared.

## Why this also runs off-PR

Because a tag can move with no change to this repository at all — someone
force-pushes a new commit onto an existing tag in `opum-tasks`,
`opum-context`, `lore-cli`, `quest-cli`, or `yaml-lsp` —
`check-federated-content.mjs` also runs daily and on every push
to `dev`/`main`, not only on PRs that touch `marketplace.json`. A PR-only
trigger would miss exactly the attack or mistake the baseline file exists to
catch: content moving under a pin nobody here touched.

See [Marketplace federation contract](marketplace-federation-contract.md) for what a federated entry is and
why this repository has no plugin content of its own to protect the same
way.
