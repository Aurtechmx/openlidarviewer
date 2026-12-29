/**
 * conversion-losses.json: its shape, and that the rows on screen, the text
 * record inside the written file and the entries of the list say the same of
 * every event.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { lossReportFile, lossReportJson, LOSS_COUNT_NOTE, type LossReport } from '../src/convert/lossReport';
import { crsFromEpsg } from '../src/io/crs';
import { PointCloud } from '../src/model/PointCloud';
import type { ConvertOptions } from '../src/convert/types';
import { buildSpectralLas, spectralGrid } from './helpers/spectralLas';
import { buildLas } from './helpers/rawLas';
import { FakeEl, installFakeDom } from './helpers/exportPanelHarness';
import { countText, LOSS_KIND_WORD } from '../src/convert/lossText';
import { detailKey } from '../src/convert/lossPolicy';
import { lossFileList } from '../src/ui/lossPreflight';

const buf = (b: Uint8Array): ArrayBuffer => b.slice().buffer as ArrayBuffer;
const ALL = {
  allowLegacyClassWrap: true, allowLegacyReturnClamp: true, allowLegacyAcquisitionLoss: true,
  allowLegacyClassReinterpretation: true, allowLegacyOverlapDrop: true, allowSpectralLoss: true,
} as const;

function saved(cloud: PointCloud, options: ConvertOptions, outcome: 'as made' | 'dropped' = 'as made'): { out: ReturnType<typeof convertCloud>; json: LossReport } {
  const out = convertCloud(cloud, { lossPolicy: {}, ...options });
  const file = outcome === 'as made' ? out.file : null;
  const entry = lossReportFile({ report: out.report, options: { lossPolicy: {}, ...options }, compression: 'none', sha256: 'ab', scope: 'Every point of the source file', sourcePoints: cloud.pointCount, file });
  const made = lossReportJson([entry], new Date('2026-12-20T10:00:00Z'));
  expect([made.filename, made.mime]).toEqual(['conversion-losses.json', 'application/json']);
  return { out, json: JSON.parse(new TextDecoder().decode(made.bytes)) as LossReport };
}

describe('the saved loss list', () => {
  it('states the source, the target, the outcome and every entry of a written file', async () => {
    const cloud = await decodeFull(buf(buildSpectralLas(8, spectralGrid())), 'plot/survey.las');
    const { out, json } = saved(cloud, { format: 'las', allowSpectralLoss: true });
    expect(json).toMatchObject({ format: 'olv-conversion-losses', version: 1, createdAt: '2026-12-20T10:00:00.000Z', countNote: LOSS_COUNT_NOTE });
    expect(json.files[0]).toMatchObject({
      source: { name: 'survey.las', sha256: 'ab', points: cloud.pointCount, scope: 'Every point of the source file' },
      target: { format: 'LAS 1.2', compression: 'none', crsMode: 'keep', asciiDecimals: null, classification: 'as held' },
      outcome: 'written', output: { name: out.file!.filename, bytes: out.file!.bytes.byteLength, points: cloud.pointCount },
      stopOnLoss: false, entriesComplete: true, withheldFor: [], message: null, record: { trimmed: false, eventsOmitted: 0 },
    });
    expect(json.files[0].entries.find((e) => e.fieldCode === 'spectral.nir.dropped')).toMatchObject({ approval: 'allowed', count: cloud.pointCount, label: 'Near-infrared not written' });
  });

  it('agrees with the events and with the text record of the written file', async () => {
    const cloud = await decodeFull(buf(buildLas({
      version: '1.4', pdrf: 6, points: [{ cls: 66, flags: 8, angle: 120, channel: 3 }, { cls: 10, angle: 10.4 }, { cls: 2 }],
    })), 's.las');
    const { out, json } = saved(cloud, { format: 'las', ...ALL });
    const text = new TextDecoder().decode(out.file!.bytes);
    const events = out.report.events!;
    expect(events.length).toBeGreaterThan(3);
    for (const e of events) {
      const entries = json.files[0].entries.filter((d) => d.eventId === e.id);
      expect(entries.length, e.id).toBeGreaterThan(0);
      expect(text, e.id).toContain(`${e.id}:`);
    }
    const ids = new Set(events.map((e) => e.id));
    for (const d of json.files[0].entries) if (d.eventId) expect(ids.has(d.eventId as never), d.eventId).toBe(true);
    // Order follows the events.
    const order = json.files[0].entries.filter((d) => d.eventId).map((d) => events.findIndex((e) => e.id === d.eventId));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('marks what no box allowed and why the file was withheld', async () => {
    const cloud = await decodeFull(buf(buildSpectralLas(8, spectralGrid())), 's.las');
    const { json } = saved(cloud, { format: 'las', lossPolicy: { strict: true } });
    const f = json.files[0];
    expect(f).toMatchObject({ outcome: 'withheld', output: null, stopOnLoss: true });
    expect(f.approvals.allowSpectralLoss).toBe(false);
    expect(f.entries.find((e) => e.fieldCode === 'spectral.nir.dropped')!.approval).toBe('not-allowed');
    expect(f.withheldFor).toContainEqual({ code: 'loss.strict', fieldCode: 'spectral.nir.dropped', after: cloud.pointCount });
    expect(f.message).toContain('was not written');
  });

  describe('the source code', () => {
    /** Two points in UTM zone 12 north, in a file that states that code. */
    const zone12 = (epsg: number | null = 32612): PointCloud => new PointCloud({
      positions: Float32Array.of(0, 0, 0, 1, 1, 1), origin: [500_000, 4_000_000, 100], sourceFormat: 'las', name: 'z.las',
      metadata: epsg === null ? {} : { crs: crsFromEpsg(epsg, { isGeographic: false }) },
    });
    const target = (cloud: PointCloud, options: ConvertOptions) => {
      const { out, json } = saved(cloud, options);
      return { written: out.file !== null, ...json.files[0].target };
    };

    it.each([
      ['the code of the file, when a code typed for files without one stands beside it', 32612, { crsMode: 'reproject', sourceEpsg: 32611, targetEpsg: 32613 }, 32612, 32613],
      ['the code of the file, when none is typed', 32612, { crsMode: 'reproject', targetEpsg: 32613 }, 32612, 32613],
      ['the typed code of a file that has none', null, { crsMode: 'reproject', sourceEpsg: 32612, targetEpsg: 32613 }, 32612, 32613],
      ['the typed code that replaces the one of the scan', 32611, { crsMode: 'reproject', sourceEpsg: 32612, sourceEpsgReplaces: true, targetEpsg: 32613 }, 32612, 32613],
      ['the code of the file under Assign', 32612, { crsMode: 'assign', sourceEpsg: 32611, targetEpsg: 32613 }, 32612, 32613],
      ['the code of the file under Keep, and no target', 32612, { crsMode: 'keep', sourceEpsg: 32611, targetEpsg: 32613 }, 32612, null],
      ['no code for a kept file that has none', null, { crsMode: 'keep', sourceEpsg: 32611 }, null, null],
    ] as const)('is %s', (_what, own, request, source, to) => {
      expect(target(zone12(own), { format: 'las', ...request })).toMatchObject({ written: true, sourceEpsg: source, targetEpsg: to });
    });

    it('is stated for a refused file too, and is empty for one that was not read', () => {
      expect(target(zone12(), { format: 'las', crsMode: 'reproject', sourceEpsg: 32611, targetEpsg: 4978 })).toMatchObject({ written: false, sourceEpsg: 32612, targetEpsg: 4978 });
      const unread = lossReportFile({
        report: { source: 'bad.las', ok: false, pointCount: 0, crsNote: '', log: [{ level: 'error', message: 'Not a LAS file.' }] },
        options: { format: 'las', crsMode: 'reproject', targetEpsg: 32613 }, compression: 'none', sha256: null, scope: 'x', sourcePoints: null, file: null,
      });
      expect(unread.target).toMatchObject({ sourceEpsg: null, targetEpsg: 32613 });
    });
  });

  it('says the list is not complete when the conversion ended before it had one', () => {
    const f = lossReportFile({
      report: { source: 'C:\\scans\\bad.las', ok: false, pointCount: 0, crsNote: '', log: [{ level: 'error', message: 'Not a LAS file.' }] },
      options: { format: 'las14', crsMode: 'keep' }, compression: 'laz', sha256: null, scope: 'x', sourcePoints: null, file: null,
    });
    expect(f).toMatchObject({ source: { name: 'bad.las', points: null }, outcome: 'not-written', entries: [], entriesComplete: false, message: 'Not a LAS file.', target: { compression: 'laz' } });
  });

  it('holds every entry when multibyte text overfills the record inside the file', () => {
    // 1,500 field names of three bytes a letter pass the record's 65,534 bytes.
    const names = Array.from({ length: 1500 }, (_, i) => `欄位${'名'.repeat(14)}${i}`);
    const cloud = new PointCloud({
      positions: Float32Array.of(0, 0, 0, 1, 1, 1), origin: [0, 0, 0], sourceFormat: 'las', name: `${'測'.repeat(20)}.las`,
      metadata: { spectral: { fieldsNotKept: names } },
    });
    const { out, json } = saved(cloud, { format: 'las', allowSpectralLoss: true });
    expect(out.report.recordTrimmed, 'the record was not overfilled').toBeDefined();
    const f = json.files[0];
    expect(f.record).toEqual({ trimmed: true, eventsOmitted: out.report.recordTrimmed!.eventsOmitted });
    expect(f.source.name).toBe(`${'測'.repeat(20)}.las`);
    expect(f.entries.flatMap((e) => e.fieldNames ?? [])).toEqual(expect.arrayContaining(names));
  });
});

describe('the rows on screen', () => {
  /** A cloud whose LAS 1.2 write changes many fields, some of them twice. */
  const mixed = (): PointCloud => new PointCloud({
    positions: Float32Array.of(0, 0, 0, 1.0004, 1, 1, 2, 2, 2), origin: [0, 0, 0], sourceFormat: 'las', name: 's.las',
    classification: Uint8Array.of(66, 19, 2), classificationFlags: Uint8Array.of(8, 0, 0), returnNumber: Uint8Array.of(7, 0, 1), returnCount: Uint8Array.of(7, 1, 1),
    scanAngle: Float32Array.of(120, 10.4, 0), scannerChannel: Uint8Array.of(3, 0, 0), intensity: Uint16Array.of(4, 5, 6), colors: new Uint8Array(9).fill(9),
    normals: new Float32Array(9), metadata: { pointFormat: 8, spectral: { nir: true, rgb: 'full' } },
  });

  it('match the entries of the saved list and the events, in every format', () => {
    installFakeDom();
    for (const format of ['las14', 'las', 'xyz', 'asc'] as const) {
      const cloud = mixed();
      const { out, json } = saved(cloud, { format, ...ALL });
      const entries = json.files[0].entries;
      const list = lossFileList({ name: 's.las', details: out.report.losses!, basis: 'full', points: cloud.pointCount }, true) as unknown as FakeEl;
      const rows = list.findByClass('olv-loss-row').map((r) => r.textContent);
      const open = list.findByClass('olv-loss-open').map((r) => r.textContent).join(' ');
      expect(entries.length, format).toBeGreaterThan(2);

      // Two events can report one field: the list keeps both, the screen has one row for them.
      const settled = entries.filter((e) => e.certainty === 'known');
      const fields = new Set(settled.map(detailKey));
      expect(rows, format).toHaveLength(fields.size);
      for (const key of fields) {
        const same = settled.filter((e) => detailKey(e) === key);
        const e = same[0];
        const name = e.fieldNames?.length ? `${e.label}: ${e.fieldNames.join(', ')}` : e.label;
        const row = rows.filter((t) => t.includes(`${name} · ${countText(e)}`));
        expect(row, `${format} ${e.fieldCode}`).toHaveLength(1);
        expect(same.map(countText), e.fieldCode).toEqual(same.map(() => countText(e)));
        expect(row[0].startsWith(LOSS_KIND_WORD[e.kind]), e.fieldCode).toBe(true);
        expect(row[0].includes('Refused unless its box is ticked'), e.fieldCode).toBe(same.some((x) => x.requiresApproval));
      }
      for (const e of entries.filter((x) => x.certainty === 'pending')) expect(open, e.fieldCode).toContain(e.label);

      for (const e of out.report.events!) {
        const of = entries.filter((d) => d.eventId === e.id);
        expect(of.length, `${format} ${e.id}`).toBeGreaterThan(0);
        for (const d of of) expect([...rows, open].some((t) => t.includes(d.label)), `${format} ${e.id}`).toBe(true);
      }
    }
  });
});
