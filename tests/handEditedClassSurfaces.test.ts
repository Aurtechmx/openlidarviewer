/**
 * handEditedClassSurfaces.test.ts: the Dataset Story, Export Health and the
 * Export panel name the producer's classes edited by hand in the viewer as
 * edited, as the report and the written file do. Edits made in this session
 * (the class edit history) and edits an earlier session recorded in the file
 * (a reopened XYZ with its EDITED note) read the same way.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { PointCloud } from '../src/model/PointCloud';
import { buildExportHealth, storyClassification } from '../src/intelligence/scanStory';
import { buildExportSummary } from '../src/export/exportSummary';
import { CLASSES_EDITED_IN_VIEWER_LABEL, CLASSES_EDITED_IN_VIEWER_TEXT } from '../src/export/clearedClassNote';
import { toXyzBytes } from '../src/io/exporters';
import { loadXyz } from '../src/io/loadXyz';
import { FakeEl, installFakeDom } from './helpers/exportPanelHarness';

beforeAll(installFakeDom);

const CODES = [2, 2, 6, 1];
const cloud = (mark?: { edited?: boolean; originUnknown?: boolean }): PointCloud => new PointCloud({
  positions: new Float32Array(CODES.length * 3).map((_, i) => i),
  origin: [500000, 4100000, 0],
  classification: Uint8Array.from(CODES),
  sourceFormat: 'las',
  name: 'survey.las',
  ...(mark ? { classMark: { state: 'source' as const, frame: 0, ...mark } } : {}),
});
const handEdited = (): PointCloud => { const c = cloud(); c.classHandEdits = true; return c; };

/** A hand-edited scan written to XYZ with its EDITED note, then opened again. */
async function reopenedXyz(): Promise<PointCloud> {
  const bytes = toXyzBytes(handEdited(), ' ', undefined, undefined, undefined, undefined, undefined, true);
  expect(new TextDecoder().decode(bytes)).toContain('# classification: EDITED');
  const copy = bytes.slice().buffer;
  return loadXyz(copy, 'back.xyz');
}

const classRow = (c: PointCloud) => buildExportHealth({ classification: storyClassification(c) }).rows.find((r) => r.label === 'Classification')!;

describe('Dataset Story and Export Health', () => {
  it('reads the producer classes as delivered as source, at the good tier', () => {
    expect(storyClassification(cloud())).toBe('source');
    expect(classRow(cloud())).toEqual({ label: 'Classification', value: 'Source (producer)', tier: 'good' });
  });

  it('reads hand edits made in this session as edited, at caution', () => {
    expect(storyClassification(handEdited())).toBe('edited');
    expect(classRow(handEdited())).toEqual({ label: 'Classification', value: CLASSES_EDITED_IN_VIEWER_LABEL, tier: 'caution' });
    expect(buildExportHealth({ classification: 'edited' }).verdict).toBe('caution');
  });

  it('reads edits an earlier session recorded in the file as edited', () => {
    expect(storyClassification(cloud({ edited: true }))).toBe('edited');
    expect(classRow(cloud({ edited: true })).tier).toBe('caution');
  });

  it('reads a reopened XYZ carrying the EDITED note as edited', async () => {
    const back = await reopenedXyz();
    expect(back.classificationProvenance).toBe('source');
    expect(back.classMark.edited).toBe(true);
    expect(storyClassification(back)).toBe('edited');
    expect(classRow(back).value).toBe(CLASSES_EDITED_IN_VIEWER_LABEL);
  });

  it('keeps unknown origin, derived and cleared as they were', () => {
    expect(storyClassification(cloud({ originUnknown: true }))).toBe('unknown');
    expect(storyClassification(cloud({ originUnknown: true, edited: true }))).toBe('unknown');
    const derived = new PointCloud({ positions: new Float32Array(3), origin: [0, 0, 0], sourceFormat: 'las', name: 'd.las', classification: Uint8Array.of(2), classMark: { state: 'derived', frame: 0 } });
    expect(storyClassification(derived)).toBe('derived');
    expect(storyClassification(new PointCloud({ positions: new Float32Array(3), origin: [0, 0, 0], sourceFormat: 'las', name: 'n.las' }))).toBe('none');
  });
});

describe('Export panel class row and summary', () => {
  const summaryOf = (over: object) => buildExportSummary({ pointCount: 4, format: 'las', classification: 'source', includeClassification: true, ...over } as never).classificationLabel;

  it('the summary names hand-edited producer classes as edited', () => {
    expect(summaryOf({})).toBe('Classification included (source)');
    expect(summaryOf({ classEditedInViewer: true })).toBe(`Classification included (${CLASSES_EDITED_IN_VIEWER_TEXT})`);
    // Unknown origin wins: those codes are never called the producer's.
    expect(summaryOf({ classEditedInViewer: true, classOriginUnknown: true })).toBe('Classification included (origin unknown)');
  });

  async function panelOn(c: PointCloud) {
    const { ExportPanel } = await import('../src/ui/ExportPanel');
    const p = new ExportPanel({ getCloud: () => c, hasFullSource: () => false, isReduced: () => false, getFullCloud: () => Promise.resolve(null) });
    const root = p.element as unknown as FakeEl;
    const hint = root.findByClass('olv-export-fullres').find((r) => r.textContent.includes('Include classification'))!
      .findByClass('olv-export-fullres-hint')[0].textContent;
    const lines = root.findByClass('olv-export-summary-line').map((l) => l.textContent);
    return { hint, lines };
  }

  it('says From the source file only for the producer classes as delivered', async () => {
    const { hint, lines } = await panelOn(cloud());
    expect(hint).toBe('From the source file.');
    expect(lines).toContain('Classification included (source)');
  });

  for (const [name, make] of [['this session', handEdited], ['an earlier session the file records', () => cloud({ edited: true })]] as const) {
    it(`says the classes were edited by hand for edits from ${name}`, async () => {
      const { hint, lines } = await panelOn(make());
      expect(hint).toBe(`${CLASSES_EDITED_IN_VIEWER_LABEL}.`);
      expect(lines).toContain(`Classification included (${CLASSES_EDITED_IN_VIEWER_TEXT})`);
      expect(lines.join(' ')).not.toContain('(source)');
    });
  }

  it('reads a reopened XYZ carrying the EDITED note the same way', async () => {
    const { hint } = await panelOn(await reopenedXyz());
    expect(hint).toBe(`${CLASSES_EDITED_IN_VIEWER_LABEL}.`);
  });
});
