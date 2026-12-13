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
