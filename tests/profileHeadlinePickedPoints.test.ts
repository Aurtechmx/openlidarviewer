/**
 * profileHeadlinePickedPoints.test.ts
 *
 * A profile's headline is read between the two picked points. It labels its
 * length as the 3D length, and the line under it says the figures are between
 * the picked points and gives the horizontal distance the grade is taken over.
 * The profile summary and the PDF sheet read the derived surface instead; when
 * the picked rise and the surface rise differ, the card and the sheet print
 * the same "Picked endpoints rise" row, from one rule and one sentence.
 *
 * Expected figures: a 90 ft run with a 9 ft rise has a 3D length of
 * sqrt(90^2 + 9^2) = 90.449 ft (27.569 m), a 10.00% grade, and a horizontal
 * length of 90.000 ft (27.432 m).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { PDFPage } from 'pdf-lib';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: vi.fn() }));

import { formatProfileHeadline } from '../src/render/measure/format';
import { buildResultModel } from '../src/app/measureResultModel';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import { buildMeasurementRows } from '../src/report/ReportMeasurementSection';
import { PROFILE_SHEET_TEXT } from '../src/i18n/deliverables/profileSheet';
import { MeasurePanel } from '../src/ui/MeasurePanel';
import type { MeasurementSummary } from '../src/render/measure/MeasureController';
import type { MeasureSceneContext } from '../src/render/measure/measureConfidence';
import type { Measurement, ProfileChartSample, UnitSystem } from '../src/render/measure/types';
import { FakeEl, installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const FT = 0.3048;
const US_FT = 1200 / 3937;
const REMARK =
  'Height of the picked end point minus the picked start point, as the measurement readout shows it. ' +
  'The station figures are read off the derived surface at the end stations, so the two can differ.';
const PROFILE: Measurement = { id: 'p', kind: 'profile', name: 'Profile 1', points: [[0, 0, 0], [90, 0, 9]] } as Measurement;
// A 10% surface over 30 m: the derived surface rises 3.000 m end to end.
const RISING: ProfileChartSample[] = [0, 10, 20, 30].map((d) => ({ distance: d, height: 100 + d * 0.1, count: 5 }));

async function summaryOf(o: { unitToMetres: number; units: UnitSystem; crsKnown?: boolean }): Promise<MeasurementSummary> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const c = new MeasureController({ onExit: () => {}, getPickRay: () => null, getPointAt: () => null } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  c.setContext({ worldUp: [0, 0, 1], origin: null });
  c.setCrsKnown(o.crsKnown ?? true);
  c.setUnitToMetres(o.unitToMetres);
  c.setUnitSystem(o.units);
  return (c as unknown as { _summaryOf(m: Measurement): MeasurementSummary })._summaryOf(structuredClone(PROFILE));
}

function mount(pickedRiseM: number, units: UnitSystem = 'metric'): { panel: MeasurePanel; summary: MeasurementSummary } {
  const summary: MeasurementSummary = {
    id: 'p1', kind: 'profile', name: 'Profile 1', value: '3D 30.000 m  · Δh −0.092 m  · −0.31%',
    profileNote: 'Between the picked points · horizontal 30.000 m',
    profileChart: RISING, profileDatumKnown: true, profilePickedRiseM: pickedRiseM,
  };
  const panel = new MeasurePanel({
    onDelete: () => {}, onRename: () => {}, onExport: () => {}, onImport: () => {},
    getUnitSystem: () => units,
    getProfileExportContext: () => ({ crs: 'EPSG:32612', verticalDatum: 'NAVD88' }),
  });
  panel.update([summary]);
  return { panel, summary };
}
const card = (pickedRiseM: number, units: UnitSystem = 'metric'): FakeEl => mount(pickedRiseM, units).panel.element as unknown as FakeEl;
const summaryRow = (root: FakeEl, label: string): FakeEl | undefined =>
  root.querySelectorAll('div.olv-mp-summary-row').find((r) => r.querySelectorAll('dt')[0]?.textContent === label);

async function sheetTexts(pickedRiseM: number): Promise<string[]> {
  const out: string[] = [];
  const orig = PDFPage.prototype.drawText;
  const spy = vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: unknown) {
    out.push(t);
    return orig.call(this, t, o as never);
  });
  try {
    await buildProfilePdf({ name: 'Rise', samples: RISING, generatedAt: new Date('2026-01-01T00:00:00Z'), pickedRiseM });
  } finally {
    spy.mockRestore();
  }
  return out;
}
const squash = (s: string): string => s.replace(/\s+/g, '');

describe('the profile headline', () => {
  it('labels its length as the 3D length, in metres and in feet', () => {
    expect(formatProfileHeadline(90.449 * FT, 9 * FT, 10, 'metric')).toBe('3D 27.569 m  · Δh +2.743 m  · 10.00%');
    expect(formatProfileHeadline(90.449 * FT, 9 * FT, 10, 'imperial')).toBe('3D 90.449 ft  · Δh +9.000 ft  · 10.00%');
  });
});

describe('the summary of a profile', () => {
  it('says the figures are between the picked points and gives the horizontal distance, in metres', async () => {
    const s = await summaryOf({ unitToMetres: FT, units: 'metric' });
    expect(s.value).toBe('3D 27.569 m  · Δh +2.743 m  · 10.00%');
    expect(s.profileNote).toBe('Between the picked points · horizontal 27.432 m');
  });

  it('does the same in feet', async () => {
    const s = await summaryOf({ unitToMetres: FT, units: 'imperial' });
    expect(s.value).toBe('3D 90.449 ft  · Δh +9.000 ft  · 10.00%');
    expect(s.profileNote).toBe('Between the picked points · horizontal 90.000 ft');
  });

  it('gives a US survey foot scan its lengths in US survey feet, as the Summary Length does', async () => {
    const s = await summaryOf({ unitToMetres: US_FT, units: 'imperial' });
    expect(s.value).toBe('3D 90.449 US ft  · Δh +9.000 US ft  · 10.00%');
    expect(s.profileNote).toBe('Between the picked points · horizontal 90.000 US ft');
  });

  it('prints no unit it cannot confirm', async () => {
    const s = await summaryOf({ unitToMetres: 1, units: 'metric', crsKnown: false });
    expect(s.profileNote).toMatch(/^Between the picked points · horizontal 90 \(unit unverified\)$/);
    expect(s.profileNote).not.toMatch(/\d\s?(m|km|ft|mi)\b/);
  });
});

describe('the Measurements panel card of a profile', () => {
  it('shows the line under the headline', () => {
    const lines = card(-0.092).querySelectorAll('.olv-mp-breakdown').map((e) => e.textContent);
    expect(lines).toContain('Between the picked points · horizontal 30.000 m');
  });

  it('adds the picked endpoints rise with its reason when it differs from the surface rise', () => {
    const row = summaryRow(card(-0.092), 'Picked endpoints rise');
    expect(row).toBeDefined();
    const dd = row!.querySelectorAll('dd')[0]!;
    expect(dd.textContent.startsWith('−0.09 m ')).toBe(true);
    expect(dd.querySelectorAll('.olv-mp-summary-note')[0]!.textContent).toBe(REMARK);
  });

  it('gives the picked endpoints rise in feet on an imperial card', () => {
    const dd = summaryRow(card(-0.092, 'imperial'), 'Picked endpoints rise')!.querySelectorAll('dd')[0]!;
    expect(dd.textContent.startsWith('−0.30 ft ')).toBe(true);
  });

  it('leaves the row out when the two rises agree', () => {
    const root = card(3.004);
    expect(summaryRow(root, 'Endpoint gradient')).toBeDefined();
    expect(summaryRow(root, 'Picked endpoints rise')).toBeUndefined();
  });

  it('gives the enlarged view the same row and reason', async () => {
    const { openResultFocus } = await import('../src/ui/ResultFocus');
    const { panel, summary } = mount(-0.092);
    (panel as unknown as { _openResultFocus(s: MeasurementSummary, t: unknown): void })._openResultFocus(summary, document.createElement('button'));
    const view = document.createElement('div') as unknown as FakeEl;
    vi.mocked(openResultFocus).mock.calls.at(-1)![0].render(view as unknown as HTMLElement);
    const stat = view.querySelectorAll('div.olv-rf-stat').find((r) => r.querySelectorAll('dt')[0]?.textContent === 'Picked endpoints rise');
    expect(stat!.querySelectorAll('dd')[0]!.textContent.startsWith('−0.09 m ')).toBe(true);
    expect(stat!.querySelectorAll('.olv-mp-summary-note')[0]!.textContent).toBe(REMARK);
  });
});

describe('the result card of a profile', () => {
  const SCENE = { unitVerified: true } as unknown as MeasureSceneContext;
  it('carries the line as its note, and Copy keeps it', () => {
    const m = buildResultModel({
      id: 'p1', kind: 'profile', name: 'Profile 1', value: '3D 29.090 m  · Δh −0.092 m  · −0.32%',
      profileNote: 'Between the picked points · horizontal 29.075 m',
    } as MeasurementSummary, SCENE);
    expect(m.value).toBe('3D 29.090 m  · Δh −0.092 m  · −0.32%');
    expect(m.note).toBe('Between the picked points · horizontal 29.075 m');
    // Any caveat the scene adds follows in brackets.
    expect(m.copyText!.startsWith('Profile 1: 3D 29.090 m  · Δh −0.092 m  · −0.32%, Between the picked points · horizontal 29.075 m')).toBe(true);
  });
});

describe('the profile PDF sheet', () => {
  it('prints the picked endpoints rise only when it differs from the surface rise, with the card reason', async () => {
    const differ = await sheetTexts(-0.092);
    expect(differ).toContain('Picked endpoints rise');
    expect(squash(differ.join(''))).toContain(squash(REMARK));
    expect(await sheetTexts(3.004)).not.toContain('Picked endpoints rise');
  });

  it('takes the row label, the reason and the threshold from the module the card uses', async () => {
    const shared = await import('../src/render/measure/profileSummary');
    expect(shared.PICKED_RISE_ITEM).toBe('Picked endpoints rise');
    expect(shared.PICKED_RISE_REMARK).toBe(REMARK);
    expect(PROFILE_SHEET_TEXT.iPicked[0]).toBe(shared.PICKED_RISE_ITEM);
    expect(PROFILE_SHEET_TEXT.rPicked[0]).toBe(shared.PICKED_RISE_REMARK);
    // One centimetre apart or more: shown. Closer: the two agree.
    expect(shared.pickedRiseShown(0.41, 0.4)).toBe(true);
    expect(shared.pickedRiseShown(0.4, 0.395)).toBe(false);
    expect(shared.pickedRiseShown(0.4, null)).toBe(true);
    expect(shared.pickedRiseShown(undefined, 0.4)).toBe(false);
  });
});

describe('the technical report', () => {
  it('says its profile summary line is read between the picked points', () => {
    const rows = buildMeasurementRows([structuredClone(PROFILE)], 'metric', FT, [0, 0, 1]);
    expect(rows[0]!.profileExtras!.summary).toMatch(/^Horizontal 27\.432 m · 3D 27\.569 m · .* · between the picked points$/);
  });
});
