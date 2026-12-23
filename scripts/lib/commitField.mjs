/**
 * commitField.mjs: whether a value in a record names a commit.
 *
 * A pending record may hold an all-zero hash as a placeholder. Once a result is
 * recorded, a reader has to be able to look the commit up. This check reads the
 * value only, so it gives the same answer in a checkout, a shallow clone and an
 * extracted archive.
 */

/** Why `value` does not name a commit, or null when its shape is right. */
export function commitFieldProblem(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{7,40}$/.test(value)) {
    return `is not a commit hash (expected 7 to 40 lowercase hex digits, found ${JSON.stringify(value)})`;
  }
  if (/^0+$/.test(value)) return 'is all zeros, which is a placeholder and not a commit';
  return null;
}
