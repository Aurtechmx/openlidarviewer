/**
 * compareAcquisitionOrder.test.ts: Compare elevation states when each scan
 * was recorded, from the point GPS time, and warns when the scan chosen as
 * Before was recorded after the After scan. Nothing is swapped and no figure
 * changes. Week time, missing time and unusable values leave the order
 * unchecked, with the reason. The check travels into the difference metadata
 * and the review package comparison section; a package without it still opens.
 */
import { describe, expect, it, vi } from 'vitest';
import { compareLoadedLayers } from '../src/app/compareExport';
import { CrsService, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';
import type { CrsInfo } from '../src/io/crs';
import type { Inspector } from '../src/ui/Inspector';
import { ATTR_TIME_INVALID, type PointCloud } from '../src/model/PointCloud';
import { markStreamedCloud } from '../src/io/streamedClouds';
import {
  SAMPLE_CAP,
  SURVEY_ORDER_REVERSED_TEXT,
  acquisitionOrder,
  acquisitionOrderLines,
  acquisitionOrderMetadata,
  adjustedStandardToUtcDay,
  gpsSecondsToUtcDay,
  readScanTime,
  type TimedLayer,
} from '../src/terrain/change/acquisitionOrder';
import { compareDtms } from '../src/terrain/change/compareDtms';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';
import { buildComparisonSection, parseComparisonSummary } from '../src/review/packageComparison';

const GPS_EPOCH_MS = Date.UTC(1980, 0, 6);
/** Adjusted Standard GPS Time of a UTC instant after 2017-01-01 (18 leap seconds). */
const adj = (iso: string): number => (Date.parse(iso) - GPS_EPOCH_MS) / 1000 + 18 - 1e9;

/** A layer whose points were recorded evenly from `from` to `to` (UTC, after 2017). */
function timed(from: string, to: string, n = 1000, extra: Partial<TimedLayer> = {}): TimedLayer {
  const a = adj(from), b = adj(to);
  const gpsTime = Float64Array.from({ length: n }, (_, i) => a + ((b - a) * i) / Math.max(1, n - 1));
  return { gpsTime, metadata: { gpsTimeType: 'adjusted-standard' }, ...extra };
}

describe('GPS time to UTC calendar day', () => {
  it('applies the leap-second offset in force, and puts 23:59:60 on the day it ends', () => {
    const t2017 = (Date.UTC(2017, 0, 1) - GPS_EPOCH_MS) / 1000;
    expect(gpsSecondsToUtcDay(t2017 + 18)).toBe('2017-01-01');
    expect(gpsSecondsToUtcDay(t2017 + 17.5)).toBe('2016-12-31'); // the leap second itself
    expect(gpsSecondsToUtcDay(t2017 + 16.9)).toBe('2016-12-31');
    // Read without leap seconds this would be 2017-01-01.
    expect(adjustedStandardToUtcDay(t2017 + 10 - 1e9)).toBe('2016-12-31');
    const t1981 = (Date.UTC(1981, 6, 1) - GPS_EPOCH_MS) / 1000;
    expect(gpsSecondsToUtcDay(t1981 + 1)).toBe('1981-07-01');
    expect(gpsSecondsToUtcDay(t1981 + 0.5)).toBe('1981-06-30');
    expect(gpsSecondsToUtcDay(0)).toBe('1980-01-06');
    expect(adjustedStandardToUtcDay(adj('2023-02-14T12:00:00Z'))).toBe('2023-02-14');
  });
});

describe('acquisitionOrder', () => {
  it('states both dates and adds no warning for a pair in date order', () => {
    const o = acquisitionOrder(timed('2023-02-14T09:00:00Z', '2023-02-14T15:00:00Z'), timed('2024-03-01T09:00:00Z', '2024-03-02T15:00:00Z'));
    expect(o.status).toBe('in-order');
    expect(acquisitionOrderLines(o)).toEqual([
      'Before scan recorded 2023-02-14 UTC (from the GPS time of its points).',
      'After scan recorded 2024-03-01 to 2024-03-02 UTC (from the GPS time of its points).',
    ]);
  });

  it('warns when the before scan was recorded after the after scan', () => {
    const o = acquisitionOrder(timed('2024-03-01T09:00:00Z', '2024-03-01T15:00:00Z'), timed('2023-02-14T09:00:00Z', '2023-02-14T15:00:00Z'));
    expect(o.status).toBe('reversed');
    const lines = acquisitionOrderLines(o);
    expect(lines).toEqual([
      'Before scan recorded 2024-03-01 UTC (from the GPS time of its points).',
      'After scan recorded 2023-02-14 UTC (from the GPS time of its points).',
      SURVEY_ORDER_REVERSED_TEXT,
    ]);
    expect(SURVEY_ORDER_REVERSED_TEXT).toMatch(/gains and losses are reversed relative to the survey dates/);
    expect(acquisitionOrderMetadata(o).at(-1)).toMatch(/^Survey order: reversed, /);
  });

  it('reads overlapping ranges by their medians, and equal medians as no warning', () => {
    const overlap = acquisitionOrder(timed('2023-05-01T00:00:00Z', '2023-05-10T00:00:00Z'), timed('2023-05-05T00:00:00Z', '2023-05-15T00:00:00Z'));
    expect(overlap.status).toBe('in-order');
    expect(acquisitionOrderLines(overlap).some((l) => l.startsWith('Survey order'))).toBe(false);
    const same = acquisitionOrder(timed('2023-05-01T00:00:00Z', '2023-05-03T00:00:00Z', 1001), timed('2023-04-30T00:00:00Z', '2023-05-04T00:00:00Z', 1001));
    expect(same.status).toBe('same-time');
    expect(acquisitionOrderLines(same).some((l) => l.startsWith('Survey order'))).toBe(false);
  });

  it('does not check the order for GPS week time, no GPS time, or an undeclared encoding', () => {
    const dated = timed('2023-02-14T09:00:00Z', '2023-02-14T15:00:00Z');
    const week: TimedLayer = { gpsTime: Float64Array.from({ length: 100 }, (_, i) => 300000 + i), metadata: { gpsTimeType: 'week' } };
    const o = acquisitionOrder(dated, week);
    expect(o.status).toBe('not-checked');
    expect(acquisitionOrderLines(o)).toEqual([
      'Before scan recorded 2023-02-14 UTC (from the GPS time of its points).',
      'Survey order not checked: the after scan stores GPS week time, which carries no date.',
    ]);
    expect(acquisitionOrderLines(acquisitionOrder({}, dated)).at(-1)).toBe('Survey order not checked: the before scan has no GPS time.');
    expect(acquisitionOrderLines(acquisitionOrder({ gpsTime: dated.gpsTime }, {})).at(-1)).toBe(
      'Survey order not checked: the before scan does not declare how its GPS time is stored; the after scan has no GPS time.',
    );
  });

  it('never reads the file creation date as a recording date', () => {
    const o = acquisitionOrder({ metadata: { captureDate: '2023-02-14' } } as TimedLayer, { metadata: { captureDate: '2020-01-01' } } as TimedLayer);
    expect(o.status).toBe('not-checked');
    expect(acquisitionOrderLines(o).join(' ')).not.toMatch(/2023|2020/);
  });

  it('skips non-finite, zero and flagged times, and reports a scan with none left', () => {
    const t = timed('2023-02-14T09:00:00Z', '2023-02-14T15:00:00Z', 1000).gpsTime!;
    t[0] = NaN; t[1] = Infinity; t[2] = -Infinity; t[3] = 0; t[4] = adj('1999-01-01T00:00:00Z');
    const flags = new Uint8Array(1000); flags[4] = ATTR_TIME_INVALID;
    const r = readScanTime({ gpsTime: t, attributeInvalid: flags, metadata: { gpsTimeType: 'adjusted-standard' } });
    expect(r.ok && [r.span.firstDay, r.span.lastDay]).toEqual(['2023-02-14', '2023-02-14']);
    const empty = readScanTime({ gpsTime: new Float64Array([NaN, 0, NaN]), metadata: { gpsTimeType: 'adjusted-standard' } });
    expect(empty).toEqual({ ok: false, gap: 'empty' });
    expect(acquisitionOrderLines(acquisitionOrder({ gpsTime: new Float64Array([NaN]), metadata: { gpsTimeType: 'adjusted-standard' } }, timed('2023-01-01T00:00:00Z', '2023-01-01T01:00:00Z'))).at(-1))
      .toBe('Survey order not checked: the before scan has no valid GPS time.');
  });

  it('keeps a few stray timestamps out of the stated range', () => {
    const t = timed('2023-02-14T09:00:00Z', '2023-02-14T15:00:00Z', 10000).gpsTime!;
    t[0] = adj('2011-09-20T00:00:00Z'); t[9999] = adj('2031-01-01T00:00:00Z');
    const r = readScanTime({ gpsTime: t, metadata: { gpsTimeType: 'adjusted-standard' } });
    expect(r.ok && [r.span.firstDay, r.span.lastDay]).toEqual(['2023-02-14', '2023-02-14']);
  });

  it('does not date week seconds stored under the standard flag', () => {
    const t = Float64Array.from({ length: 500 }, (_, i) => 1000 + i * 100);
    expect(readScanTime({ gpsTime: t, metadata: { gpsTimeType: 'adjusted-standard' } })).toEqual({ ok: false, gap: 'week-like' });
  });

  it.each([
    ['milliseconds', (t: number) => t * 1e3], ['microseconds', (t: number) => t * 1e6], ['nanoseconds', (t: number) => t * 1e9], ['a time before 1980', (t: number) => t - 2e9],
    ['GPS seconds without the 1e9 offset', (t: number) => t + 1e9], ['Unix seconds', (t: number) => t + 1e9 + Date.UTC(1980, 0, 6) / 1000 - 18],
  ])('does not date times held in %s under the standard flag', (_unit, held) => {
      const seconds = timed('2023-02-14T09:00:00Z', '2023-02-14T15:00:00Z');
      const scan = { ...seconds, gpsTime: seconds.gpsTime!.map(held) };
      expect(readScanTime(scan)).toEqual({ ok: false, gap: 'out-of-range' });
      const o = acquisitionOrder(scan, seconds);
      expect(o.status).toBe('not-checked');
      expect(acquisitionOrderLines(o)).toEqual([
        'After scan recorded 2023-02-14 UTC (from the GPS time of its points).',
        'Survey order not checked: the before scan holds GPS times that give dates before 1980 or after today.',
      ]);
    });

  it('dates a scan recorded today, and none recorded later than the day after', () => {
    const now = Date.UTC(2026, 11, 27, 12);
    const at = (from: string, to: string) => readScanTime(timed(from, to), now);
    expect(at('2026-12-27T08:00:00Z', '2026-12-27T11:00:00Z')).toMatchObject({ ok: true, span: { firstDay: '2026-12-27', lastDay: '2026-12-27' } });
    // The clock of the computer can be behind by some hours.
    expect(at('2026-12-27T13:00:00Z', '2026-12-28T11:00:00Z').ok).toBe(true);
    expect(at('2026-12-29T08:00:00Z', '2026-12-29T11:00:00Z')).toEqual({ ok: false, gap: 'out-of-range' });
  });

  it('says the range covers the loaded points of a streamed or truncated scan', () => {
    const streamed = timed('2023-02-14T09:00:00Z', '2023-02-14T15:00:00Z');
    markStreamedCloud(streamed);
    const truncated = timed('2024-02-14T09:00:00Z', '2024-02-14T15:00:00Z', 1000, { metadata: { gpsTimeType: 'adjusted-standard', truncation: { read: 1000, declared: 2000 } } });
    expect(acquisitionOrderLines(acquisitionOrder(streamed, truncated))).toEqual([
      'Before scan recorded 2023-02-14 UTC (from the GPS time of the loaded points).',
      'After scan recorded 2024-02-14 UTC (from the GPS time of the loaded points).',
    ]);
  });

  it('reads millions of points through a bounded sample', () => {
    const n = 3_000_000;
    const a = adj('2023-02-14T00:00:10Z');
    const gpsTime = Float64Array.from({ length: n }, (_, i) => a + i * 0.02); // 16.7 hours
    const t0 = performance.now();
    const r = readScanTime({ gpsTime, metadata: { gpsTimeType: 'adjusted-standard' } });
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect([r.span.firstDay, r.span.lastDay]).toEqual(['2023-02-14', '2023-02-14']);
    expect(Math.abs(r.span.medianS - (a + (n - 1) * 0.01))).toBeLessThan((n / SAMPLE_CAP) * 0.02 + 1e-6);
  });
});

const crs: CrsInfo = { source: 'wkt', name: 'WGS 84 / UTM zone 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false, verticalDatum: 'NAVD88', verticalEpsg: 5703 } as unknown as CrsInfo;

/** A 40 m square of ground at `z`, its points recorded over `times` when given. */
function epoch(name: string, z: number, times?: readonly [string, string]) {
  const pts: number[] = [];
  for (let y = 0; y < 40; y++) for (let x = 0; x < 40; x++) pts.push(x, y, z + 0.01 * x);
  const time = times ? timed(times[0], times[1], 1600) : null;
  return {
    name, sourceFormat: 'las' as const, positions: new Float32Array(pts), sourceOrigin: [500000, 4000000, 0] as [number, number, number],
    ...(time ? { gpsTime: time.gpsTime } : {}),
    metadata: { crs, ...(time ? { gpsTimeType: 'adjusted-standard' as const } : {}) },
  };
}

interface Held { asc: () => string; sidecars: readonly { suffix: string; text: string }[]; comparison?: { resultLines: readonly string[]; acquisitionOrder?: ReturnType<typeof acquisitionOrder> } }

async function compare(times: { a?: readonly [string, string]; b?: readonly [string, string] }) {
  const port: CrsOverridePort = (() => {
    const store = new Map<string, CrsOverride>();
    return { get: (k) => store.get(k), set: (k, o) => void store.set(k, { ...o, updatedAt: 1 }), clear: (k) => void store.delete(k) };
  })();
  const clouds = new Map<string, unknown>([['a', epoch('a.las', 100, times.a)], ['b', epoch('b.las', 100.5, times.b)]]);
  const results: string[][] = [], offered: boolean[] = [];
  let held: Held | null = null;
  const inspector = {
    beginCompareRun: () => ({ ok: true, current: () => true, beforeId: 'a', afterId: 'b' }),
    setDifferenceAvailable: (on: boolean) => void offered.push(on),
    setCompareResult: (lines: readonly string[]) => void results.push([...lines]),
    compareDifference: { begin: () => {}, hold: (h: Held) => { held = h; } },
  };
  compareLoadedLayers({
    inspector: inspector as unknown as Inspector,
    viewer: { clouds: () => [...clouds.keys()], getCloud: (id: string) => clouds.get(id) as PointCloud | undefined },
    crsService: new CrsService(port),
    digestOf: async (c) => ((c as { name: string }).name === 'a.las' ? 'a'.repeat(64) : 'b'.repeat(64)),
  });
  await vi.waitFor(() => expect(offered.at(-1) === true || results.length > 2).toBe(true), { timeout: 20_000 });
  expect(held, results.at(-1)?.join(' | ')).not.toBeNull();
  const h = held as unknown as Held;
  return { lines: results.at(-1)!, held: h, meta: h.sidecars.find((s) => s.suffix === '-metadata.txt')!.text };
}

const FEB: readonly [string, string] = ['2023-02-14T09:00:00Z', '2023-02-14T15:00:00Z'];
const MAR: readonly [string, string] = ['2024-03-01T09:00:00Z', '2024-03-01T15:00:00Z'];
const orderLine = (l: string) => /^(Before|After) scan recorded|^Survey order/.test(l);

describe('Compare elevation with point GPS time', () => {
  it('states the dates of a pair in date order, with no warning', async () => {
    const { lines, held, meta } = await compare({ a: FEB, b: MAR });
    expect(lines[1]).toBe('Before scan recorded 2023-02-14 UTC (from the GPS time of its points).');
    expect(lines[2]).toBe('After scan recorded 2024-03-01 UTC (from the GPS time of its points).');
    expect(lines.join('\n')).not.toContain(SURVEY_ORDER_REVERSED_TEXT);
    expect(held.comparison?.acquisitionOrder?.status).toBe('in-order');
    expect(meta).toContain('Before scan recorded: 2023-02-14 UTC, from the GPS time of its points (0.1% to 99.9% quantiles)');
    expect(meta).toContain('Survey order: checked, the before scan was recorded first');
  });

  it('warns on a reversed pair and leaves every figure as it was', async () => {
    const reversed = await compare({ a: MAR, b: FEB });
    const plain = await compare({});
    expect(reversed.lines).toContain(SURVEY_ORDER_REVERSED_TEXT);
    expect(reversed.meta).toMatch(/Survey order: reversed, the before scan was recorded after the after scan/);
    expect(reversed.held.asc()).toBe(plain.held.asc());
    expect(reversed.lines.filter((l) => !orderLine(l))).toEqual(plain.lines.filter((l) => !orderLine(l)));
    const strip = (m: string) => m.split('\n').filter((l) => !orderLine(l)).join('\n');
    expect(strip(reversed.meta)).toBe(strip(plain.meta));
    expect(plain.lines).toContain('Survey order not checked: the before scan has no GPS time; the after scan has no GPS time.');
    expect(plain.meta).toContain('Survey order: not checked, the before scan has no GPS time; the after scan has no GPS time');
  });
});

describe('the survey order in a review package', () => {
  const COLS = 4, ROWS = 3;
  const grid = (z: number): DtmGrid => ({
    z: new Float32Array(COLS * ROWS).fill(z), confidence: new Float32Array(COLS * ROWS).fill(100), coverage: new Uint8Array(COLS * ROWS).fill(2),
    counts: new Uint32Array(COLS * ROWS).fill(1), interpDistanceCells: new Float32Array(COLS * ROWS), cols: COLS, rows: ROWS, cellSizeM: 2,
    originH1: 500000, originH2: 4100000, crs: 'EPSG:32612', verticalDatum: 'EPSG:5703',
  }) as unknown as DtmGrid;
  const base = {
    before: { sourceId: 's1', name: 'march.laz', acquired: null },
    after: { sourceId: 's2', name: 'june.laz', acquired: null },
    comparison: compareDtms(grid(10), grid(10.5), { levelOfDetectionM: 0.1 }),
    horizontalUnitToMetres: 1,
    resultLines: ['line 1'],
  };

  it('round-trips the dates and the warning, and opens a package without them', async () => {
    const order = acquisitionOrder(timed(...MAR), timed(...FEB));
    const sec = await buildComparisonSection({ ...base, acquisitionOrder: order });
    expect(sec.summary.surveyOrder).toEqual({
      status: 'reversed',
      beforeRecorded: { firstDay: '2024-03-01', lastDay: '2024-03-01' },
      afterRecorded: { firstDay: '2023-02-14', lastDay: '2023-02-14' },
      lines: acquisitionOrderLines(order),
    });
    const round = JSON.parse(new TextDecoder().decode(sec.files[0]!.bytes)) as Record<string, unknown>;
    expect(parseComparisonSummary(round)).toEqual(sec.summary);
    const old = await buildComparisonSection(base);
    expect('surveyOrder' in old.summary).toBe(false);
    expect(parseComparisonSummary(JSON.parse(JSON.stringify(old.summary)))).toEqual(old.summary);
    const unchecked = await buildComparisonSection({ ...base, acquisitionOrder: acquisitionOrder(timed(...FEB), {}) });
    expect(unchecked.summary.surveyOrder).toMatchObject({ status: 'not-checked', beforeRecorded: { firstDay: '2023-02-14' }, afterRecorded: null });
    expect(parseComparisonSummary(JSON.parse(JSON.stringify(unchecked.summary)))).toEqual(unchecked.summary);
  });

  it('refuses a malformed survey order', async () => {
    const sec = await buildComparisonSection({ ...base, acquisitionOrder: acquisitionOrder(timed(...FEB), timed(...MAR)) });
    const good = JSON.parse(JSON.stringify(sec.summary)) as Record<string, Record<string, unknown>>;
    const bad = (patch: Record<string, unknown>) => parseComparisonSummary({ ...good, surveyOrder: { ...good.surveyOrder, ...patch } });
    expect(parseComparisonSummary(good)).not.toBeNull();
    expect(bad({ status: 'backwards' })).toBeNull();
    expect(bad({ beforeRecorded: { firstDay: '2023-02-30', lastDay: '2023-02-30' } })).toBeNull();
    expect(bad({ beforeRecorded: { firstDay: '14/02/2023', lastDay: '2023-02-14' } })).toBeNull();
    expect(bad({ beforeRecorded: { firstDay: '2023-02-15', lastDay: '2023-02-14' } })).toBeNull();
    expect(bad({ beforeRecorded: { firstDay: '9999-99-99', lastDay: '9999-99-99' } })).toBeNull();
    expect(bad({ afterRecorded: null })).toBeNull();
    expect(bad({ lines: 'one line' })).toBeNull();
    expect(bad({ lines: [1] })).toBeNull();
    expect(parseComparisonSummary({ ...good, surveyOrder: null })).toBeNull();
  });
});
