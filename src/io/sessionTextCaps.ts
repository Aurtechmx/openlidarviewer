/**
 * sessionTextCaps.ts: how long a text field in a session file may be.
 *
 * A session file is untrusted input. The file's byte ceiling bounds it as a
 * whole; these caps bound single identifiers, names and titles, each well past
 * anything the app writes. A field past its cap refuses the file: cutting it
 * would reopen a different record than the one saved, and the next save would
 * make that permanent.
 *
 * An annotation note has no cap here. The annotation editor refuses to save a
 * new or edited note above its own limit, but keeps a longer note that a
 * session already holds, so a cap on read would refuse a session the app
 * itself saved.
 */

/** An identifier the app mints (annotation, measurement, layer) or its version string. */
export const MAX_SESSION_ID_CHARS = 256;

/** A display name: a layer's name (a file name) or a coordinate system's name. */
export const MAX_SESSION_NAME_CHARS = 1024;

/** An annotation title. The editor's title field takes 120 characters. */
export const MAX_ANNOTATION_TITLE_CHARS = 512;

/**
 * `value`, or a refusal when it is longer than `cap`. `what` names the field
 * with its article ("an annotation title").
 */
export function textWithinCap(value: string, cap: number, what: string): string {
  if (value.length > cap) {
    throw new Error(
      `Session holds ${what} of ${value.length.toLocaleString('en-US')} characters, above the `
        + `${cap.toLocaleString('en-US')} this viewer will load. `
        + 'None of the file is loaded.',
    );
  }
  return value;
}
