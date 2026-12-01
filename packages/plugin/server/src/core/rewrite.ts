/**
 * Manifests and playlists are written with the local names of a bundle. Strapi stores every file
 * under a new name, so they are rewritten to those bare names before their upload (spec 9.3).
 */

/** A `URI` attribute of a tag; `$1` is what precedes its value, `$2` the value. */
const URI_ATTRIBUTE = /([:,]URI=")([^"]*)"/g;

/** The last path segment of a file URL, without query or hash. */
export const storedName = (url: string): string => {
  const path = url.split(/[?#]/, 1)[0];
  return path.slice(path.lastIndexOf('/') + 1);
};

/** The stored name of a local one. A published file names nothing outside its folder. */
const lookUp = (name: string, nameMap: Map<string, string>): string => {
  const stored = nameMap.get(name);
  if (stored === undefined) throw new Error(`no stored file for ${name}`);
  if (/[/\\]/.test(stored)) {
    throw new Error(`the stored name of ${name} is not a bare file name: ${stored}`);
  }
  return stored;
};

/**
 * Replaces the file of every chunk. Only these names are checked for slashes: the base64
 * `description` of the manifest may hold some.
 */
export const rewriteAfManifest = (json: string, nameMap: Map<string, string>): string => {
  const manifest = JSON.parse(json);
  if (!Array.isArray(manifest?.chunks)) throw new Error('the manifest has no chunks');
  for (const chunk of manifest.chunks) chunk.file = lookUp(chunk.file, nameMap);
  return JSON.stringify(manifest);
};

/** Replaces the URI lines and the `URI="..."` attributes of an HLS playlist. */
export const rewritePlaylist = (text: string, nameMap: Map<string, string>): string =>
  text
    // The captured line endings stay in the list, at the odd positions.
    .split(/(\r?\n)/)
    .map((line, index) => {
      if (index % 2 === 1 || line === '') return line;
      if (!line.startsWith('#')) return lookUp(line, nameMap);
      return line.replace(
        URI_ATTRIBUTE,
        (_match, start: string, name: string) => `${start}${lookUp(name, nameMap)}"`
      );
    })
    .join('');
