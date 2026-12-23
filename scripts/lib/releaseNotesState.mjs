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

/** Wording that describes a version as not yet released. */
export const PRERELEASE_PROSE = /development cut|on the way to v|\bno tag\b|\bno DOI\b|no publication date|not release-authoritative|published release is|is the current published release/i;

/**
 * The problem a release document poses when it still reads as a pre-release, or
 * null. A version with a pre-release suffix may say so.
 * @param {string} text the document, or the part of it to check
 * @param {string} path the document path, for the message
 * @param {string} version the package version
 * @param {number} firstLine the line of the document `text` starts at
 * @returns {string | null}
 */
export function prereleaseStateProblem(text, path, version, firstLine = 1) {
  if (version.includes('-')) return null;
  const lines = text.split('\n');
  const at = lines.findIndex((l) => PRERELEASE_PROSE.test(l));
  if (at < 0) return null;
  const words = PRERELEASE_PROSE.exec(lines[at])[0];
  return `${path}:${firstLine + at} still reads as a pre-release of v${version} ("${words}"). State the release before tagging.`;
}

/**
 * The pre-release wording left in the public documents of `version`: its
 * release documents, its docs-site page, README.md and its CHANGELOG section.
 * @param {string} version the package version
 * @param {(path: string) => string | null} read a document's text, or null when it is absent
 * @returns {string[]} one problem per document
 */
export function prereleaseStateProblems(version, read) {
  const problems = [
    ...['RELEASE_NOTES', 'KNOWN_LIMITATIONS', 'VALIDATION_REPORT', 'REPRODUCIBILITY'].map((d) => `docs/releases/${d}_v${version}.md`),
    `docs-site/releases/v${version}.md`,
    'README.md',
  ].map((path) => prereleaseStateProblem(read(path) ?? '', path, version));
  const lines = (read('CHANGELOG.md') ?? '').split('\n');
  const start = lines.findIndex((l) => l.startsWith(`## [${version}]`));
  if (start >= 0) {
    const next = lines.findIndex((l, i) => i > start && l.startsWith('## ['));
    const section = lines.slice(start, next < 0 ? undefined : next).join('\n');
    problems.push(prereleaseStateProblem(section, 'CHANGELOG.md', version, start + 1));
  }
  return problems.filter((p) => p !== null);
}
