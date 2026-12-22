/**
 * releaseNotesState.mjs: are a release's notes finished?
 *
 * Notes written ahead of a release carry the marker `<!-- release-notes: draft -->`
 * until the release decision is made. A draft says the cut has no tag and no
 * publication date, so release metadata that names a date beside it describes
 * two different things. Release mode refuses the marker; elsewhere it is a note.
 */

export const DRAFT_MARKER = /^<!--\s*release-notes:\s*draft\s*-->\s*$/m;

/**
 * The problem a set of notes poses for the given mode, or null.
 * @param {string} text the notes
 * @param {string} path the notes path, for the message
 * @param {boolean} releaseMode true under OLV_GATE_MODE=release
 * @returns {{ level: 'error' | 'warn', message: string } | null}
 */
export function releaseNotesProblem(text, path, releaseMode) {
  const wip = text.match(/work in progress|in progress/i);
  if (wip) return { level: 'error', message: `${path} still says "${wip[0]}". Finish the notes before release.` };
  if (DRAFT_MARKER.test(text)) {
    const message = `${path} is marked as draft notes. Write the finished notes and remove the marker before release.`;
    return { level: releaseMode ? 'error' : 'warn', message };
  }
  return null;
}

/** Sentences that describe the document's own version as not yet released. */
const PRERELEASE_STATE = /\bis a development cut\b|\bA development cut on the way\b|\bIt has no tag\b/;

/**
 * The problem a release document poses when it still says its version is a
 * development cut, or null. A version with a pre-release suffix may say so.
 * @param {string} text the document
 * @param {string} path the document path, for the message
 * @param {string} version the package version
 * @returns {string | null}
 */
export function prereleaseStateProblem(text, path, version) {
  if (version.includes('-')) return null;
  const line = text.split('\n').findIndex((l) => PRERELEASE_STATE.test(l));
  return line < 0 ? null : `${path}:${line + 1} still describes v${version} as a development cut with no tag. State the release before tagging.`;
}
