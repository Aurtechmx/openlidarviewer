/**
 * crsSourceSentence.test.ts
 *
 * The CRS origin line every provenance writer prints names the CRS, its EPSG
 * code and where it came from in plain words, with no source token.
 */

import { describe, it, expect } from 'vitest';
import { crsOriginLine, crsOriginOf, crsSourceSentence, declaredCrsOrigin } from '../src/science/crsOrigin';
import type { CrsSource } from '../src/geo/CoordinateTypes';

const KINDS: readonly CrsSource[] = [
  'las-vlr', 'las-evlr', 'copc-meta', 'ept-srs', 'tileset-region', 'catalog-tile',
  'text-header', 'e57-header', 'user-override', 'format-specification', 'default-assumption',
];

describe('crsSourceSentence', () => {
  it('writes a catalogue CRS as a plain sentence with the vertical datum named', () => {
    const o = crsOriginOf({ source: 'catalog-tile', assertedBy: 'swisstopo LV95', name: 'CH1903+ / LV95', epsg: 2056, verticalEpsg: 5728 });
    expect(crsOriginLine(o)).toBe(
      'CRS origin: CH1903+ / LV95 (EPSG:2056) from the catalogue entry (swisstopo LV95), not the file; vertical datum LN02 height (EPSG:5728) from the same entry',
    );
    // The record keeps its machine-readable token.
    expect(o.source).toBe('catalog-tile (swisstopo LV95)');
  });

  it('has plain words for every CRS source kind, never the token', () => {
    for (const kind of KINDS) {
      const text = crsSourceSentence(crsOriginOf({ source: kind, name: 'X', epsg: 1 }));
      expect(text, kind).toMatch(/^X \(EPSG:1\) from the /);
      expect(text, kind).not.toContain(kind);
    }
  });

  it('names a CRS the file declared to the batch converter', () => {
    const o = crsOriginOf(declaredCrsOrigin({ source: 'geotiff', name: 'Y', epsg: 2 }));
    expect(crsSourceSentence(o)).toBe("Y (EPSG:2) from the GeoTIFF keys in the file; vertical datum not declared");
  });

  it('says unknown once when no CRS was resolved', () => {
    expect(crsSourceSentence(crsOriginOf(null))).toBe('unknown; vertical datum not declared');
  });

  it('keeps an unrecognised vertical code as the code', () => {
    const o = crsOriginOf({ source: 'las-vlr', name: 'Z', epsg: 3, verticalEpsg: 99999 });
    expect(crsSourceSentence(o)).toBe("Z (EPSG:3) from the georeference record in the file (LAS VLR); vertical datum EPSG:99999 from the same source");
  });
});
