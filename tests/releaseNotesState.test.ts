/**
 * Release mode refuses notes still marked as a draft. A draft says the cut has
 * no tag and no publication date, so a release that ships it beside a dated
 * CITATION.cff and codemeta.json would state both.
 */
import { existsSync, readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
// @ts-expect-error: plain .mjs tooling module, no type declarations
import { prereleaseStateProblem, prereleaseStateProblems, releaseNotesProblem, DRAFT_MARKER } from '../scripts/lib/releaseNotesState.mjs';

const PATH = 'docs/releases/RELEASE_NOTES_v9.9.9.md';
const DRAFT = '# OpenLiDARViewer v9.9.9\n\n<!-- release-notes: draft -->\n\nIt has no tag and no publication date.\n';
const FINISHED = '# OpenLiDARViewer v9.9.9\n\nReleased with tag v9.9.9.\n';

describe('release notes state', () => {
  it('refuses draft notes in release mode', () => {
    expect(releaseNotesProblem(DRAFT, PATH, true)).toEqual({ level: 'error', message: expect.stringContaining('marked as draft') });
  });

  it('only notes the draft outside release mode', () => {
    expect(releaseNotesProblem(DRAFT, PATH, false)?.level).toBe('warn');
  });

  it('accepts finished notes in release mode', () => {
    expect(releaseNotesProblem(FINISHED, PATH, true)).toBeNull();
  });

  it('refuses a work-in-progress placeholder in either mode', () => {
    expect(releaseNotesProblem(`${FINISHED}\nWork in progress.\n`, PATH, false)?.level).toBe('error');
  });

  it('matches the marker only as a line of its own', () => {
    expect(DRAFT_MARKER.test('See `<!-- release-notes: draft -->` in the notes.')).toBe(false);
  });
});

describe('a release document that calls its version a development cut', () => {
  const docs = [
    ...['RELEASE_NOTES', 'KNOWN_LIMITATIONS', 'VALIDATION_REPORT', 'REPRODUCIBILITY'].map((d) => `docs/releases/${d}_v0.7.3-alpha.1.md`),
    'docs-site/releases/v0.7.3-alpha.1.md',
  ];
  const VARIANTS = ['**This is a development cut on the way to v9.9.9.** It has no tag', 'v9.9.9 is a development cut on the way.',
    'v9.9.8 is the current published release; its notes are beside these.',
    'It has no DOI and no publication date.',
    'Its test figures are not release-authoritative.',
    'The current release is **v9.9.9**, a development cut on the way to v9.9.9; the latest published release is v9.9.8.',
  ];

  it('is refused for a final version and accepted for a pre-release', () => {
    for (const text of VARIANTS) {
      expect(prereleaseStateProblem(`# T\n\n${text}\n`, PATH, '9.9.9')).toContain(`${PATH}:3`);
      expect(prereleaseStateProblem(text, PATH, '9.9.9-alpha.1')).toBeNull();
    }
    expect(prereleaseStateProblem(FINISHED, PATH, '9.9.9')).toBeNull();
    expect(prereleaseStateProblem('From the [latest published release](https://example.org), choose the ZIP.', 'README.md', '9.9.9')).toBeNull();
  });

  it('gives the line of the document when only a section of it is read', () => {
    expect(prereleaseStateProblem('## [9.9.9]\n\nIt carries no DOI.', 'CHANGELOG.md', '9.9.9', 40)).toContain('CHANGELOG.md:42');
  });

  it('is found in the README and in the CHANGELOG section of the version, and not in another section', () => {
    const tree: Record<string, string> = {
      'README.md': '# T\n\nThe current release is **v9.9.9**; the latest published release is v9.9.8.\n',
      'CHANGELOG.md': '# Changelog\n\n## [9.9.9] - 2031-01-01\n\nIt carries no DOI.\n\n## [9.9.8-alpha.1] - 2030-01-01\n\nA development cut.\n',
    };
    const read = (p: string): string | null => tree[p] ?? null;
    expect(prereleaseStateProblems('9.9.9', read)).toEqual([expect.stringContaining('README.md:3'), expect.stringContaining('CHANGELOG.md:5')]);
    tree['README.md'] = 'The current release is **v9.9.9**.';
    tree['CHANGELOG.md'] = tree['CHANGELOG.md']!.replace('It carries no DOI.', 'Released.');
    expect(prereleaseStateProblems('9.9.9', read)).toEqual([]);
  });

  it.runIf(docs.every((d) => existsSync(d)))('recognises the wording the development documents carry', () => {
    for (const d of docs) expect(prereleaseStateProblem(readFileSync(d, 'utf8'), d, '0.7.3'), d).not.toBeNull();
  });
});
