/**
 * Release mode refuses notes still marked as a draft. A draft says the cut has
 * no tag and no publication date, so a release that ships it beside a dated
 * CITATION.cff and codemeta.json would state both.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error: plain .mjs tooling module, no type declarations
import { releaseNotesProblem, DRAFT_MARKER } from '../scripts/lib/releaseNotesState.mjs';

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
