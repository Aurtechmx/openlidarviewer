/**
 * The Export panel's format row and its Compress box. LAZ cannot be written in
 * the browser, so the row offers no LAZ pill; the Compress hint says why and
 * points at .las.gz instead. Compress is offered for the two LAS formats only:
 * XYZ and ASC are text, so the box is hidden for them and a tick does not
 * carry over. Node environment via the recording DOM stub.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { LAZ_UNAVAILABLE } from '../src/convert/types';
import {
  installFakeDom,
  classifiedCloud,
  pickFormat,
  checkRow,
  setCheckbox,
  panelFor,
  type FakeEl,
} from './helpers/exportPanelHarness';
import { GZIP_HINT } from '../src/ui/ExportPanel';

beforeAll(() => { installFakeDom(); });

const COMPRESS = 'Compress (.las.gz)';
const compressRow = (root: FakeEl): FakeEl | undefined => checkRow(root, COMPRESS);
const compressBox = (root: FakeEl): FakeEl =>
  root.findByClass('olv-export-fullres-label').find((l) => l.textContent.includes(COMPRESS))!.children[0];
/** A cloud LAS 1.4 can be written for, so both LAS pills are live. */
const panel = (): Promise<FakeEl> => panelFor(classifiedCloud([2, 6]), { getResolvedSourceCrs: () => ({ epsg: 32612 }) });

describe('Export panel format row', () => {
  it('offers no LAZ pill and no note under the row', async () => {
    const root = await panel();
    const labels = root.findByClass('olv-bc-pills')[0].children.map((c) => c.textContent);
    expect(labels).toEqual(['LAS 1.4', 'LAS 1.2', 'XYZ', 'ASC']);
    expect(root.findByClass('olv-export-laz-note')).toEqual([]);
  });
});

describe('Export panel Compress box', () => {
  it.each(['LAS 1.4', 'LAS 1.2'])('is offered for %s, and its hint says LAZ is not written', async (format) => {
    const root = await panel();
    pickFormat(root, format);
    expect(compressRow(root)?.hidden).toBe(false);
    expect(compressBox(root).disabled).toBe(false);
    expect(compressRow(root)!.textContent).toContain(LAZ_UNAVAILABLE);
  });

  it('says the viewer opens a .las.gz again as it is', async () => {
    const root = await panel();
    expect(compressRow(root)!.textContent).toContain(GZIP_HINT);
    expect(GZIP_HINT).toContain('The viewer opens it again as it is');
  });

  it.each(['XYZ', 'ASC'])('is hidden for %s, and a tick does not carry over', async (format) => {
    const root = await panel();
    setCheckbox(root, COMPRESS, true);
    pickFormat(root, format);
    expect(compressRow(root)?.hidden ?? true).toBe(true);
    pickFormat(root, 'LAS 1.4');
    expect(compressRow(root)?.hidden).toBe(false);
    expect(compressBox(root).checked).toBe(false);
  });
});
