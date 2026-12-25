/**
 * analysisRecords.test.ts: the structured records of a version 2 review
 * package. Each kind has a closed payload, repeats the identifiers of its
 * manifest entry, and is refused when its counts contradict each other.
 */
import { describe, it, expect } from 'vitest';
import { analysisRecordFile, readAnalysisRecord, type AnalysisRecord } from '../src/review/analysisRecords';
import { analysisRecordLines } from '../src/review/analysisText';
import { checkpointRecord, fullCheckpointRecord, SHA, terrainFindingRecord, zoneRecord } from './helpers/analysisRecords';

const enc = (v: unknown): Uint8Array => new TextEncoder().encode(typeof v === 'string' ? v : JSON.stringify(v));
type Loose = Record<string, unknown> & { payload: Record<string, unknown>; basis: Record<string, unknown> };
const loose = (r: AnalysisRecord): Loose => JSON.parse(JSON.stringify(r)) as Loose;
const all: Array<[string, () => AnalysisRecord]> = [['checkpoint-summary', checkpointRecord], ['terrain-finding', terrainFindingRecord], ['zone-summary', zoneRecord]];

describe('writing and reading a record', () => {
  it.each(all)('%s reads back as written', (kind, make) => {
    const { entry, file } = analysisRecordFile(make());
    expect(entry).toMatchObject({ id: `${kind}-1`, kind, version: 1, sourceId: 's1', path: `analysis/${kind}-1.json` });
    expect(file).toMatchObject({ path: entry.path, type: 'analysis', mediaType: 'application/json' });
    expect(readAnalysisRecord(entry, file.bytes)).toEqual({ ok: true, record: make() });
    expect(Object.keys(JSON.parse(new TextDecoder().decode(file.bytes)) as object)).not.toContain('path');
  });

  it('writes the same bytes for the same record', () => {
    expect(analysisRecordFile(zoneRecord()).file.bytes).toEqual(analysisRecordFile(zoneRecord()).file.bytes);
  });

  it('names a linked finding and view in the entry only when the record has them', () => {
    expect(analysisRecordFile(terrainFindingRecord()).entry).toMatchObject({ viewId: 'v1', findingId: 'ann-1' });
    expect(Object.keys(analysisRecordFile(checkpointRecord()).entry)).toEqual(['id', 'kind', 'version', 'sourceId', 'path']);
  });

  it('refuses to write a record a reader would refuse', () => {
    expect(() => analysisRecordFile({ ...checkpointRecord(), id: 'Bad ID' })).toThrow(/\.id is not in the expected form/);
    expect(() => analysisRecordFile({ ...zoneRecord(), payload: { ...zoneRecord().payload, selected: 11 } })).toThrow(/selected/);
    expect(() => analysisRecordFile({ ...zoneRecord(), parametersSha256: 'x' })).toThrow(/parametersSha256/);
  });

  it.each([['', 'Users', 'me', 'scan.laz'].join('/'), 'file:///scan.laz', 'C:\\data\\scan.laz', '\\\\server\\share\\scan.laz', 'https://h.test/a.laz?sig=1', 'https://u:p@h.example/a.laz'])('refuses to write %s in any text', (text) => {
    expect(() => analysisRecordFile({ ...checkpointRecord(), warnings: [`From ${text}`] })).toThrow('holds a local path or a private web address');
  });

  it('writes ordinary coordinate system names and fractions', () => {
    const r = checkpointRecord();
    expect(() => analysisRecordFile({ ...r, payload: { ...r.payload, crs: 'NAD83(2011) / UTM zone 19N + NAVD88 height' } })).not.toThrow();
  });
});

describe('a record that does not match its entry', () => {
  it.each(['id', 'version', 'sourceId', 'viewId', 'findingId'] as const)('is refused when its %s differs', (field) => {
    const { entry, file } = analysisRecordFile(terrainFindingRecord());
    const r = readAnalysisRecord({ ...entry, [field]: field === 'version' ? 2 : 'other' }, file.bytes);
    expect(r).toMatchObject({ ok: false, code: field === 'version' ? 'schema.unsupported' : 'artifact.mismatch' });
  });

  it('is refused when the entry names a view the record does not', () => {
    const { entry, file } = analysisRecordFile(checkpointRecord());
    expect(readAnalysisRecord({ ...entry, viewId: 'v1' }, file.bytes)).toMatchObject({ ok: false, code: 'artifact.mismatch' });
  });

  it('is refused when its kind differs, or is one this version does not read', () => {
    const { entry, file } = analysisRecordFile(checkpointRecord());
    expect(readAnalysisRecord({ ...entry, kind: 'zone-summary' }, file.bytes).ok).toBe(false);
    expect(readAnalysisRecord({ ...entry, kind: 'slope-table' }, file.bytes)).toEqual({ ok: false, code: 'schema.unsupported', message: 'This version of OLV does not read “slope-table” records of version 1.' });
  });
});

describe('a record that contradicts itself', () => {
  const read = (r: AnalysisRecord, edit: (v: Loose) => void) => {
    const { entry } = analysisRecordFile(r);
    const v = loose(r);
    edit(v);
    const out = readAnalysisRecord(entry, enc(v));
    return out.ok ? 'read' : out.message;
  };

  it.each([
    ['an unknown payload field', (v: Loose) => { v.payload.note = 'x'; }, /unknown field "note"/],
    ['an unknown record field', (v: Loose) => { v.script = 'x'; }, /unknown field "script"/],
    ['a missing basis', (v: Loose) => { delete (v as Partial<Loose>).basis; }, /basis is missing/],
    ['a basis that disagrees with itself', (v: Loose) => { v.basis.scope = 'area'; }, /basis scope/],
    ['a negative count', (v: Loose) => { v.basis.analysed = -1; }, /under 0/],
  ])('refuses %s in every kind', (_what, edit, message) => {
    for (const make of [checkpointRecord, terrainFindingRecord]) expect(read(make(), edit)).toMatch(message);
  });

  it.each([
    ['levels that miss a cell', (p: Record<string, unknown>) => { p.levelCounts = [4, 6, 1]; }, /level counts/],
    ['a focus cell outside its bounds', (p: Record<string, unknown>) => { p.focusCell = [9, 9]; }, /focus cell/],
    ['bounds in the wrong order', (p: Record<string, unknown>) => { p.bounds = [14, 8, 10, 11]; }, /bounds/],
    ['more cells than the bounds hold', (p: Record<string, unknown>) => { p.bounds = [12, 9, 13, 10]; }, /bounds/],
    ['too few cells to connect its bounds', (p: Record<string, unknown>) => { p.bounds = [0, 0, 40, 40]; }, /bounds/],
    ['a reserved reason', (p: Record<string, unknown>) => { p.reasonCode = 6; }, /reasonCode/],
    ['a residual with no unit', (p: Record<string, unknown>) => { p.zUnit = null; }, /unit/],
    ['a negative residual', (p: Record<string, unknown>) => { p.maxResidual = -0.1; }, /under 0/],
    ['no cells', (p: Record<string, unknown>) => { p.levelCounts = [0, 0, 0]; p.measured = 0; p.interpolated = 0; }, /no cells/],
    ['a group key outside the first row of the bounds', (p: Record<string, unknown>) => { p.bounds = [10, 0, 14, 3]; p.focusCell = [12, 1]; p.componentKey = 999999; }, /componentKey/],
    ['a group key below the bounds', (p: Record<string, unknown>) => { p.componentKey = 0; }, /componentKey/],
    ['a group key that no grid width gives', (p: Record<string, unknown>) => { p.componentKey = 1207; }, /componentKey/],
    ['a group key of a grid narrower than the bounds', (p: Record<string, unknown>) => { p.componentKey = 8 * 14 + 10; }, /componentKey/],
    ['a focus cell before the lowest cell of its row', (p: Record<string, unknown>) => { p.focusCell = [11, 8]; }, /componentKey/],
    ['bounds past the largest grid', (p: Record<string, unknown>) => { p.bounds = [2 ** 52, 2 ** 52, 2 ** 52, 2 ** 52 + 11]; p.focusCell = [2 ** 52, 2 ** 52]; }, /bounds/],
    ['model sensitivity as its reason with none in the level', (p: Record<string, unknown>) => { p.reasonCode = 4; }, /sensitivity/],
    ['a residual as its reason and none recorded', (p: Record<string, unknown>) => { p.reasonCode = 5; p.maxResidual = null; }, /residual/],
  ])('refuses a terrain finding with %s', (_what, edit, message) => {
    expect(read(terrainFindingRecord(), (v) => edit(v.payload))).toMatch(message);
  });

  it.each([
    ['on the first row', { bounds: [10, 0, 14, 3], focusCell: [12, 1], componentKey: 13 }],
    ['at the lowest cell itself', { focusCell: [12, 8] }],
    ['of a grid as wide as the bounds', { componentKey: 8 * 15 + 10 }],
    ['for model sensitivity', { reasonCode: 4, sensitivityIncluded: true }],
    ['for a residual', { reasonCode: 5 }],
  ])('reads a terrain finding %s', (_what, over) => {
    expect(read(terrainFindingRecord(), (v) => { Object.assign(v.payload, over); })).toBe('read');
  });

  it('reads a terrain finding with no residual and no height unit', () => {
    expect(read(terrainFindingRecord(), (v) => { v.payload.maxResidual = null; v.payload.zUnit = null; })).toBe('read');
  });

  it.each([
    ['cells that do not add up', (p: Record<string, unknown>) => { p.missing = 3; }, /selected/],
    ['another valid fraction', (p: Record<string, unknown>) => { p.validFraction = 0.9; }, /valid fraction/],
    ['a count of heights that misses a cell', (p: Record<string, unknown>) => { p.allValid = { count: 7, min: 1, max: 9, mean: 4 }; }, /cells with a height/],
    ['a mean outside its range', (p: Record<string, unknown>) => { p.measuredOnly = { count: 5, min: 2, max: 9, mean: 10 }; }, /mean/],
    ['a measured range outside the whole', (p: Record<string, unknown>) => { p.measuredOnly = { count: 5, min: 0, max: 9, mean: 5 }; }, /range/],
    ['figures with no cells', (p: Record<string, unknown>) => { p.measured = 0; p.interpolated = 8; p.measuredOnly = { count: 0, min: 1, max: 1, mean: 1 }; }, /figures/],
    ['another completeness than its basis', (p: Record<string, unknown>) => { p.complete = false; }, /basis/],
    ['another reach than its basis', (p: Record<string, unknown>) => { p.pastSource = true; }, /basis/],
    ['another method version than its record', (p: Record<string, unknown>) => { p.methodVersion = 2; }, /method versions/],
    ['another coverage than its basis', (p: Record<string, unknown>) => { p.coverage = 'partial'; }, /basis/],
    ['another rule', (p: Record<string, unknown>) => { p.rule = 'touched'; }, /rule/],
    ['two figures over the same cells', (p: Record<string, unknown>) => { Object.assign(p, { measured: 8, interpolated: 0, measuredOnly: { count: 8, min: 1, max: 9, mean: 5 } }); }, /every height is measured/],
    ['a mean no interpolated heights can give', (p: Record<string, unknown>) => { p.allValid = { count: 8, min: 1, max: 9, mean: 2 }; p.measuredOnly = { count: 5, min: 9, max: 9, mean: 9 }; }, /mean of all heights/],
    ['a mean below what its lowest and highest height allow', (p: Record<string, unknown>) => { p.measuredOnly = { count: 5, min: 2, max: 9, mean: 3 }; }, /measured-height mean/],
    ['a lowest and a highest height that need two interpolated cells of one', (p: Record<string, unknown>) => { Object.assign(p, { interpolated: 1, missing: 4, validFraction: 0.6, allValid: { count: 6, min: 1, max: 9, mean: 5 }, measuredOnly: { count: 5, min: 4, max: 6, mean: 5 } }); }, /range of all heights/],
    ['one height with a range', (p: Record<string, unknown>) => { Object.assign(p, { measured: 1, interpolated: 7, measuredOnly: { count: 1, min: 2, max: 9, mean: 5 } }); }, /measured-height mean/],
  ])('refuses a zone summary with %s', (_what, edit, message) => {
    expect(read(zoneRecord(), (v) => edit(v.payload))).toMatch(message);
  });

  it('reads four selected cells of which one is interpolated and one has no height', () => {
    expect(read(zoneRecord(), (v) => {
      Object.assign(v.payload, { selected: 4, measured: 2, interpolated: 1, missing: 1, validFraction: 0.75, allValid: { count: 3, min: 10, max: 40, mean: 70 / 3 }, measuredOnly: { count: 2, min: 10, max: 40, mean: 25 } });
    })).toBe('read');
  });

  it('reads the figures of any split of heights into measured and interpolated', () => {
    let seed = 11;
    const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    const over = (h: number[]) => (h.length === 0
      ? { count: 0, min: null, max: null, mean: null }
      : { count: h.length, min: Math.min(...h), max: Math.max(...h), mean: h.reduce((a, b) => a + b, 0) / h.length });
    for (let k = 0; k < 2000; k++) {
      const base = [0, 1000, -400, 1e6][k % 4]!;
      const height = () => base + (k % 3 === 0 ? Math.floor(random() * 3) : random() * 50);
      const m = Array.from({ length: Math.floor(random() * 5) }, height);
      const i = Array.from({ length: Math.floor(random() * 5) }, height);
      const valid = m.length + i.length;
      const got = read(zoneRecord(), (v) => {
        Object.assign(v.payload, { selected: valid + 1, measured: m.length, interpolated: i.length, missing: 1, validFraction: valid / (valid + 1), allValid: over([...m, ...i]), measuredOnly: over(m) });
      });
      expect(got, JSON.stringify({ m, i })).toBe('read');
    }
  });

  it('reads a zone that selected nothing', () => {
    const none = { count: 0, min: null, max: null, mean: null };
    expect(read(zoneRecord(), (v) => { Object.assign(v.payload, { selected: 0, measured: 0, interpolated: 0, missing: 0, validFraction: null, allValid: none, measuredOnly: none }); })).toBe('read');
  });

  it('refuses a checkpoint summary whose counts, scan or method version disagree', () => {
    expect(read(checkpointRecord(), (v) => { (v.payload.counts as Record<string, number>).total = 30; })).toMatch(/total/);
    expect(read(checkpointRecord(), (v) => { v.payload.sourceId = 'other'; })).toMatch(/another scan/);
    expect(read(checkpointRecord(), (v) => { v.payload.methodVersion = 2; })).toMatch(/method/);
  });

  it('refuses a checkpoint summary made by another method, or a later version of it', () => {
    expect(read(checkpointRecord(), (v) => { (v.method as Record<string, unknown>).id = 'some.other.method'; })).toMatch(/another method/);
    expect(read(checkpointRecord(), (v) => { v.payload.methodVersion = 9; (v.method as Record<string, unknown>).version = 9; })).toMatch(/version 9 of the checkpoint method/);
  });

  it('refuses a basis that analysed more points than the scan declares', () => {
    for (const [, make] of all) expect(read(make(), (v) => { v.basis.analysed = 5000; })).toMatch(/more points than/);
  });

  it('refuses bytes that are not one JSON record', () => {
    const { entry } = analysisRecordFile(checkpointRecord());
    expect(readAnalysisRecord(entry, enc('{"id":"a","id":"a"}'))).toMatchObject({ ok: false, code: 'artifact.invalid' });
    expect(readAnalysisRecord(entry, new Uint8Array([0xff]))).toMatchObject({ ok: false, message: expect.stringMatching(/not UTF-8/) });
  });
});

describe('the text shown for a record', () => {
  it('gives a checkpoint summary its counts, share, figure and basis', () => {
    const lines = analysisRecordLines(checkpointRecord());
    expect(lines).toContain('Checkpoints: 21. Not read: 0. Outside the terrain: 0. Not declared independent: 0.');
    expect(lines).toContain('Declared independent on the terrain: 21. With a height: 20 (20 on measured cells, 0 on interpolated cells). No height: 1.');
    expect(lines).toContain('Within ±0.15 m: 20 of 21.');
    expect(lines.some((l) => l.startsWith('Terrain minus survey over 20 checkpoints: RMSE 0.000 m'))).toBe(true);
    expect(lines).toContain('Coordinate system: EPSG:26919. Unit: m.');
    expect(lines).toContain('Points analysed: 900 of 1,000. Full read of the source.');
    expect(lines).toContain('Method: olv.validation.checkpoint-comparison, version 1.');
    expect(lines).toContain('The analysis read 2 scans together.');
  });

  it('gives the reason in place of a withheld share or figure', () => {
    const r = checkpointRecord();
    const p = { ...r.payload, counts: { ...r.payload.counts, withinTolerance: null, reportedRows: 0 }, toleranceStatus: { state: 'refused' as const, reason: 'leakage' }, accuracyStatus: { state: 'refused' as const, reason: 'leakage' }, accuracy: null };
    const lines = analysisRecordLines({ ...r, payload: p });
    expect(lines).toContain('No share within the tolerance: an independent ID is also listed with another usage.');
    expect(lines).toContain('No accuracy figure: an independent ID is also listed with another usage.');
    expect(lines.some((l) => l.startsWith('Within'))).toBe(false);
  });

  it('describes a terrain finding and a zone', () => {
    const t = analysisRecordLines(terrainFindingRecord());
    expect(t).toContain('12 cells: 4 at level 1, 6 at level 2, 2 at level 3. 3 measured, 9 interpolated.');
    expect(t).toContain('Largest reconstruction residual: 0.420 m.');
    expect(t[0]).toBe('Reason: long interpolation.');
    const z = analysisRecordLines(zoneRecord());
    expect(z).toContain('Cells selected by their centre: 10. Measured: 5. Interpolated: 3. No height: 2.');
    expect(z).toContain('All heights (8 cells): 1.000 to 9.000 m, mean 4.500 m.');
    expect(z).toContain('Measured heights (5 cells): 2.000 to 9.000 m, mean 5.000 m.');
    expect(z).toContain('Points analysed: 500 of 1,000. Read inside a selected area, complete.');
  });

  it('states an incomplete read of an area by the parts read', () => {
    const z = zoneRecord();
    const area = { ...z.basis.area!, readNodes: 3, complete: false, pastSource: true };
    const lines = analysisRecordLines({ ...z, basis: { ...z.basis, coverage: 'sampled', area } });
    expect(lines).toContain('Points analysed: 500 of 1,000. Read inside a selected area, 3 of 4 parts read, reaching past the scan.');
  });

  it('does not call an area read in full a sample, and names the digest of the area in every kind', () => {
    const area = zoneRecord().basis.area!;
    for (const r of [checkpointRecord(), terrainFindingRecord(), zoneRecord()]) {
      const lines = analysisRecordLines({ ...r, basis: { ...r.basis, scope: 'area', coverage: 'sampled', area } });
      expect(lines.join(' ')).toContain('Read inside a selected area, complete.');
      expect(lines.join(' ')).not.toContain('A sample of the source');
      expect(lines.at(-1), r.kind).toContain('a SHA-256 of the area read, and a SHA-256 of the settings');
      expect(analysisRecordLines({ ...r, basis: { ...r.basis, scope: 'source', coverage: 'sampled', area: null } }).join(' '), r.kind).toContain('A sample of the source.');
      expect(analysisRecordLines({ ...r, basis: { ...r.basis, scope: 'source', area: null } }).at(-1), r.kind).not.toContain('area read');
    }
  });

  it('holds no ID of a checkpoint and no digest', () => {
    expect(JSON.stringify(analysisRecordLines(checkpointRecord()))).not.toMatch(/"v\d|[0-9a-f]{40}/);
    expect(SHA('1')).toHaveLength(64);
  });
});

describe('what the author sees before a record is packaged', () => {
  type Path = ReadonlyArray<string | number>;
  function leaves(v: unknown, at: Path = []): Path[] {
    if (typeof v !== 'object' || v === null) return [at];
    return Object.entries(v).flatMap(([k, x]) => leaves(x, [...at, Array.isArray(v) ? Number(k) : k]));
  }
  /** Another value of the same type and form. */
  function other(v: unknown): unknown {
    if (v === null) return 5;
    if (typeof v === 'boolean') return !v;
    if (typeof v === 'number') return v + 1234;
    return /^[0-9a-f]{64}$/.test(v as string) ? SHA('9') : `${v as string}-x`;
  }
  /** Identifiers of the package entry, which the panel shows as the scan, finding and saved view above the lines. */
  const ENTRY = new Set(['id', 'kind', 'version', 'sourceId', 'viewId', 'findingId']);

  /** Fields that can change with no change to the lines and still give a record that is read. */
  function unseen(r: AnalysisRecord): string[] {
    const { entry } = analysisRecordFile(r);
    const shown = analysisRecordLines(r).join('\n');
    return leaves(r).filter((p) => !ENTRY.has(String(p[0]))).flatMap((p) => {
      const v = loose(r);
      const parent = p.slice(0, -1).reduce<Record<string | number, unknown>>((o, k) => o[k] as Record<string | number, unknown>, v);
      const key = p.at(-1)!;
      parent[key] = other(parent[key]);
      let lines = '';
      try { lines = analysisRecordLines(v as unknown as AnalysisRecord).join('\n'); } catch { return []; }
      return lines === shown && readAnalysisRecord(entry, enc(v)).ok ? [p.join('.')] : [];
    });
  }

  it.each([
    ['a checkpoint summary', fullCheckpointRecord, {
      parametersSha256: 'SHA-256 of the settings and checkpoints', 'payload.comparisonId': 'ID of the comparison', 'payload.terrainId': 'ID of the terrain grid',
    }],
    ['a terrain finding', terrainFindingRecord, { parametersSha256: 'SHA-256 of the settings', 'payload.gridId': 'ID of the terrain grid' }],
    ['a zone summary', zoneRecord, {
      'basis.area.selectionSha256': 'SHA-256 of the area read', parametersSha256: 'SHA-256 of the settings', 'payload.geometrySha256': 'SHA-256 of the zone outline',
      'payload.gridId': 'ID of the terrain grid', 'payload.receiptSha256': 'SHA-256 of the area receipt',
    }],
  ] as Array<[string, () => AnalysisRecord, Record<string, string>]>)('shows every field of %s, or names it', (_what, make, named) => {
    const text = analysisRecordLines(make()).join('\n');
    expect(unseen(make()).sort()).toEqual(Object.keys(named).sort());
    for (const phrase of Object.values(named)) expect(text).toContain(phrase);
  });

  it('gives the largest difference, the 90th percentile, the interval on the mean and the reference uncertainty', () => {
    const lines = analysisRecordLines(fullCheckpointRecord());
    const pooled = lines.find((l) => l.startsWith('Terrain minus survey over 53 checkpoints'))!;
    expect(pooled).toMatch(/90th percentile of \|difference\| 0\.\d{3} m, 95th percentile of \|difference\| 0\.\d{3} m, largest \|difference\| 7\.770 m\./);
    expect(pooled).toMatch(/Mean between -?\d\.\d{3} and -?\d\.\d{3} m \(1\.96 standard errors of 0\.\d{3} m each way, taking the checkpoints as independent\)\./);
    expect(pooled).toContain('Reference uncertainty stated for all 53, RMS 0.023 m.');
    expect(lines.some((l) => l.startsWith('Wood (3): fewer than 20 checkpoints, no figure.'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Meadow, measured cells (24): RMSE'))).toBe(true);
  });

  it('says what the reference uncertainty of the checkpoints allows', () => {
    const r = fullCheckpointRecord();
    const a = r.payload.accuracy!;
    const line = (over: Partial<typeof a.pooled>) => analysisRecordLines({ ...r, payload: { ...r.payload, accuracy: { ...a, pooled: { ...a.pooled, ...over } } } }).find((l) => l.startsWith('Terrain minus survey'))!;
    expect(line({ referenceUncertaintyState: 'none-stated', referenceUncertaintyCount: 0, referenceRmse: null })).toContain('No reference uncertainty stated.');
    expect(line({ referenceUncertaintyState: 'partial', referenceUncertaintyCount: 9, referenceRmse: null })).toContain('Reference uncertainty stated for 9 of 53, so no RMS of it is given.');
    expect(line({ referenceUncertaintyState: 'not-established', referenceUncertaintyCount: 9, referenceRmse: null })).toContain('Reference uncertainty stated with a meaning that gives no standard deviation; 9 of 53 state a usable one.');
    expect(line({ combinedRmse: 1.5, uncertaintyCombinationId: 'quadrature' })).toContain('RMSE combined with it: 1.500 m (quadrature).');
  });
});
