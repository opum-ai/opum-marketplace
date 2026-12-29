// The one reader of a federated entry's `source`. The pin checker, the content
// checker, the Codex generator and the manifest step in CI all use it, so none of
// them can accept a source that another one does not check.
//
// Three forms are accepted, with these keys and no other:
//   1. {"source": "url", "url": U, "ref": "v<x.y.z>"}
//   2. {"source": "git-subdir", "url": U, "path": P, "sha": <full commit id>}
//   3. {"source": "git-subdir", "url": U, "path": P, "ref": "v<x.y.z>"}
// where U is https://github.com/<owner>/<repo>.git and P is a folder inside the
// repository, written as names joined by "/". There is no "out of scope" answer:
// a source is either read or it is an error (OMARK-117).

const URL_FORM = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_-][\w.-]*)\.git$/;
const RELEASE_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const COMMIT_ID = /^[0-9a-f]{40}$/;
// One name of a folder path. The path is put into URLs, so nothing else is let in.
const FOLDER_NAME = /^[A-Za-z0-9._-]+$/;
const KEYS = { url: ['source', 'url', 'ref'], 'git-subdir': ['source', 'url', 'path', 'sha', 'ref'] };

const isFolderPath = (path) =>
  typeof path === 'string' && path.split('/').every((n) => FOLDER_NAME.test(n) && n !== '.' && n !== '..');

// {repo: "<owner>/<repo>", ref} for form 1, {repo, path, sha} or {repo, path, ref}
// for forms 2 and 3, or {error}.
export function readSource(source) {
  if (!source || typeof source !== 'object') {
    return { error: `source ${JSON.stringify(source)} is not a federated source object` };
  }
  if (source.source === 'github') {
    return { error: 'source kind "github" is refused: Claude Code clones it over SSH, so the install needs an SSH key for GitHub. Use {"source": "url", "url": "https://github.com/<owner>/<repo>.git", "ref": "<tag>"}' };
  }
  if (source.source !== 'url' && source.source !== 'git-subdir') {
    return { error: `source kind "${source.source}" is not "url" or "git-subdir"` };
  }
  // A key that is not listed for the form could change what is installed, and nothing here checks it.
  const extra = Object.keys(source).filter((k) => !KEYS[source.source].includes(k));
  if (extra.length) {
    return { error: `source has a key that nothing here checks: ${extra.join(', ')}` };
  }
  const m = typeof source.url === 'string' ? URL_FORM.exec(source.url) : null;
  if (!m) {
    return { error: `url ${JSON.stringify(source.url)} is not exactly https://github.com/<owner>/<repo>.git` };
  }
  const repo = `${m[1]}/${m[2]}`;
  const folder = source.source === 'git-subdir';
  if (folder) {
    if (!isFolderPath(source.path)) {
      return { error: `path ${JSON.stringify(source.path)} is not a folder inside the repository: give its names joined by "/", with no leading or trailing "/" and no "." or ".."` };
    }
    if ('sha' in source && 'ref' in source) {
      return { error: 'source has both "ref" and "sha": the clients install the "sha" and ignore the "ref", so give exactly one' };
    }
    if ('sha' in source) {
      if (typeof source.sha !== 'string' || !COMMIT_ID.test(source.sha)) {
        return { error: `sha ${JSON.stringify(source.sha)} is not a full commit id (40 lowercase hex characters)` };
      }
      return { repo, path: source.path, sha: source.sha };
    }
    if (!('ref' in source)) {
      return { error: 'source has neither "sha" nor "ref", so it pins nothing' };
    }
  }
  if (typeof source.ref !== 'string' || !RELEASE_TAG.test(source.ref)) {
    return { error: `ref ${JSON.stringify(source.ref)} is not a release tag (v<x.y.z>)` };
  }
  return folder ? { repo, path: source.path, ref: source.ref } : { repo, ref: source.ref };
}

// The version a commit pin ships. A tag names its version; a commit id does not,
// so the baseline records it. {version} or {error}.
export function commitPinVersion(s, baseline) {
  if (baseline?.sha !== s.sha || baseline?.path !== s.path) {
    return { error: `scripts/federated-pin-baselines.json has no baseline for folder "${s.path}" at commit ${s.sha}, so there is no version to compare` };
  }
  if (typeof baseline?.version !== 'string' || !RELEASE_TAG.test(`v${baseline.version}`)) {
    return { error: `the baseline for commit ${s.sha} has no valid "version" (<x.y.z>), so there is no version to compare` };
  }
  return { version: baseline.version };
}
