/**
 * The Measurements GeoJSON button states the lon/lat refusal before the
 * click, from the same resolver the export uses, as the KML buttons do. A
 * scan whose CRS has no lon/lat conversion (EPSG:2229, US survey feet) gets a
 * disabled GeoJSON button with the reason; CSV stays available.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { FakeEl } from './helpers/exportPanelPillDomFake';
import { LONLAT_UNSUPPORTED_CRS, resolveLocalToLonLat } from '../src/export/lonLatMapper';

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
  };
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class {};
  g.HTMLAnchorElement = class {};
});

const FTUS = { kind: 'projected', name: 'NAD83 / California zone 5 (ftUS)', epsg: 2229, linearUnit: 'US survey foot', linearUnitToMetres: 0.3048006096, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;
const UTM = { kind: 'projected', name: 'WGS 84 / UTM zone 17N', epsg: 32617, linearUnit: 'metre', linearUnitToMetres: 1, source: 'las-vlr', confidence: 'high', userConfirmed: false } as never;

async function panelWith(status: { ready: boolean; reason: string }, count = 1) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const panel = new ExportPanel({
    getCloud: () => null,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: async () => null,
    exportMeasurements: () => { /* no-op */ },
    measurementCount: () => count,
    measurementGeoJsonStatus: () => status,
  });
  return panel.element as unknown as FakeEl;
}

describe('Measurements GeoJSON button', () => {
  it('the status for an EPSG:2229 scan is the export refusal reason', () => {
    const origin = [6_400_000, 1_800_000, 0] as const;
    const r = resolveLocalToLonLat(FTUS, origin);
    expect(r).toEqual({ ok: false, reason: LONLAT_UNSUPPORTED_CRS });
    expect(resolveLocalToLonLat(UTM, [500000, 4100000, 0]).ok).toBe(true);
  });

  it('is disabled with the reason when the CRS cannot be converted; CSV stays enabled', async () => {
    const root = await panelWith({ ready: false, reason: LONLAT_UNSUPPORTED_CRS });
    const geo = root.findOwnText('GeoJSON')[0];
    const csv = root.findOwnText('CSV')[0];
    expect(geo.disabled).toBe(true);
    expect(geo.title).toBe(LONLAT_UNSUPPORTED_CRS);
    expect(csv.disabled).toBe(false);
  });

  it('is enabled when the CRS converts', async () => {
    const root = await panelWith({ ready: true, reason: '' });
    expect(root.findOwnText('GeoJSON')[0].disabled).toBe(false);
  });

  it('with no measurements still says there are none', async () => {
    const root = await panelWith({ ready: false, reason: LONLAT_UNSUPPORTED_CRS }, 0);
    const geo = root.findOwnText('GeoJSON')[0];
    expect(geo.disabled).toBe(true);
    expect(geo.title).not.toBe(LONLAT_UNSUPPORTED_CRS);
  });

  it('the app wires the status from the export steps, not the active scan alone', () => {
    // The status runs the export's own frame steps (measurementGeoJsonStatusOwner.test.ts).
    expect(readFileSync('src/main.ts', 'utf8')).toContain('measurementGeoJsonButton(loadMeasurementExportActions');
  });
});
