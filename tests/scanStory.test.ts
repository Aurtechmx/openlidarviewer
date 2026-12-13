/**
 * scanStory.test.ts
 *
 * Exhaustive coverage of the fitness-for-use synthesis: the Dataset Story and
 * the Export Health Check. Pure reductions, so every branch is pinned here.
 */

import { describe, it, expect } from 'vitest';
import {
  buildScanStory,
  buildExportHealth,
  footprintAreaM2,
  type ScanStoryInputs,
  type StoryProduct,
} from '../src/intelligence/scanStory';

const PRODUCTS: StoryProduct[] = [
  { label: 'Profiles', status: 'Ready' },
  { label: 'Measurements', status: 'Ready' },
  { label: 'DTM/DEM export', status: 'Preview' },
  { label: 'Contours', status: 'Blocked' },
];

/** A clean, georeferenced, fully-analysed Good scan. */
const GOOD: ScanStoryInputs = {
  captureLabel: 'Aerial / airborne ALS',
  pointCount: 15_700_000,
  areaM2: 1_000_000,
  surfaceTier: 'Good',
  products: [
    { label: 'Profiles', status: 'Ready' },
    { label: 'DTM/DEM export', status: 'Ready' },
  ],
  density: 'dense',
  groundVisibility: 'good',
  coverageMode: 'full',
  crsKnown: true,
  datumKnown: true,
  classification: 'source',
};

describe('buildScanStory: headline', () => {
  it('formats capture type, area (km²), and count (M)', () => {
    const s = buildScanStory(GOOD);
    expect(s.headline).toBe('Aerial / airborne ALS: 1.00 km² bounding box, 15.7M points');
  });

  it('falls back to "Point cloud" and an honest count with no metadata', () => {
    const s = buildScanStory({});
    expect(s.headline).toBe('Point cloud: unknown count');
    expect(s.assessment).toBe('Unknown');
  });

  it('uses hectares and K-points at smaller scales', () => {
    const s = buildScanStory({ areaM2: 50_000, pointCount: 4200 });
    expect(s.headline).toContain('ha');
    expect(s.headline).toContain('4.2K points');
  });

  it('omits the area clause when area is absent or zero', () => {
    expect(buildScanStory({ pointCount: 100, areaM2: 0 }).headline).toBe('Point cloud: 100 points');
  });
});

describe('buildScanStory: product split', () => {
  it('routes products into bestFor / useCaution / notRecommended by status', () => {
    const s = buildScanStory({ ...GOOD, products: PRODUCTS });
    expect(s.bestFor).toEqual(['Profiles', 'Measurements']);
    expect(s.useCaution).toEqual(['DTM/DEM export']);
    expect(s.notRecommended).toEqual(['Contours']);
  });

  it('empty product list yields empty buckets, not crashes', () => {
    const s = buildScanStory({ surfaceTier: 'Good' });
    expect(s.bestFor).toEqual([]);
    expect(s.useCaution).toEqual([]);
    expect(s.notRecommended).toEqual([]);
  });
});

describe('buildScanStory: primary limiter severity order', () => {
  it('Blocked surface dominates everything', () => {
    const s = buildScanStory({ ...GOOD, surfaceTier: 'Blocked', coverageMode: 'resident-only' });
    expect(s.primaryLimiter).toMatch(/surface quality/i);
  });

  it('a streaming preview outranks ground / density / georef', () => {
    const s = buildScanStory({
      ...GOOD,
      surfaceTier: 'Preview',
      coverageMode: 'resident-only',
      groundVisibility: 'poor',
      density: 'sparse',
      crsKnown: false,
    });
    expect(s.primaryLimiter).toMatch(/partial coverage/i);
  });

  it('ground visibility outranks density and georef', () => {
    const s = buildScanStory({
      ...GOOD,
      surfaceTier: 'Limited',
      coverageMode: 'full',
      groundVisibility: 'poor',
      density: 'sparse',
      crsKnown: false,
    });
    expect(s.primaryLimiter).toMatch(/ground visibility/i);
  });

  it('sparse density outranks georef', () => {
    const s = buildScanStory({
      ...GOOD,
      surfaceTier: 'Limited',
      groundVisibility: 'good',
      density: 'sparse',
      crsKnown: false,
    });
    expect(s.primaryLimiter).toMatch(/density/i);
  });

  it('a Good, georeferenced, full scan reports no real limiter', () => {
    expect(buildScanStory(GOOD).primaryLimiter).toMatch(/none/i);
  });

  it('CRS-unknown is the limiter when surface + coverage + density are all fine', () => {
    const s = buildScanStory({ ...GOOD, crsKnown: false });
    expect(s.primaryLimiter).toMatch(/coordinate system/i);
  });
});

describe('buildScanStory: next step + not-established', () => {
  it('streaming preview → re-run after full stream', () => {
    expect(buildScanStory({ ...GOOD, coverageMode: 'resident-only' }).nextStep).toMatch(/stream in/i);
  });

  it('a sampled local run never tells the reader to wait for a stream', () => {
    const s = buildScanStory({ ...GOOD, coverageMode: 'sampled' });
    expect(s.nextStep).not.toMatch(/stream/i);
    expect(s.primaryLimiter).not.toMatch(/stream/i);
  });

  it('CRS unknown → set coordinate system', () => {
    expect(buildScanStory({ ...GOOD, crsKnown: false }).nextStep).toMatch(/coordinate system/i);
  });

  it('a Good scan → validate against control', () => {
    expect(buildScanStory(GOOD).nextStep).toMatch(/ground control/i);
  });

  it('vertical accuracy is ALWAYS listed as not established', () => {
    expect(buildScanStory(GOOD).notEstablished).toContain('Vertical accuracy (never measured in-app)');
  });

  it('adds CRS + datum to not-established when unknown', () => {
    const s = buildScanStory({ ...GOOD, crsKnown: false, datumKnown: false });
    expect(s.notEstablished).toContain('Coordinate system (CRS)');
    expect(s.notEstablished).toContain('Vertical datum');
  });
});

describe('buildExportHealth: verdict', () => {
  it('a clean Good source scan is ready with no blockers', () => {
    const h = buildExportHealth(GOOD);
    expect(h.verdict).toBe('ready');
    expect(h.blockers).toEqual([]);
  });

  it('a derived + resident + CRS-unknown scan is caution with actionable blockers', () => {
    const h = buildExportHealth({
      ...GOOD,
      coverageMode: 'resident-only',
      classification: 'derived',
      classConfidence: 0.42,
      crsKnown: false,
    });
    expect(h.verdict).toBe('caution');
    expect(h.blockers.length).toBeGreaterThan(0);
    expect(h.blockers.some((b) => /heuristic/i.test(b))).toBe(true);
    expect(h.blockers.some((b) => /coordinate system/i.test(b))).toBe(true);
    // The derived row carries its support figure, never called a confidence.
    expect(h.rows.find((r) => r.label === 'Classification')?.value).toBe('Derived · Ground support 0.42 (heuristic, not accuracy)');
  });

  it('a Blocked surface forces a blocked verdict', () => {
    const h = buildExportHealth({ ...GOOD, surfaceTier: 'Blocked' });
    expect(h.verdict).toBe('blocked');
    expect(h.blockers.some((b) => /gate failed/i.test(b))).toBe(true);
  });
});

describe('buildExportHealth: rows', () => {
  it('renders a scan-scope, classification, CRS, datum, density, and products row', () => {
    const labels = buildExportHealth(GOOD).rows.map((r) => r.label);
    expect(labels).toEqual([
      'Scan scope',
      'Classification',
      'Coordinate system',
      'Vertical datum',
      'All-point density (per m³)',
      'Terrain products',
    ]);
  });

  it('source classification reads as good, none as info', () => {
    expect(buildExportHealth(GOOD).rows.find((r) => r.label === 'Classification')?.tier).toBe('good');
    expect(
      buildExportHealth({ ...GOOD, classification: 'none' }).rows.find((r) => r.label === 'Classification')
        ?.tier,
    ).toBe('info');
  });

  it('omits the density row when density is unknown', () => {
    const h = buildExportHealth({ ...GOOD, density: 'unknown' });
    expect(h.rows.some((r) => r.label === 'All-point density (per m³)')).toBe(false);
  });

  it('a Good surface on part of the scan reads Preview only', () => {
    for (const coverageMode of ['resident-only', 'sampled', 'display-sample'] as const) {
      const row = buildExportHealth({ ...GOOD, coverageMode }).rows.find((r) => r.label === 'Terrain products');
      expect(row?.value).toBe('Preview only');
      expect(row?.tier).toBe('caution');
    }
  });

  it('a run the Analyse panel calls Preview is not export-ready on the Export tab', () => {
    // A fully loaded scan analysed from a sample: the scope reads full, the run does not.
    const note = 'Only a sample of the scan was analysed, so whole-dataset support is not claimed.';
    const h = buildExportHealth({ ...GOOD, terrainExportReadiness: 'Preview', terrainBasisNote: note });
    const row = h.rows.find((r) => r.label === 'Terrain products');
    expect(row?.value).toBe('Preview only');
    expect(row?.tier).toBe('caution');
    expect(h.rows.find((r) => r.label === 'Scan scope')?.value).toBe('Full cloud');
    // The reason is listed once, and the header asks for a review instead of reading ready.
    expect(h.blockers.filter((b) => b === note)).toHaveLength(1);
    expect(h.verdict).toBe('caution');
  });

  it('a run held at Preview by georeferencing alone lists no basis note', () => {
    const h = buildExportHealth({ ...GOOD, terrainExportReadiness: 'Preview' });
    expect(h.rows.find((r) => r.label === 'Terrain products')?.value).toBe('Preview only');
    expect(h.blockers.some((b) => b.startsWith('Only a sample'))).toBe(false);
  });

  it('a partial load names the scope once, not the basis note as well', () => {
    const note = 'Only a sample of the scan was analysed, so whole-dataset support is not claimed.';
    const h = buildExportHealth({ ...GOOD, coverageMode: 'sampled', terrainExportReadiness: 'Preview', terrainBasisNote: note });
    expect(h.blockers).not.toContain(note);
  });

  it('a Ready run stays export-ready', () => {
    const h = buildExportHealth({ ...GOOD, terrainExportReadiness: 'Ready' });
    expect(h.rows.find((r) => r.label === 'Terrain products')?.value).toBe('Export-ready');
  });

  it('Good terrain products read Export-ready; undefined reads Not analysed', () => {
    expect(buildExportHealth(GOOD).rows.find((r) => r.label === 'Terrain products')?.value).toBe(
      'Export-ready',
    );
    expect(
      buildExportHealth({ classification: 'none' }).rows.find((r) => r.label === 'Terrain products')?.value,
    ).toBe('Not analysed');
  });
});

describe('footprintAreaM2: fail closed on an unknown linear unit', () => {
  it('returns square metres for a known metre CRS', () => {
    expect(footprintAreaM2(10, 20, { linearUnit: 'metre', linearUnitToMetres: 1 })).toBe(200);
  });

  it('converts a foot CRS by the linear factor squared', () => {
    // 10 ft x 20 ft = 200 ft^2 -> 200 * 0.3048^2 m^2.
    expect(footprintAreaM2(10, 20, { linearUnit: 'foot', linearUnitToMetres: 0.3048 }))
      .toBeCloseTo(200 * 0.3048 * 0.3048, 6);
  });

  it('returns undefined for an unknown unit rather than assuming metres', () => {
    expect(footprintAreaM2(10, 20, { linearUnit: 'unknown', linearUnitToMetres: 1 })).toBeUndefined();
  });

  it('returns undefined when there is no CRS', () => {
    expect(footprintAreaM2(10, 20, null)).toBeUndefined();
    expect(footprintAreaM2(10, 20, undefined)).toBeUndefined();
  });

  it('returns undefined for a non-positive span', () => {
    expect(footprintAreaM2(0, 20, { linearUnit: 'metre', linearUnitToMetres: 1 })).toBeUndefined();
    expect(footprintAreaM2(-5, 20, { linearUnit: 'metre', linearUnitToMetres: 1 })).toBeUndefined();
  });
});

describe('buildExportHealth scope for a strided local file', () => {
  it('names a display sample rather than reporting the scope as unknown', () => {
    const rows = buildExportHealth({ coverageMode: 'display-sample' } as never).rows;
    const scope = rows.find((r) => r.label === 'Scan scope');
    expect(scope?.value).toBe('Display sample of the file');
    expect(scope?.tier).toBe('caution');
  });
});

describe('buildScanStory: small footprints', () => {
  it('keeps two significant figures below 10 m² instead of rounding to "0 m²"', () => {
    expect(buildScanStory({ areaM2: 0.33, pointCount: 55_288 }).headline).toBe(
      'Point cloud: 0.33 m² bounding box, 55.3K points',
    );
    expect(buildScanStory({ areaM2: 7.4, pointCount: 100 }).headline).toBe(
      'Point cloud: 7.4 m² bounding box, 100 points',
    );
  });

  it('leaves whole-metre areas at 10 m² and above unchanged', () => {
    expect(buildScanStory({ areaM2: 520, pointCount: 100 }).headline).toBe(
      'Point cloud: 520 m² bounding box, 100 points',
    );
  });
});

describe('a terrain run that is out of date', () => {
  const STALE = 'The clip box changed after this terrain analysis ran. Its exports wait for a new run.';
  const held: ScanStoryInputs = { ...GOOD, terrainExportReadiness: 'Blocked', terrainStaleNote: STALE };

  it('the Dataset Story recommends none of its products and says why', () => {
    const s = buildScanStory({ ...held, products: PRODUCTS });
    expect(s.bestFor).toEqual([]);
    expect(s.useCaution).toEqual([]);
    expect(s.notRecommended).toEqual(['Contours']);
    expect(s.assessment).toBe('Unknown');
    expect(s.primaryLimiter).toBe(STALE);
    expect(s.nextStep).toBe('Run Analyse again to bring the terrain result up to date.');
    // A failed surface keeps its verdict.
    expect(buildScanStory({ ...held, surfaceTier: 'Blocked' }).assessment).toBe('Blocked');
  });

  it('the review lists the reason on every scope and reads Out of date', () => {
    for (const coverageMode of ['full', 'display-sample', 'sampled', 'resident-only'] as const) {
      const h = buildExportHealth({ ...held, coverageMode });
      expect(h.blockers).toContain(STALE);
      const row = h.rows.find((r) => r.label === 'Terrain products')!;
      expect(row.value).toBe('Out of date');
      expect(row.tier).toBe('caution');
      expect(row.restatesItem).toBeUndefined();
    }
    // The sample note is a separate fact and still follows its own rule.
    const note = 'Only a sample of the scan was analysed, so whole-dataset support is not claimed.';
    const sampled = buildExportHealth({ ...held, coverageMode: 'sampled', terrainBasisNote: note });
    expect(sampled.blockers).toContain(STALE);
    expect(sampled.blockers).not.toContain(note);
  });
});

describe('Best for on a Preview surface with no Ready product', () => {
  it('names the uses the terrain report names, and keeps the products under caution', () => {
    const products = [
      { label: 'Profiles', status: 'Preview' as const },
      { label: 'Measurements', status: 'Preview' as const },
    ];
    const s = buildScanStory({ surfaceTier: 'Preview', products });
    expect(s.bestFor).toEqual(['Profile review', 'Measurement', 'Terrain inspection']);
    expect(s.useCaution).toEqual(['Profiles', 'Measurements']);
  });
});

describe('Best for on a Limited surface with no Ready product', () => {
  it('names visual inspection, as the terrain report does, and keeps the products under caution', () => {
    const products = [
      { label: 'Profiles', status: 'Preview' as const },
      { label: 'Contours', status: 'Preview' as const },
    ];
    const s = buildScanStory({ surfaceTier: 'Limited', products });
    // The report's Best for row on a Limited surface reads 'visual inspection only'.
    expect(s.bestFor).toEqual(['Visual inspection only']);
    expect(s.useCaution).toEqual(['Profiles', 'Contours']);
  });

  it('names nothing on a Blocked surface', () => {
    const s = buildScanStory({ surfaceTier: 'Blocked', products: [{ label: 'Profiles', status: 'Blocked' as const }] });
    expect(s.bestFor).toEqual([]);
  });
});

describe('buildExportHealth: clipped full-resolution read of a stream', () => {
  const STREAMED = { ...GOOD, coverageMode: 'resident-only' as const, surfaceTier: undefined };
  it('lists no streamed-in item for a point export that reads every point in the clip box', () => {
    const h = buildExportHealth({ ...STREAMED, pointExportFullRead: true });
    expect(h.blockers.join(' ')).not.toMatch(/Streamed-in part only/);
    expect(h.rows.find((r) => r.label === 'Scan scope')?.value).toBe('Full file, clipped');
  });
  it('still flags terrain products from a streaming preview', () => {
    const h = buildExportHealth({ ...STREAMED, surfaceTier: 'Good', pointExportFullRead: true });
    expect(h.blockers.join(' ')).toMatch(/Terrain products cover the streamed-in part only/);
    expect(h.rows.find((r) => r.label === 'Terrain products')?.value).toBe('Preview only');
  });
  it('keeps the streamed-in item without the full-resolution read', () => {
    expect(buildExportHealth(STREAMED).blockers.join(' ')).toMatch(/Streamed-in part only/);
  });
});
