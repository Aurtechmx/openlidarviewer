/**
 * exportSummary.test.ts
 *
 * Pins the pure "what you'll get" export summary: byte-model per format
 * (mirroring writeLas point-format selection), the LAZ compressed range, ASCII
 * approximation, the classification note, and every prevention warning.
 */

import { describe, it, expect } from 'vitest';
import { buildExportSummary, type ExportSummaryInput } from '../src/export/exportSummary';
import { previewLegacyClassWrap } from '../src/convert/legacyClassGuard';
import { convertCloud } from '../src/convert/convertCloud';
import { PointCloud } from '../src/model/PointCloud';

const base: ExportSummaryInput = { pointCount: 1_000_000, format: 'las14', crsMode: 'keep' };

function warns(input: ExportSummaryInput): string[] {
  return buildExportSummary(input).warnings.map((w) => `${w.level}:${w.message}`);
}

describe('buildExportSummary: size model', () => {
  it('LAS 1.4 without RGB is 375 + 30/pt', () => {
    expect(buildExportSummary(base).sizeBytesEst).toBe(375 + 1_000_000 * 30);
  });

  it('LAS 1.4 with RGB is 375 + 36/pt', () => {
    expect(buildExportSummary({ ...base, hasRgb: true }).sizeBytesEst).toBe(375 + 1_000_000 * 36);
  });

  it('LAS 1.2 with RGB + GPS is 227 + 34/pt (PDRF 3)', () => {
    const s = buildExportSummary({ ...base, format: 'las', hasRgb: true, hasGpsTime: true });
    expect(s.sizeBytesEst).toBe(227 + 1_000_000 * 34);
  });

  it('LAS 1.2 plain is 227 + 20/pt (PDRF 0)', () => {
    expect(buildExportSummary({ ...base, format: 'las' }).sizeBytesEst).toBe(227 + 1_000_000 * 20);
  });

  it.each([['las14', 375 + 1_000_000 * 30, 'LAS 1.4 (.laz)'], ['las', 227 + 1_000_000 * 20, 'LAS 1.2 (.laz)']] as const)(
    'LAZ on %s is an approximate compressed range of that LAS size, tagged .laz',
    (format, raw, label) => {
      const s = buildExportSummary({ ...base, format, laz: true });
      expect(s.sizeApproximate).toBe(true);
      expect(s.sizeLabel).toMatch(/–/); // a lo–hi range
      // midpoint sits between the raw LAS size /14 and /5 (LASzip: 7% to 20%)
      expect(s.sizeBytesEst).toBeGreaterThan(raw / 14);
      expect(s.sizeBytesEst).toBeLessThan(raw / 5);
      expect(s.formatLabel).toBe(label);
      expect(s.line).toContain('(.laz)');
    },
  );

  it('the LAZ range holds a measured airborne export: 2,333,547 format 6 points written to 13,211,314 bytes', () => {
    const s = buildExportSummary({ ...base, pointCount: 2_333_547, format: 'las14', laz: true });
    const [lo, hi] = s.sizeLabel.replace('~', '').split('–');
    const mib = (t: string): number => Number.parseFloat(t) * (t.includes('GiB') ? 1024 : t.includes('KiB') ? 1 / 1024 : 1);
    const actual = 13_211_314 / 1024 ** 2;
    expect(mib(lo)).toBeLessThanOrEqual(actual);
    expect(mib(hi)).toBeGreaterThanOrEqual(actual);
  });

  it('LAZ is ignored for ASCII formats', () => {
    expect(buildExportSummary({ ...base, format: 'asc', laz: true }).formatLabel).toBe('ASC');
  });

  it('ASCII (XYZ) is flagged approximate', () => {
    const s = buildExportSummary({ ...base, format: 'xyz' });
    expect(s.sizeApproximate).toBe(true);
    expect(s.sizeBytesEst).toBe(1_000_000 * 34);
  });

  it('gzip on LAS reports a compressed range and tags the format .gz', () => {
    const plain = buildExportSummary(base).sizeBytesEst!;
    const s = buildExportSummary({ ...base, gzip: true });
    expect(s.sizeApproximate).toBe(true);
    expect(s.sizeLabel).toMatch(/–/);
    expect(s.formatLabel).toBe('LAS 1.4 (.gz)');
    expect(s.sizeBytesEst).toBeLessThan(plain); // compressed estimate is smaller
    expect(s.line).toContain('(.gz)');
  });

  it('gzip is ignored for ASCII formats (no binary container to wrap)', () => {
    const s = buildExportSummary({ ...base, format: 'xyz', gzip: true });
    expect(s.formatLabel).toBe('XYZ'); // no (.gz) suffix
  });

  it('no points → empty size + a prompt line', () => {
    const s = buildExportSummary({ ...base, pointCount: 0 });
    expect(s.sizeLabel).toBe('');
    expect(s.sizeBytesEst).toBeNull();
    expect(s.line).toMatch(/open a scan/i);
  });
});

describe('buildExportSummary: classification note', () => {
  it('derived + included names it derived and never states a confidence', () => {
    const s = buildExportSummary({ ...base, classification: 'derived' });
    expect(s.classificationLabel).toBe('Classification included (derived by the viewer)');
    // The support figure is a heuristic rule fit, not a probability: no export
    // label turns it into a percentage confidence.
    expect(s.classificationLabel).not.toMatch(/confidence/);
    expect(Object.keys(base)).not.toContain('derivedConfidencePct');
    expect(warns({ ...base, classification: 'derived' }).join(' ')).not.toMatch(/\u2014/);
    expect(warns({ ...base, classification: 'derived' })).toEqual(
      expect.arrayContaining([expect.stringMatching(/warn:.*derived \(heuristic\)/i)]),
    );
  });

  it('omitting a derived classification drops the warning', () => {
    const s = buildExportSummary({ ...base, classification: 'derived', includeClassification: false });
    expect(s.classificationLabel).toBe('Classification omitted');
    expect(warns({ ...base, classification: 'derived', includeClassification: false })).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/derived \(heuristic\)/i)]),
    );
  });

  it('source classification reads as source, no heuristic warning', () => {
    const s = buildExportSummary({ ...base, classification: 'source' });
    expect(s.classificationLabel).toBe('Classification included (source)');
  });

  it('no classification → no note', () => {
    expect(buildExportSummary(base).classificationLabel).toBeNull();
  });
});

describe('buildExportSummary: warnings', () => {
  it('reproject without a target EPSG is a blocking error', () => {
    expect(warns({ ...base, crsMode: 'reproject' })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^error:.*target EPSG/i)]),
    );
  });

  it('LAS 1.2 whose classes all fit says nothing about wrapping', () => {
    // No class above 31 means no loss, so there is nothing to warn about.
    const lines = warns({ ...base, format: 'las', classification: 'source' });
    expect(lines.filter((l) => /5 bits|5-bit|wrap|clamp|above 31/i.test(l))).toEqual([]);
  });

  it('LAS 1.4 keep without a source WKT does not claim a GeoTIFF-keys fallback', () => {
    // The LAS 1.4 writer builds the WKT from the EPSG code, so the output has one.
    const lines = warns({ ...base, crsLabel: 'EPSG:32612', hasWkt: false });
    expect(lines.filter((l) => /GeoTIFF keys|prefer OGC WKT/i.test(l))).toEqual([]);
  });

  it('a decimated view is flagged unless full-res is ticked', () => {
    expect(warns({ ...base, viewDecimated: true, wholeFileReread: true })).toEqual(
      expect.arrayContaining([expect.stringMatching(/info:.*full resolution/i)]),
    );
    // With no file to read in full (a stream), the note states the reduced view only.
    expect(warns({ ...base, viewDecimated: true })).toEqual(
      expect.arrayContaining(['info:Exporting the reduced display view, not every point.']),
    );
    expect(warns({ ...base, viewDecimated: true })).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/full resolution/i)]),
    );
    expect(warns({ ...base, viewDecimated: true, fullRes: true })).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/full resolution/i)]),
    );
  });

  it('a very large scan gets a heads-up', () => {
    expect(warns({ ...base, pointCount: 80_000_000 })).toEqual(
      expect.arrayContaining([expect.stringMatching(/warn:.*Large scan/i)]),
    );
  });

  it('gzip does NOT suppress the memory warning (raw buffer still built in RAM)', () => {
    // 80M pts LAS 1.4 ≈ 2.4 GB raw; gzipped midpoint < 1.5 GB, but memory is raw.
    expect(warns({ ...base, pointCount: 80_000_000, gzip: true })).toEqual(
      expect.arrayContaining([expect.stringMatching(/warn:.*Large scan.*uncompressed/i)]),
    );
  });
});

describe('buildExportSummary: CRS label + line', () => {
  it('keep with no CRS reads Local', () => {
    expect(buildExportSummary(base).crsLabel).toBe('Local: no CRS');
  });

  it('reproject shows the destination', () => {
    expect(buildExportSummary({ ...base, crsMode: 'reproject', targetEpsg: 4326 }).crsLabel).toBe(
      'Reproject → EPSG:4326',
    );
  });

  it('the one-liner threads count · format · size · CRS', () => {
    const s = buildExportSummary({ ...base, crsLabel: 'EPSG:32612' });
    expect(s.line).toContain('1,000,000 points');
    expect(s.line).toContain('LAS 1.4');
    expect(s.line).toContain('EPSG:32612');
    expect(s.line).toContain('·');
  });
});

describe('buildExportSummary: full-res drops in-session class edits', () => {
  const dropRe = /cannot carry your in-session classification edits/i;

  it('refuses (error) when a full-res export would drop in-session class edits', () => {
    expect(
      warns({ ...base, fullRes: true, hasClassEdits: true, includeClassification: true }),
    ).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/error:.*cannot carry your in-session classification edits/i),
      ]),
    );
  });

  it('no warning without class edits', () => {
    expect(warns({ ...base, fullRes: true, hasClassEdits: false })).not.toEqual(
      expect.arrayContaining([expect.stringMatching(dropRe)]),
    );
  });

  it('no warning at display resolution (edits are kept)', () => {
    expect(warns({ ...base, fullRes: false, hasClassEdits: true })).not.toEqual(
      expect.arrayContaining([expect.stringMatching(dropRe)]),
    );
  });

  it('no warning when classification is omitted from the export', () => {
    expect(
      warns({ ...base, fullRes: true, hasClassEdits: true, includeClassification: false }),
    ).not.toEqual(expect.arrayContaining([expect.stringMatching(dropRe)]));
  });
});

describe('buildExportSummary: LAS 1.2 classes above 31', () => {
  // The note is the write gate's own sentence (legacyClassGuard), so the
  // preview and the refusal cannot say different things.
  const classes = Uint8Array.from([2, 33, 64, 255, 64]);
  const note = previewLegacyClassWrap(classes)!;
  const las12 = { ...base, format: 'las' as const, classification: 'source' as const };
  const refusal = convertCloud(
    new PointCloud({
      positions: new Float32Array(classes.length * 3),
      origin: [0, 0, 0],
      classification: classes,
      sourceFormat: 'las',
      name: 'hi.las',
    }),
    { format: 'las' },
  ).report.log.find((l) => l.level === 'error')!.message;

  it('shows the refusal as an error, in the same words as the write gate', () => {
    const w = buildExportSummary({ ...las12, legacyClassWrap: note }).warnings;
    expect(w).toContainEqual({ level: 'error', message: refusal });
  });

  it('downgrades to the wrap warning once the user opts in', () => {
    const w = buildExportSummary({ ...las12, legacyClassWrap: note, allowLegacyClassWrap: true }).warnings;
    expect(w).toContainEqual({ level: 'warn', message: note.warning });
    expect(w.some((x) => x.level === 'error')).toBe(false);
  });

  it('says nothing when no class is above 31', () => {
    expect(previewLegacyClassWrap(Uint8Array.from([0, 2, 31]))).toBeNull();
    const w = buildExportSummary({ ...las12, legacyClassWrap: null }).warnings;
    expect(w.filter((x) => /wrap|above 31|5-bit/i.test(x.message))).toEqual([]);
  });

  it('says nothing for LAS 1.4, which keeps the full byte', () => {
    const w = buildExportSummary({ ...las12, format: 'las14', legacyClassWrap: note }).warnings;
    expect(w.filter((x) => x.message === note.refusal || x.message === note.warning)).toEqual([]);
  });

  it('says nothing when the classification is omitted (written as class 0)', () => {
    const w = buildExportSummary({ ...las12, includeClassification: false, legacyClassWrap: note }).warnings;
    expect(w.filter((x) => x.message === note.refusal || x.message === note.warning)).toEqual([]);
  });
});

describe('buildExportSummary: one fact per line', () => {
  it('gives points and size, format, CRS action, what is not written and the point basis', () => {
    const s = buildExportSummary({
      ...base, pointCount: 2_276_133, format: 'xyz', crsMode: 'keep', crsLabel: 'CH1903+ / LV95',
      classification: 'source', viewDecimated: true, sourcePointCount: 15_680_312,
    });
    expect(s.lines).toEqual([
      `2,276,133 points, ${s.sizeLabel}`,
      'Format: XYZ',
      'CRS: CH1903+ / LV95, kept',
      'Classification not written (XYZ has no class column)',
      'Point basis: display sample (2,276,133 of 15,680,312 points)',
    ]);
    // The joined line keeps the same facts for the batch converter.
    for (const part of [s.pointCountLabel, s.sizeLabel, 'Classification not written']) expect(s.line).toContain(part);
  });

  it('names the CRS action for assign and reproject, with or without a code', () => {
    expect(buildExportSummary({ ...base, crsMode: 'reproject' }).lines).toContain('CRS: reproject (no target chosen)');
    expect(buildExportSummary({ ...base, crsMode: 'reproject', targetEpsg: 4326 }).lines).toContain('CRS: reproject to EPSG:4326');
    expect(buildExportSummary({ ...base, crsMode: 'assign' }).lines).toContain('CRS: assign an EPSG code (none entered)');
    expect(buildExportSummary({ ...base, crsMode: 'assign', targetEpsg: 2056 }).lines).toContain('CRS: assign EPSG:2056, coordinates unchanged');
  });

  it('has no lines when there is nothing to write', () => {
    expect(buildExportSummary({ ...base, pointCount: 0 }).lines).toEqual([]);
    expect(buildExportSummary({ ...base, clip: { kept: 0, total: 10 } }).lines).toEqual([]);
  });
});

describe('buildExportSummary: clip on with no kept count', () => {
  const clipped: ExportSummaryInput = { ...base, clipNotCounted: true };
  it('calls a reduced view a display sample', () => {
    expect(buildExportSummary({ ...clipped, viewDecimated: true }).basisLabel).toBe('Point basis: display sample, clipped');
  });
  it('calls a view holding every point the full file', () => {
    expect(buildExportSummary({ ...clipped, viewDecimated: false }).basisLabel).toBe('Point basis: full file, clipped');
  });
});
