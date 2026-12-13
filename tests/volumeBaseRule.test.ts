/**
 * volumeBaseRule.test.ts
 *
 * A volume record states the rule its base level came from. A lasso volume
 * sits on the lowest ground inside its footprint, with the spread the lasso
 * result shows; a polygon volume sits on the median of its outline's vertex
 * heights. The saved row, the copied text and the PDF row say the rule each
 * record used, in every export language.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));

import type { Measurement, Vec3, VolumeRecord } from '../src/render/measure/types';
import type { MeasureController as MC, MeasurementSummary } from '../src/render/measure/MeasureController';
import { buildResultModel, measurementRowText } from '../src/app/measureResultModel';
import { lassoStockpileResult } from '../src/render/measure/stockpilePresenter';
import { deriveVolumeRecord } from '../src/render/measure/measureDerivations';
import { volumeFromLassoWithFootprint } from '../src/render/measure/lassoVolume';
import { CUT_FILL_VOLUME_METHOD } from '../src/render/measure/volume';
import { parseSession, serializeSession } from '../src/io/session';
import { mapSheetWords } from '../src/export/localizeMapSheet';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const Z: Vec3 = [0, 0, 1];
const RING: Vec3[] = [[0, 0, 12.0], [10, 0, 12.5], [10, 10, 12.35], [0, 10, 13.0]];
const POLYGON = { referenceZ: 12.35, fill: 30, cut: 10, net: 20, footprintArea: 100, pointsInPolygon: 400, densityNative: 4, confidence: 'medium' } as VolumeRecord;
const LASSO: VolumeRecord = { ...POLYGON, gridAuthority: 'measured', gridAuthorityReason: '', resultSchema: 1, baseUncertainty: 0.24 };

function volume(record: VolumeRecord, id = 'v1'): Measurement {
  return { id, kind: 'volume', name: 'Volume 1', closed: true, points: RING.map((p) => [...p] as Vec3), volume: { ...record } } as Measurement;
}

async function controller(origin: Vec3 | null): Promise<MC> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setContext({ worldUp: Z, origin });
  measure.setCrsKnown(true);
  measure.setUnitToMetres(1);
  return measure;
}

const LASSO_CLAUSE = 'Base level 412.35 m (lowest ground, ±0.24 m)';
const POLYGON_CLAUSE = "Base level 412.35 m (median of the outline's vertex heights)";

describe('the saved row names the base rule', () => {
  it('a lasso record says lowest ground with its spread; a polygon record keeps the median', async () => {
    const measure = await controller([0, 0, 400]);
    measure.loadMeasurements([volume(LASSO), volume(POLYGON, 'v2')]);
    const [lasso, polygon] = measure.getSummaries();
    expect(lasso!.volumeBaseLevel).toBe(LASSO_CLAUSE);
    expect(polygon!.volumeBaseLevel).toBe(POLYGON_CLAUSE);
  });

  it('a withheld polygon record keeps the median; a withheld lasso record keeps lowest ground', async () => {
    const measure = await controller([0, 0, 400]);
    const withheld = { gridAuthority: 'withheld', gridAuthorityReason: 'The outline crosses itself.' } as const;
    measure.loadMeasurements([volume({ ...POLYGON, ...withheld }), volume({ ...LASSO, ...withheld }, 'v2')]);
    const [polygon, lasso] = measure.getSummaries();
    expect(polygon!.volumeBaseLevel).toBe(POLYGON_CLAUSE);
    expect(lasso!.volumeBaseLevel).toBe(LASSO_CLAUSE);
  });

  it('a local lasso level is marked local', async () => {
    const measure = await controller(null);
    measure.loadMeasurements([volume(LASSO)]);
    expect(measure.getSummaries()[0]!.volumeBaseLevel).toBe('Base level 12.35 m, local (lowest ground, ±0.24 m)');
  });

  it('a lasso record saved without a spread still says lowest ground', async () => {
    const measure = await controller([0, 0, 400]);
    const { baseUncertainty: _u, ...older } = LASSO;
    measure.loadMeasurements([volume(older)]);
    expect(measure.getSummaries()[0]!.volumeBaseLevel).toBe('Base level 412.35 m (lowest ground)');
  });

  it('the panel prints the rule under the headline', async () => {
    const { MeasurePanel } = await import('../src/ui/MeasurePanel');
    const panel = new MeasurePanel({ onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {}, getUnitSystem: () => 'metric' });
    const s = { id: 'v1', kind: 'volume', name: 'Lasso', value: '100 m²', volumeBaseLevel: LASSO_CLAUSE } as MeasurementSummary;
    panel.update([s]);
    const row = (panel.element as unknown as FakeEl).querySelectorAll('.olv-mp-base-level');
    expect(row[0]!.textContent).toBe(LASSO_CLAUSE);
    expect(row[0]!.title).not.toContain('median');
  });
});

describe('the copied text and the PDF row', () => {
  for (const [name, clause] of [['lasso', LASSO_CLAUSE], ['polygon', POLYGON_CLAUSE]] as const) {
    it(`a ${name} record carries its own rule`, () => {
      const s = { id: 'v1', kind: 'volume', name: 'V', value: '100 m² · net 20 m³ fill', volumeBaseLevel: clause } as MeasurementSummary;
      const model = buildResultModel(s, { datumResolved: true, layersProven: true, verticalReferenceKnown: true } as never);
      expect(model.copyText).toContain(`${s.value} · ${clause}`);
      expect(measurementRowText(s)).toBe(`${s.value} · ${clause}`);
    });
  }

  const LANGS = [
    ['es', 'comma', 'Nivel base 412,35 m (terreno más bajo, ±0,24 m)', "Nivel base 412,35 m (mediana de las alturas de los vértices del contorno)"],
    ['pt', 'comma', 'Nível de base 412,35 m (terreno mais baixo, ±0,24 m)', 'Nível de base 412,35 m (mediana das alturas dos vértices do contorno)'],
    ['fr', 'comma', 'Niveau de base 412,35 m (sol le plus bas, ±0,24 m)', 'Niveau de base 412,35 m (médiane des hauteurs des sommets du contour)'],
    ['de', 'comma', 'Basishöhe 412,35 m (tiefster Boden, ±0,24 m)', 'Basishöhe 412,35 m (Median der Höhen der Umrissecken)'],
  ] as const;
  for (const [lang, numberStyle, lasso, polygon] of LANGS) {
    it(`the PDF note reads in ${lang} for both rules`, () => {
      const missed: string[] = [];
      const w = mapSheetWords({ lang, numberStyle } as never, (m) => missed.push(m));
      expect(w.translate(LASSO_CLAUSE)).toBe(lasso);
      expect(w.translate(POLYGON_CLAUSE)).toBe(polygon);
      expect(w.translate('Base level 12.35 m, local (lowest ground, ±0.24 m)')).toContain('0,24');
      expect(w.translate('Base level 412.35 m (lowest ground)')).not.toBe('Base level 412.35 m (lowest ground)');
      expect(w.translate('Base level 12.35 m, local (lowest ground)')).not.toBe('Base level 12.35 m, local (lowest ground)');
      expect(missed).toEqual([]);
    });
  }
});

describe('the lasso result keeps its spread', () => {
  it('Save stores the spread the toast shows, and a session round trip keeps it', () => {
    const positions: number[] = [];
    for (let x = 0.25; x < 20; x += 0.5) for (let y = 0.25; y < 10; y += 0.5) positions.push(x, y, x < 10 ? 0 : 3);
    const pos = Float32Array.from(positions);
    const n = pos.length / 3;
    const rect: Vec3[] = [[0, 0, 0], [20, 0, 0], [20, 10, 0], [0, 10, 0]];
    const lo = volumeFromLassoWithFootprint({ positions: pos, selected: Array.from({ length: n }, (_, i) => i), referencePercentile: 0.05, up: Z, footprint: (z) => rect.map(([x, y]) => [x, y, z] as Vec3) });
    const ps = deriveVolumeRecord(lo.result, lo.referenceZ, CUT_FILL_VOLUME_METHOD);
    const out = lassoStockpileResult(ps, { polygon: rect, positions: pos, lin: 1, options: {}, withheld: { source: n, excluded: 0, analysed: n } }, 1);
    const spread = /lowest ground, ±([\d.]+) m/.exec(out.suffix)?.[1];
    expect(spread).toBeDefined();
    expect(out.record.baseUncertainty!.toFixed(2)).toBe(spread);
    const s = { upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], annotations: [], measurements: [volume(out.record)] } as unknown as Parameters<typeof serializeSession>[0];
    const back = (parseSession(serializeSession(s)).measurements[0] as { volume: VolumeRecord }).volume;
    expect(back.baseUncertainty).toBe(out.record.baseUncertainty);
  });
});
