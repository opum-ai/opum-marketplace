// The one reader of a federated entry's `source`. The pin checker, the content
// checker, the Codex generator and the manifest step in CI all use it, so none of
// them can accept a source that another one does not check.
//
// One form is accepted: {"source": "url", "url": "https://github.com/<owner>/<repo>.git",
// "ref": "v<x.y.z>"}. There is no "out of scope" answer: a source is either read
// or it is an error (OMARK-117).

const URL_FORM = /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_-][\w.-]*)\.git$/;
const RELEASE_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const KEYS = ['source', 'url', 'ref'];

// {repo: "<owner>/<repo>", ref} or {error}.
export function readSource(source) {
  if (!source || typeof source !== 'object') {
    return { error: `source ${JSON.stringify(source)} is not a federated source object` };
  }
  if (source.source === 'github') {
    return { error: 'source kind "github" is refused: Claude Code clones it over SSH, so the install needs an SSH key for GitHub. Use {"source": "url", "url": "https://github.com/<owner>/<repo>.git", "ref": "<tag>"}' };
  }
  if (source.source !== 'url') {
    return { error: `source kind "${source.source}" is not "url"` };
  }
  // A "sha" or "path" key changes what is installed, and nothing here checks it.
  const extra = Object.keys(source).filter((k) => !KEYS.includes(k));
  if (extra.length) {
    return { error: `source has a key that nothing here checks: ${extra.join(', ')}` };
  }
  const m = typeof source.url === 'string' ? URL_FORM.exec(source.url) : null;
  if (!m) {
    return { error: `url ${JSON.stringify(source.url)} is not exactly https://github.com/<owner>/<repo>.git` };
  }
  if (typeof source.ref !== 'string' || !RELEASE_TAG.test(source.ref)) {
    return { error: `ref ${JSON.stringify(source.ref)} is not a release tag (v<x.y.z>)` };
  }
  return { repo: `${m[1]}/${m[2]}`, ref: source.ref };
}
