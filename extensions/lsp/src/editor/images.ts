/**
 * Image references in a line of any language.
 *
 * Deliberately not a parser: markdown, HTML, CSS and a bare string literal all
 * spell a path differently, and none of them spells it wrongly enough to
 * matter here. What decides whether a match is real is whether the file is
 * there -- so the pattern stays loose and the filesystem does the filtering.
 * A false match costs one `stat`; a missed one costs the feature.
 */

export interface ImageReference {
  /** Character offsets into the line. */
  start: number;
  end: number;
  /** As written: relative, absolute, or something that is neither. */
  path: string;
}

// No `:` in the class, so a URL contributes only its path part -- which will
// not resolve on disk, which is the answer we wanted anyway. The trailing
// guard is what stops `.png` matching inside `a.pngx`.
//
// Two patterns rather than one: as one, a run with no extension in it (a
// base64 `data:` URL) is tried again from each of its characters.
const WORD = /[\w.~@/\\-]+/g;
const EXTENSION = /\.(?:png|jpe?g|gif|webp|svg|bmp|ico|avif)(?![A-Za-z0-9])/gi;

export function imageReferences(line: string): ImageReference[] {
  const found: ImageReference[] = [];
  for (const word of line.matchAll(WORD)) {
    const last = [...word[0].matchAll(EXTENSION)].at(-1);
    if (last?.index) {
      const path = word[0].slice(0, last.index + last[0].length);
      found.push({ start: word.index, end: word.index + path.length, path });
    }
  }
  return found;
}
