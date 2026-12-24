/**
 * A note saved from a terrain inspection, through a session, the package dialog
 * and a review package. Its terrain data leaves the app in a package only as
 * the record the author ticks.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ modals: [] as Array<{ body: unknown; footer: unknown }> }));
vi.mock('../src/ui/Modal', async () => {
  const { FakeEl } = await import('./helpers/liveFakeDom');
  return { openModal: (o: { body: unknown; footer: unknown; onClose?: () => void }) => { h.modals.push(o); return { element: new FakeEl('div'), close: () => o.onClose?.() }; } };
});

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { flaggedTerrain } from './helpers/inspectedTerrain';
import { inspectionOf } from './helpers/terrainInspection';
import { terrainFindingOffers } from '../src/app/terrainFindingRecord';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';
import { createAnnotation, type Annotation } from '../src/render/annotate/types';
import { analysisRecordFile, readAnalysisRecord } from '../src/review/analysisRecords';
import { assembleReviewPackage } from '../src/review/assemblePackage';
import { buildReviewPackage, formatOneCopy } from '../src/review/buildPackage';
import { openReviewPackage, type OpenedReviewPackage } from '../src/review/openPackage';
import { unitSymbol } from '../src/app/checkpointWiring';
import { attentionScaleOf } from '../src/terrain/export/attentionInputs';
import { groupAt } from '../src/terrain/inspection/attentionGroups';
import { parseTerrainFinding, type TerrainFinding } from '../src/terrain/inspection/findingRecord';
import { groupText, groupTitle, terrainFindingOf } from '../src/terrain/inspection/saveFinding';
import { openReviewPackageDialog, type DialogTerrainRecord, type ReviewPackageChoices } from '../src/ui/reviewPackageDialog';

const FRAME = { worldOrigin: { x: 500_000, y: 4_000_000 }, linearUnit: 'metre' as const, verticalUnitToMetres: 1 };
const terrain = flaggedTerrain();
const scale = attentionScaleOf(terrain, FRAME);
const BASIS = { analysedPointCount: 900, declaredPointCount: 1000, coverage: 'sampled' as const, loadStride: 2 };

const inspection = inspectionOf(terrain, FRAME);
const finding = (basis: Parameters<typeof terrainFindingOf>[3] = BASIS): TerrainFinding => terrainFindingOf(inspection, groupAt(inspection.table, 0), scale, basis);
const note = (over: Partial<Annotation> = {}): Annotation => ({
  ...createAnnotation({ title: groupTitle(groupAt(inspection.table, 0)), note: 'Shrub', type: 'note', localPosition: { x: 1, y: 2, z: 3 }, cameraState: { position: [0, 0, 9], target: [0, 0, 0] } as never, terrainFinding: finding() }, 1),
  id: 'n1', ...over,
});
const sessionOf = (annotations: readonly Annotation[]): string =>
  serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);

describe('a saved finding', () => {
  it('states the group in its note text and keeps the exact figures as data', () => {
    const g = groupAt(inspection.table, 0);
    expect(groupTitle(g)).toBe('Long interpolation, 12 terrain cells');
    expect(groupText(g, scale)).toBe('Highest level 3. Level 1: 0, level 2: 0, level 3: 12. 0 measured and 12 interpolated. No cell has a residual. Columns 8 to 11, rows 5 to 7 from the south.');
    expect(finding().payload).toMatchObject({ gridId: inspection.gridId, componentKey: 5 * 14 + 8, focusCell: [8, 5], bounds: [8, 5, 11, 7], levelCounts: [0, 0, 12] });
  });

  it('gives no residual when the height unit is not known', () => {
    const t = flaggedTerrain({ verticalScaleResolved: false });
    const frame = { ...FRAME, verticalUnitToMetres: null };
    const i = inspectionOf(t, frame);
    for (let k = 0; k < i.table.count; k++) expect(terrainFindingOf(i, groupAt(i.table, k), attentionScaleOf(t, frame), null).payload).toMatchObject({ maxResidual: null, zUnit: null });
  });

  it('names the foot of the residual as the checkpoint and zone summaries do', () => {
    for (const [factor, unit] of [[1, 'm'], [0.3048, 'ft'], [1200 / 3937, 'US ft']] as const) {
      const frame = { ...FRAME, verticalUnitToMetres: factor };
      const i = inspectionOf(terrain, frame);
      const s = attentionScaleOf(terrain, frame);
      const k = Array.from({ length: i.table.count }, (_, x) => x).find((x) => groupAt(i.table, x).maxResidual !== null)!;
      const g = groupAt(i.table, k);
      expect(terrainFindingOf(i, g, s, null).payload.zUnit, unit).toBe(unit);
      expect(groupText(g, s)).toContain(` ${unit}. Columns`);
      expect(unitSymbol(factor)).toBe(unit);
    }
  });

  it('has another parameter digest with sensitivity than without', () => {
    const { dtm } = terrain;
    const with_ = inspectionOf(terrain, FRAME, [dtm, dtm]);
    expect(with_.gridId).toBe(inspection.gridId);
    expect(terrainFindingOf(with_, groupAt(with_.table, 0), scale, null).parametersSha256).not.toBe(finding().parametersSha256);
  });

  it('survives a saved session, and a damaged one is dropped while its note stays', () => {
    const back = parseSession(sessionOf([note()])).annotations![0]!;
    expect(back.terrainFinding).toEqual(finding());
    const bad = note({ terrainFinding: { ...finding(), payload: { ...finding().payload, measured: 99 } } });
    const kept = parseSession(sessionOf([bad])).annotations![0]!;
    expect([kept.title, kept.note, kept.terrainFinding]).toEqual([bad.title, 'Shrub', undefined]);
    expect(parseTerrainFinding({ ...finding(), extra: 1 })).toBeNull();
  });

  it('adds nothing to the session of a note with no terrain data', () => {
    const { terrainFinding: _t, ...plain } = note();
    expect(sessionOf([plain as Annotation])).not.toContain('terrainFinding');
  });
});

describe('the record offered for it', () => {
  const offers = (a: Annotation, ids: readonly string[] = ['s1']) => terrainFindingOffers([a], ids)[0]!;

  it('is a valid terrain finding record of the only scan, or of the scan the note names', () => {
    const o = offers(note());
    expect(o.unavailable).toBeNull();
    const { entry, file } = analysisRecordFile(o.record());
    const read = readAnalysisRecord(entry, file.bytes);
    expect(read).toMatchObject({ ok: true, record: { kind: 'terrain-finding', sourceId: 's1', findingId: 'n1', payload: finding().payload } });
    expect((o.lines() as string[]).join(' ')).toContain('long interpolation');
    expect(offers(note({ owner: { layerId: 's2', frame: 'project' } }), ['s1', 's2']).record().sourceId).toBe('s2');
  });

  it('is refused with its reason', () => {
    const why = (a: Annotation, ids?: readonly string[]) => offers(a, ids).unavailable;
    expect(why(note({ sourceRecord: {} as never }))).toBe('The open scan is not confirmed to be the one it was made on.');
    expect(why(note({ owner: { layerId: 's9', frame: 'project' } }))).toBe('Its scan is not open.');
    expect(why(note(), ['s1', 's2'])).toBe('Its scan is not open.');
    expect(why(note({ terrainFinding: finding(null) }))).toBe('The analysis did not record how many points it read.');
    expect(why(note({ terrainFinding: finding({ ...BASIS, scanCount: 2 }) }))).toBe('Its terrain was made from 2 scans together, and a record names one scan.');
  });

  it('numbers the records and skips notes with no terrain data', () => {
    const made = terrainFindingOffers([note(), { id: 'x' }, note({ id: 'n2' })], ['s1']);
    expect(made.map((o) => [o.findingId, o.record().id])).toEqual([['n1', 'terrain-finding-1'], ['n2', 'terrain-finding-2']]);
  });
});

describe('the package', () => {
  const pack = async (ticked: boolean): Promise<{ pkg: OpenedReviewPackage; made: Awaited<ReturnType<typeof assembleReviewPackage>> }> => {
    const a = note();
    const made = await assembleReviewPackage({
      title: 'Hill', project: {}, createdAt: '2026-12-24T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
      sessionJson: sessionOf([a, note({ id: 'n2', title: 'Second' })]),
      findings: [{ id: 'n1', choice: { kind: 'snapshot' } }, { id: 'n2', choice: { kind: 'snapshot' } }],
      sources: [{ id: 's1', name: 'hill.laz', sha256: null, file: null }],
      includeScans: false, report: null, overview: null, attachmentBlob: () => undefined,
      ...(ticked ? { analysis: [terrainFindingOffers([a], ['s1'])[0]!.record()] } : {}),
    });
    return { pkg: await openReviewPackage((await buildReviewPackage(made.input)).blob), made };
  };
  const session = async (p: OpenedReviewPackage) => {
    const r = await p.readArtifact(p.manifest.session!);
    if (!r.ok) throw new Error(r.message);
    return parseSession(new TextDecoder().decode(r.bytes)).annotations!;
  };

  it('has no terrain data and stays format 1 while nothing is ticked', async () => {
    const { pkg } = await pack(false);
    expect(pkg.manifest.version).toBe(1);
    expect((await session(pkg)).map((a) => [a.id, a.note, a.terrainFinding])).toEqual([['n1', 'Shrub', undefined], ['n2', 'Shrub', undefined]]);
  });

  it('holds the record of the ticked finding with the view it opens, and the data of no other note', async () => {
    const { pkg, made } = await pack(true);
    expect(made.notes).toEqual([]);
    expect(pkg.manifest).toMatchObject({ version: 2, analysisRecords: [{ id: 'terrain-finding-1', findingId: 'n1', viewId: pkg.manifest.findings[0]!.viewId }] });
    expect((await session(pkg)).map((a) => a.terrainFinding !== undefined)).toEqual([true, false]);
  });

  it('has a format 1 copy that names the record it leaves out and holds none of its data', async () => {
    const { made } = await pack(true);
    const copy = formatOneCopy(made.input);
    expect(copy.omitted).toEqual(['Terrain record (hill.laz)']);
    const pkg = await openReviewPackage((await buildReviewPackage(copy.input)).blob);
    expect(pkg.manifest.version).toBe(1);
    expect((await session(pkg)).every((a) => a.terrainFinding === undefined)).toBe(true);
    const bytes = await pkg.readArtifact(pkg.manifest.session!);
    expect(bytes.ok && new TextDecoder().decode(bytes.bytes)).not.toContain('gridId');
  });
});

describe('the package dialog', () => {
  beforeAll(() => installLiveFakeDom());
  type Input = FakeEl & { checked: boolean };
  const open = (record: Partial<DialogTerrainRecord> = {}) => {
    const result = openReviewPackageDialog({
      title: 'Hill', viewNames: [], scans: [],
      findings: [{ id: 'n1', title: 'Low support', hasCamera: true, terrainRecord: { unavailable: null, lines: () => ['6 cells.'], ...record } }, { id: 'n2', title: 'Crack', hasCamera: true }],
    });
    const { body, footer } = h.modals.at(-1) as { body: FakeEl; footer: FakeEl };
    const by = (label: string) => body.find((e) => e.attrs['aria-label'] === label) as Input;
    return {
      body, by,
      box: by('Include the terrain record of Low support'),
      tick: (i: Input, on: boolean) => { i.checked = on; i.fire('change'); },
      create: (): Promise<ReviewPackageChoices | null> => { footer.find((e) => e.ownText === 'Create package')!.fire('click'); return result; },
    };
  };

  it('offers a record only on a finding that has one, off until it is ticked', async () => {
    const d = open();
    expect(d.body.findAll((e) => /^Include the terrain record/.test(e.attrs['aria-label'] ?? ''))).toHaveLength(1);
    expect(d.box.checked).toBe(false);
    expect(d.body.textContent).not.toContain('6 cells.');
    expect((await d.create())!.findings).toEqual([{ id: 'n1', choice: { kind: 'snapshot' } }, { id: 'n2', choice: { kind: 'snapshot' } }]);
  });

  it('shows what a ticked record holds and returns the choice', async () => {
    const d = open();
    d.tick(d.box, true);
    expect(d.by('What the terrain record of Low support holds').textContent).toContain('6 cells.');
    expect((await d.create())!.findings[0]).toMatchObject({ id: 'n1', terrainRecord: true });
  });

  it('is named by the words on screen', () => {
    const label = open().box.parent!;
    const shown = label.children.find((e) => e.tagName === 'span')!.ownText;
    expect(shown).toBe('Include the terrain record');
    expect(label.children[0]!.attrs['aria-label']).toContain(shown);
  });

  it('leaves the record out with its finding', async () => {
    const d = open();
    d.tick(d.box, true);
    d.tick(d.by('Include Low support'), false);
    expect(d.box.disabled).toBe(true);
    expect(d.body.textContent).toContain('Terrain record: tick the finding to include it.');
    expect((await d.create())!.findings.map((f) => f.id)).toEqual(['n2']);
  });

  it('gives the reason when the record cannot go in', async () => {
    const off = open({ unavailable: 'Its scan is not open.' });
    expect(off.box.disabled).toBe(true);
    expect(off.body.textContent).toContain('Terrain record: Its scan is not open.');
    const refused = open({ lines: () => ({ refused: 'It holds a local path.' }) });
    refused.tick(refused.box, true);
    expect([refused.box.checked, refused.box.disabled]).toEqual([false, false]);
    expect(refused.body.textContent).toContain('The terrain record is not included. It holds a local path.');
    expect((await refused.create())!.findings[0]).not.toHaveProperty('terrainRecord');
  });
});
