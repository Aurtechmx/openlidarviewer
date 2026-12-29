/**
 * reviewFindingTitleLength.test.ts: a package whose finding has a long title
 * or note reopens, and one the package format cannot hold is refused by name.
 * A long file name is shortened where a package lists it.
 */
import { describe, it, expect } from 'vitest';
import { assembleReviewPackage, type AssembleInput } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { openReviewPackage } from '../src/review/openPackage';
import { REVIEW_NAME_MAX, REVIEW_NOTE_MAX, REVIEW_TITLE_MAX } from '../src/review/packageManifest';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';
import type { FindingViewChoice } from '../src/review/packageViews';

const camera = { position: [1, 0, 10], target: [1, 0, 0] };

function assemble(titles: readonly string[], choice: FindingViewChoice = { kind: 'snapshot' }, viewName = 'Overview', more: { note?: string; files?: Partial<AssembleInput> } = {}) {
  const annotations = titles.map((title, i) => ({
    id: `note-${i + 1}`, title, type: 'issue', createdAt: 1, updatedAt: 1,
    localPosition: { x: 1, y: 2, z: 3 }, cameraState: camera, owner: { layerId: 'L1', frame: 'source-local' },
    ...(more.note === undefined ? {} : { note: more.note }),
  }));
  const sessionJson = serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [{ name: viewName, camera }], measurements: [], annotations } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
  return assembleReviewPackage({
    sessionJson, title: 'Field report', project: {}, createdAt: '2026-12-25T00:00:00Z',
    generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sources: [{ id: 'L1', name: 'scan.laz', sha256: null, sha256Note: 'not computed', file: null }],
    includeScans: false, overview: null, report: null, attachmentBlob: () => undefined,
    findings: annotations.map((a) => ({ id: a.id, choice })),
    ...more.files,
  });
}

async function reopened(titles: readonly string[], choice?: FindingViewChoice, viewName?: string) {
  const { input } = await assemble(titles, choice, viewName);
  const pkg = await openReviewPackage((await buildReviewPackage(input)).blob);
  const sessionFile = input.files.find((f) => f.type === 'session')!;
  const session = parseSession(new TextDecoder().decode(sessionFile.bytes as Uint8Array));
  return { manifest: pkg.manifest, session };
}

/** A high surrogate with no low surrogate after it, or a low one with no high before it. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('a finding title near the 300 characters a package holds', () => {
  it('has a view label written in full when the label is 300 characters', async () => {
    const title = 'z'.repeat(291);
    const { manifest, session } = await reopened([title]);
    expect(manifest.findings[0]!.title).toBe(title);
    expect(manifest.views[0]!.title).toBe(`Finding: ${title}`);
    expect(manifest.views[0]!.title).toHaveLength(300);
    expect(session.views.at(-1)!.name).toBe(manifest.views[0]!.title);
  });

  it.each([292, 300])('keeps a title of %i characters whole and shortens only the view label', async (length) => {
    const title = 'z'.repeat(length);
    const { manifest, session } = await reopened([title]);
    expect(manifest.findings[0]!.title).toBe(title);
    expect(session.annotations[0]!.title).toBe(title);
    const label = manifest.views[0]!.title;
    expect(label).toBe(`Finding: ${'z'.repeat(290)}…`);
    expect(label).toHaveLength(REVIEW_TITLE_MAX);
    expect(session.views[manifest.views[0]!.sessionView!]!.name).toBe(label);
  });

  it('gives two long titles that shorten to one label two labels within the limit', async () => {
    const { manifest } = await reopened([`${'z'.repeat(295)}A`, `${'z'.repeat(295)}B`]);
    const labels = manifest.views.map((v) => v.title);
    expect(labels[0]).toBe(`Finding: ${'z'.repeat(290)}…`);
    expect(labels[1]).toBe(`Finding: ${'z'.repeat(286)}… (2)`);
    expect(labels.every((l) => l.length <= REVIEW_TITLE_MAX)).toBe(true);
    expect(manifest.findings.map((f) => f.viewId)).toEqual(['view-1', 'view-2']);
  });

  it('keeps the numbering suffix within the limit for a label that is exactly 300 characters twice', async () => {
    const title = 'z'.repeat(291);
    const { manifest } = await reopened([title, title]);
    expect(manifest.views.map((v) => v.title)).toEqual([`Finding: ${title}`, `Finding: ${'z'.repeat(286)}… (2)`]);
  });

  it('does not cut a character outside the Basic Multilingual Plane in two', async () => {
    // Each 𝒳 is two UTF-16 units, so a cut at an odd unit falls inside one.
    for (const lead of ['', 'a']) {
      const title = lead + '𝒳'.repeat(148);
      const { manifest } = await reopened([title]);
      const label = manifest.views[0]!.title;
      expect(manifest.findings[0]!.title).toBe(title);
      expect(label.length).toBeLessThanOrEqual(REVIEW_TITLE_MAX);
      expect(label).not.toMatch(LONE_SURROGATE);
      expect(label.endsWith('𝒳…')).toBe(true);
    }
  });

  it('shortens the listed title of a chosen saved view and leaves its name in the session', async () => {
    const viewName = 'v'.repeat(320);
    const { manifest, session } = await reopened(['Crack'], { kind: 'existing', viewName }, viewName);
    expect(manifest.views[0]!.title).toBe(`${'v'.repeat(299)}…`);
    expect(session.views[0]!.name).toBe(viewName);
  });

  it.each([301, 512])('refuses a title of %i characters before writing and names the finding', async (length) => {
    const title = `Crack at pier 2 ${'z'.repeat(length - 16)}`;
    await expect(assemble(['Spall', title])).rejects.toThrow(
      `The finding “Crack at pier 2 ${'z'.repeat(24)}…” has a title of ${length} characters, and a review package holds at most 300. Shorten the title, or untick the finding.`,
    );
  });
});

describe('a finding note near the 4,000 characters a package holds', () => {
  it('is kept whole at 4,000 characters', async () => {
    const note = 'n'.repeat(REVIEW_NOTE_MAX);
    const { input } = await assemble(['Crack'], undefined, undefined, { note });
    const { manifest } = await openReviewPackage((await buildReviewPackage(input)).blob);
    expect(REVIEW_NOTE_MAX).toBe(4000);
    expect(manifest.findings[0]!.note).toBe(note);
  });

  it.each([[4001, '4,001'], [1_000_000, '1,000,000']])('is refused at %i characters before writing, with the finding named', async (length, written) => {
    await expect(assemble(['Crack at pier 2'], undefined, undefined, { note: 'n'.repeat(length) })).rejects.toThrow(
      `The finding “Crack at pier 2” has a note of ${written} characters, and a review package holds at most 4,000. Shorten the note, or untick the finding.`,
    );
  });
});

describe('a file name longer than the 200 characters a package lists', () => {
  it('is shortened in the file list and kept as the name of the image layer', async () => {
    const name = `${'o'.repeat(251)}.tif`;
    const { input } = await assemble(['Crack'], undefined, undefined, {
      files: {
        imageLayers: [{ name, bytes: new Uint8Array([0x49, 0x49, 42, 0]), opacity: 1 }],
        report: { name: `${'r'.repeat(251)}-field.pdf`, bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]) },
      },
    });
    const { manifest } = await openReviewPackage((await buildReviewPackage(input)).blob);
    const listed = (type: string) => manifest.artifacts.find((a) => a.type === type)!.name;
    expect(listed('image')).toBe(`${'o'.repeat(REVIEW_NAME_MAX - 1)}…`);
    expect(listed('report')).toBe(`${'r'.repeat(REVIEW_NAME_MAX - 1)}…`);
    expect(manifest.imageLayers![0]!.name).toBe(name);
  });
});
