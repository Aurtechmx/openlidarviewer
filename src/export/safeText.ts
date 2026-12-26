/**
 * safeText.ts: text taken from a file made safe to write into another file
 * or to show in a message.
 *
 * File names, CRS names and similar strings come from the input file, and a
 * newline in one of them would start a new line in a text header or a ZIP
 * entry name. One module replaces control characters and checks entry names,
 * so every writer uses the same rule.
 *
 * Pure data. No DOM, no I/O.
 */

/** C0 and C1 controls, DEL, NEL and the Unicode line and paragraph separators. */
const CONTROL_CLASS = '\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029';
/**
 * Characters that change how text displays without showing: bidi embeddings,
 * overrides and isolates, the LRM, RLM and Arabic letter marks, zero-width
 * spaces and joiners, the word joiner and invisible operators, the soft hyphen,
 * the Mongolian vowel separator and the byte-order mark. A name holding "gpj.las" behind a right-to-left
 * override reads as a different file type.
 */
const INVISIBLE_CLASS = '\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff';
const CONTROL = new RegExp(`[${CONTROL_CLASS}]`, 'g');
const INVISIBLE = new RegExp(`[${INVISIBLE_CLASS}]`, 'g');
const UNSAFE_CHAR = new RegExp(`[${CONTROL_CLASS}${INVISIBLE_CLASS}]`);

/** Characters Windows does not allow in a file name, beside the separators. */
const WINDOWS_RESERVED_CHARS = /[<>:"|?*]/g;
/** Device names Windows reserves, with or without an extension. */
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])\s*(\.|$)/i;

/**
 * Longest entry name, in UTF-8 bytes. Common file systems allow 255 bytes per
 * name; callers append suffixes such as "-scientific-artifact-passport.json"
 * (34 bytes) or a " (12)" de-duplication to a sanitised basename, so 200 leaves
 * room for those.
 */
export const MAX_ENTRY_NAME_BYTES = 200;

/** `name` without the dots and spaces Windows drops from its end. */
function withoutTrailing(name: string): string {
  let end = name.length;
  while (name[end - 1] === '.' || name[end - 1] === ' ') end--;
  return name.slice(0, end);
}

const utf8Length = (s: string): number => new TextEncoder().encode(s).length;

/**
 * `text` on one line: every control character, including CR and LF, becomes a
 * space, and invisible bidi and zero-width characters are removed.
 */
export function singleLine(text: string): string {
  return text.replace(CONTROL, ' ').replace(INVISIBLE, '');
}

/**
 * More characters that show as nothing, replaced only where an archive name is
 * shown in a message: the combining grapheme joiner, the Hangul fillers, the
 * Khmer inherent vowels, variation selectors (Mongolian and supplementary ones
 * included), the deprecated format characters, the blank Braille pattern, the
 * interlinear annotation characters, the shorthand and musical format controls
 * and the tag characters (the last three groups as surrogate pairs).
 * They stay out of the unsafe-name check because emoji and flag sequences use
 * some of them. Combining marks come first in the class, so none follows a
 * character it could combine with.
 */
const DISPLAY_INVISIBLE = /[\u034f\u17b4\u17b5\u180b-\u180d\u180f\ufe00-\ufe0f\u115f\u1160\u2065\u206a-\u206f\u2800\u3164\uffa0\ufff9-\ufffb]|\ud82f[\udca0-\udca3]|\ud834[\udd73-\udd7a]|\udb40[\udc00-\udfff]/g;

/** Longest file name shown in a message, in UTF-16 code units, before the ellipsis. */
export const MAX_DISPLAY_NAME_CHARS = 120;

/**
 * A name read from an archive, ready to show in a message. Control and
 * invisible characters become U+FFFD, so a newline or a right-to-left override
 * in the name shows as a mark, and a name longer than `max` is cut with an
 * ellipsis. Cleaning never lengthens the name, so it is cut first.
 */
export function displayEntryName(name: string, max = MAX_DISPLAY_NAME_CHARS): string {
  let shown = name;
  let cut = false;
  if (shown.length > max) {
    shown = shown.slice(0, max);
    // Keep whole code points: drop a high surrogate left at the end.
    if (/[\ud800-\udbff]$/.test(shown)) shown = shown.slice(0, -1);
    cut = true;
  }
  shown = shown.replace(CONTROL, '\ufffd').replace(INVISIBLE, '\ufffd').replace(DISPLAY_INVISIBLE, '\ufffd');
  return cut ? `${shown}\u2026` : shown;
}

/**
 * Fold text to 7-bit ASCII, for a LAS VLR text field or an ASCII PLY/OBJ/XYZ
 * comment. The typographic glyphs the app's own notes use (em/en dash, approx,
 * arrow, middle dot, times) map to their ASCII sense; accented letters lose
 * their accent; anything else non-ASCII becomes `?`, so a stray glyph never
 * silently drops a word.
 */
export function asciiFold(s: string): string {
  return s
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\u2248/g, '~=')
    .replace(/\u2192/g, '->')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/\u00b7/g, '-')
    .replace(/\u00d7/g, 'x')
    .replace(/\u00a9/g, '(c)')
    .replace(/\u00a0/g, ' ')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x00-\x7f]/g, '?');
}

/** Cut `name` to `MAX_ENTRY_NAME_BYTES`, keeping a short extension and whole code points. */
function capBytes(name: string): string {
  if (utf8Length(name) <= MAX_ENTRY_NAME_BYTES) return name;
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
  const budget = MAX_ENTRY_NAME_BYTES - utf8Length(ext);
  let stem = '';
  for (const ch of name.slice(0, name.length - ext.length)) {
    if (utf8Length(stem + ch) > budget) break;
    stem += ch;
  }
  return stem + ext;
}

/**
 * A file name safe to use as one ZIP entry or download name on any common
 * system. Any directory part is dropped. Controls, Windows-reserved characters
 * (including ":", so "C:x.las" becomes "C_x.las") become underscores, invisible
 * characters are removed, trailing dots and spaces are trimmed, a Windows device
 * name gains a leading underscore, and the result is capped at
 * `MAX_ENTRY_NAME_BYTES`. A name with nothing left but dots falls back to
 * `fallback`.
 */
export function safeEntryName(name: string, fallback = 'file'): string {
  const slash = Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\'));
  let leaf = (slash >= 0 ? name.slice(slash + 1) : name)
    .replace(CONTROL, '_')
    .replace(INVISIBLE, '')
    .replace(WINDOWS_RESERVED_CHARS, '_')
    .trim();
  // Nothing but dots and spaces names no file.
  if (/^[. ]*$/.test(leaf)) return fallback;
  // A leading dot makes a hidden file in a ZIP or a download.
  leaf = withoutTrailing(leaf.replace(/^\.+/, '_'));
  if (WINDOWS_DEVICE.test(leaf)) leaf = `_${leaf}`;
  // Cutting can leave a dot or space at the end; trim again so the result is
  // stable when passed through this function a second time.
  leaf = withoutTrailing(capBytes(leaf));
  return leaf.length === 0 ? fallback : leaf;
}

/**
 * Why a ZIP entry name cannot be written, or null when it can. A relative path
 * with `/` separators is allowed; controls, invisible characters, backslashes,
 * a leading slash or drive letter, empty segments and `.` or `..` segments are
 * not.
 */
export function unsafeEntryName(name: string): string | null {
  if (name.length === 0) return 'the name is empty';
  if (UNSAFE_CHAR.test(name)) return 'the name contains a control or invisible character';
  if (name.includes('\\')) return 'the name contains a backslash';
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return 'the name is an absolute path';
  for (const part of name.split('/')) {
    if (part === '' || part === '.' || part === '..') return 'the name has an empty, "." or ".." path segment';
  }
  return null;
}
