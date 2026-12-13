/**
 * The live surfaces read the same verdict as the exports: a Volume whose
 * footprint is no simple plan ring, or whose stored figures cannot be a
 * cut-fill result, shows no cut, fill or net in the Measurements panel, its
 * chain totals or the lasso result toast, and states the reason. A valid
 * record is shown as before.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import type { Measurement, VolumeRecord, Vec3 } from '../src/render/measure/types';
import type { MeasureController as MC } from '../src/render/measure/MeasureController';
import { aggregate } from '../src/render/measure/measurementChains';
import { lassoStockpileResult } from '../src/render/measure/stockpilePresenter';
import { deriveVolumeRecord } from '../src/render/measure/measureDerivations';
import { CUT_FILL_VOLUME_METHOD, volumeCutFill } from '../src/render/measure/volume';
import { parseSession, SESSION_VERSION } from '../src/io/session';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const SQUARE: Vec3[] = [[0, 0, 0], [10, 0, 1], [10, 10, 2], [0, 10, 3]];
const BOW_TIE: Vec3[] = [[0, 0, 0], [10, 10, 1], [10, 0, 2], [0, 10, 3]];
const base = { referenceZ: 0, footprintArea: 100, pointsInPolygon: 480, densityNative: 4.8, confidence: 'medium' as const };

const vol = (id: string, points: Vec3[], v: Partial<VolumeRecord>): Measurement =>
  ({ id, kind: 'volume', name: id, closed: true, points, volume: { ...base, ...v } }) as unknown as Measurement;

async function panel(ms: Measurement[]): Promise<Map<string, string>> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure: MC = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: [0, 0, 1], origin: null });
  measure.setCrsKnown(true);
  measure.setUnitToMetres(1);
  measure.loadMeasurements(ms);
  return new Map(measure.getSummaries().map((s) => [s.id, s.value]));
}

const FIGURES = /fill ·|cut ·|net [\d.]+/;

describe('Measurements panel row', () => {
  it('a crossed footprint drawn live: no area, no figures, the reason', async () => {
    const rows = await panel([vol('crossed', BOW_TIE, { fill: 40, cut: 10, net: 30, gridAuthority: 'measured', gridAuthorityReason: '' })]);
    const v = rows.get('crossed')!;
    expect(v).toBe('Footprint area withheld · volume withheld (footprint crosses itself, so it has no area to integrate over)');
  });

  it('a crossed footprint with no record says why it has no area', async () => {
    const m = { id: 'bare', kind: 'volume', name: 'bare', closed: true, points: BOW_TIE } as unknown as Measurement;
    expect((await panel([m])).get('bare')).toMatch(/^Footprint area withheld: Polygon crosses itself/);
  });

  it.each([
    ['net is not fill minus cut', { fill: 40, cut: 10, net: -300 }, /saved net is not fill minus cut/],
    ['negative fill', { fill: -40, cut: 10, net: -50 }, /saved fill is below zero/],
    ['share above 1', { fill: 40, cut: 10, net: 30, coverageFraction: 1.5 }, /saved covered share is outside 0 to 1/],
  ] as const)('inconsistent figures (%s): the area, no figures, the reason', async (_l, v, reason) => {
    const row = (await panel([vol('bad', SQUARE, v)])).get('bad')!;
    expect(row).toMatch(/^100(\.0+)? m² · volume withheld \(/);
    expect(row).toMatch(reason);
    expect(row).not.toMatch(FIGURES);
  });

  it('a session-restored bad record reads the same as the exports', async () => {
    const text = JSON.stringify({
      app: 'OpenLiDARViewer', kind: 'measurement-session', version: SESSION_VERSION, upAxis: 'z', origin: [0, 0, 0],
      unitSystem: 'metric', views: [], annotations: [],
      measurements: [{ id: 'r', kind: 'volume', name: 'r', points: SQUARE, volume: { ...base, fill: 40, cut: 10, net: -300 } }],
    });
    const row = (await panel(parseSession(text).measurements)).get('r')!;
    expect(row).toMatch(/volume withheld \(saved net is not fill minus cut\)/);
    expect(row).not.toMatch(FIGURES);
  });

  it('control: a valid record shows its figures', async () => {
    const row = (await panel([vol('ok', SQUARE, { fill: 40, cut: 10, net: 30 })])).get('ok')!;
    expect(row).toMatch(/^100(\.0+)? m² · \+40(\.0+)? m³ fill · −10(\.0+)? m³ cut · net 30(\.0+)? m³ fill/);
  });
});

describe('chain totals', () => {
  const ms = [
    vol('crossed', BOW_TIE, { fill: 40, cut: 10, net: 30 }),
    vol('bad', SQUARE, { fill: 40, cut: 10, net: -300 }),
  ];
  it('members that fail the check contribute no volume and the chain says why', () => {
    const r = aggregate(ms, 'sum', 'volume-net', [0, 0, 1]);
    expect(r.contributingCount).toBe(0);
    expect(r.refusal).toMatch(/^Volume withheld: footprint crosses itself/);
  });
  it('a crossed footprint contributes no area', () => {
    expect(aggregate([ms[0]], 'sum', 'area', [0, 0, 1]).contributingCount).toBe(0);
  });
  it('control: a valid member sums as before', () => {
    const r = aggregate([vol('ok', SQUARE, { fill: 40, cut: 10, net: 30 })], 'sum', 'volume-net', [0, 0, 1]);
    expect(r.value).toBe(30);
  });
});

describe('lasso result toast', () => {
  const positions = (() => {
    const pts: number[] = [];
    for (let a = 0; a <= 10; a += 0.25) for (let b = 0; b <= 10; b += 0.25) pts.push(a, b, a > 3 && a < 7 && b > 3 && b < 7 ? 2 : 0);
    return new Float32Array(pts);
  })();
  const run = (polygon: Vec3[]) => {
    const flat: Vec3[] = polygon.map((p) => [p[0], p[1], 0]);
    const ps = deriveVolumeRecord(volumeCutFill({ polygon: [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]], referenceZ: 0, positions }), 0, CUT_FILL_VOLUME_METHOD);
    return lassoStockpileResult(ps, { polygon: flat, positions, lin: 1, options: { densityUnitKnown: true, vert: 1, up: [0, 0, 1] } }, 1);
  };

  it('a footprint that crosses itself: the toast, its details and the saved record carry no figure and state the reason', () => {
    const s = run(BOW_TIE);
    expect(s.brief).toMatch(/^Lasso volume withheld \(footprint crosses itself, so it has no area to integrate over\)/);
    expect(s.headline).toMatch(/^Volume withheld \(footprint crosses itself/);
    expect(s.headline).not.toMatch(/cross-check/);
    expect(s.record.fill).toBeUndefined();
    expect(s.record.gridAuthority).toBe('withheld');
  });

  it('control: a simple footprint keeps its figures', () => {
    const s = run(SQUARE);
    expect(s.brief).toMatch(/^Lasso volume: fill [\d.]+ m³ · cut [\d.]+ m³ · net [\d.]+ m³/);
    expect(s.record.fill).toBeGreaterThan(0);
    expect(s.record.gridAuthority).not.toBe('withheld');
  });
});
