/**
 * exportPanelControlsAgree.test.ts
 *
 * The Export panel's controls show the rules the export already applies: a
 * format with no class column has its classification box off and says why, an
 * incomplete CRS step marks Export unavailable with the reason, a known source
 * CRS is stated above the override field, and the summary is one fact per line.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, installFakeDom, classifiedCloud, pickFormat, exportNote } from './helpers/exportPanelHarness';
import type { ResolvedCrs } from '../src/geo/CoordinateTypes';

beforeAll(installFakeDom);

const SWISS = {
  kind: 'projected', name: 'CH1903+ / LV95', epsg: 2056, linearUnit: 'metre', linearUnitToMetres: 1,
  source: 'catalog-tile', assertedBy: 'swisstopo LV95', confidence: 'medium', userConfirmed: false,
} as unknown as ResolvedCrs;

async function panel(extra: Record<string, unknown> = {}) {
  const { ExportPanel } = await import('../src/ui/ExportPanel');
  const cloud = classifiedCloud([2, 2, 6, 1]);
  const p = new ExportPanel({
    getCloud: () => cloud,
    hasFullSource: () => false,
    isReduced: () => false,
    getFullCloud: () => Promise.resolve(null),
    ...extra,
  });
  return { p, root: p.element as unknown as FakeEl };
}

const classBox = (root: FakeEl): FakeEl =>
  root.findByClass('olv-export-fullres-label').find((l) => l.textContent.includes('Include classification'))!.children[0];
const classHint = (root: FakeEl): string =>
  root.findByClass('olv-export-fullres').find((r) => r.textContent.includes('Include classification'))!
    .findByClass('olv-export-fullres-hint')[0].textContent;
const summaryLines = (root: FakeEl): string[] =>
  root.findByClass('olv-export-summary-line').map((l) => l.textContent);
const exportBtn = (root: FakeEl): FakeEl => root.findByClass('olv-export-btn')[0];
const crsPill = (root: FakeEl, label: string): void => {
  root.findByClass('olv-bc-pill').find((b) => b.textContent === label)!.fire('click');
};
const typeInto = (root: FakeEl, index: number, value: string): void => {
  const input = root.findByClass('olv-bc-input')[index];
  input.value = value;
  input.fire('input');
};

describe('classification box and format', () => {
  it('turns the box off for XYZ with the reason beside it, and the summary agrees', async () => {
    const { root } = await panel();
    expect(classBox(root).disabled).toBe(false);
    expect(classBox(root).checked).toBe(true);
    pickFormat(root, 'XYZ');
    expect(classBox(root).disabled).toBe(true);
    expect(classBox(root).checked).toBe(false);
    expect(classHint(root)).toBe('XYZ has no class column, so classes are not written.');
    expect(summaryLines(root)).toContain('Classification not written (XYZ has no class column)');
    // The choice made for LAS comes back with a LAS format.
    pickFormat(root, 'LAS 1.2');
    expect(classBox(root).disabled).toBe(false);
    expect(classBox(root).checked).toBe(true);
  });
});

describe('summary lines', () => {
  it('states each fact on its own line', async () => {
    const { root } = await panel();
    pickFormat(root, 'LAS 1.2');
    expect(summaryLines(root)).toEqual([
      '4 points, ~307 B',
      'Format: LAS 1.2',
      'CRS: none (local coordinates)',
      'Classification included (source)',
      'Point basis: full file (4 points)',
    ]);
  });
});

describe('summary line for a declared local frame', () => {
  it('names the frame the CRS note names, not no CRS', async () => {
    const { p, root } = await panel();
    p.setCrsKnown(false, 'Site grid 7');
    pickFormat(root, 'LAS 1.2');
    expect(summaryLines(root)).toContain('CRS: local frame Site grid 7, kept');
    expect(summaryLines(root)).not.toContain('CRS: none (local coordinates)');
  });
});

describe('Export button and the CRS step', () => {
  it('is unavailable while Reproject has no target, with the reason as its description', async () => {
    const { p, root } = await panel();
    p.setCrsKnown(true);
    expect(exportBtn(root).getAttribute('aria-disabled')).toBe('false');
    crsPill(root, 'Reproject');
    const reason = 'Choose a target EPSG to reproject into before exporting.';
    expect(exportBtn(root).getAttribute('aria-disabled')).toBe('true');
    expect(exportBtn(root).title).toBe(reason);
    expect(exportBtn(root).getAttribute('aria-describedby')).toBe('olv-export-summary-note');
    expect(exportNote(root).textContent).toBe(reason);
    // Source field first, target second.
    typeInto(root, 1, '4326');
    expect(exportBtn(root).getAttribute('aria-disabled')).toBe('false');
  });

  it('is unavailable while Assign EPSG has no code', async () => {
    const { p, root } = await panel();
    p.setCrsKnown(true);
    crsPill(root, 'Assign EPSG');
    expect(exportBtn(root).getAttribute('aria-disabled')).toBe('true');
    expect(exportNote(root).textContent).toBe('Enter the EPSG code to assign before exporting.');
    typeInto(root, 0, 'abc');
    expect(exportNote(root).textContent).toBe('The target EPSG must be a whole number such as 32614, or EPSG:32614.');
    typeInto(root, 0, '2056');
    expect(exportBtn(root).getAttribute('aria-disabled')).toBe('false');
  });
});

describe('source CRS when reprojecting', () => {
  it('states the known CRS and offers the field only to override it', async () => {
    const { p, root } = await panel({ getResolvedSourceCrs: () => SWISS });
    p.setCrsKnown(true);
    crsPill(root, 'Reproject');
    expect(root.findByClass('olv-export-crs-source')[0].textContent).toBe(
      'Source: CH1903+ / LV95 (EPSG:2056) from the catalogue entry (swisstopo LV95), not the file.',
    );
    expect(root.findByClass('olv-bc-field-label').map((l) => l.textContent)).toEqual(['Override source EPSG (optional)', 'Target EPSG']);
  });

  it('keeps the plain source field when the scan has no EPSG code', async () => {
    const { p, root } = await panel();
    p.setCrsKnown(true);
    crsPill(root, 'Reproject');
    expect(root.findByClass('olv-export-crs-source')).toEqual([]);
    expect(root.findByClass('olv-bc-field-label').map((l) => l.textContent)).toEqual(['Source EPSG (optional)', 'Target EPSG']);
  });
});
