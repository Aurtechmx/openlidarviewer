import { toXyz, toCsv, toPly, toObj, exportCloud } from '../src/io/exporters';
import { loadXyz } from '../src/io/loadXyz';
import { loadPly } from '../src/io/loadPly';
import { loadObj } from '../src/io/loadObj';
import { PointCloud } from '../src/model/PointCloud';
import type { SourceMetadata } from '../src/model/PointCloud';

function makeCloud(positions: number[], origin: [number, number, number], colors?: number[]): PointCloud {
  return new PointCloud({
    positions: new Float32Array(positions),
    colors: colors ? new Uint8Array(colors) : undefined,
    origin,
    sourceFormat: 'xyz',
    name: 'test',
  });
}

/** A cloud with the optional channels / CRS metadata the C5 columns need. */
function makeRichCloud(opts: {
  positions: number[];
  origin: [number, number, number];
  colors?: number[];
  intensity?: number[];
  classification?: number[];
  geographic?: boolean;
}): PointCloud {
  return new PointCloud({
    positions: new Float32Array(opts.positions),
    colors: opts.colors ? new Uint8Array(opts.colors) : undefined,
    intensity: opts.intensity ? new Uint16Array(opts.intensity) : undefined,
    classification: opts.classification ? new Uint8Array(opts.classification) : undefined,
    origin: opts.origin,
    sourceFormat: 'xyz',
    name: 'test',
    metadata:
      opts.geographic === undefined
        ? undefined
        : {
            crs: {
              source: 'wkt',
              name: opts.geographic ? 'WGS 84' : 'WGS 84 / UTM zone 12N',
              linearUnit: opts.geographic ? 'unknown' : 'metre',
              linearUnitToMetres: 1,
              isGeographic: opts.geographic,
            },
          },
  });
}

describe('toXyz / toCsv', () => {
  test('writes global coordinates (local position + origin)', () => {
    const cloud = makeCloud([0, 0, 0, 1, 2, 3], [100, 200, 300]);
    const text = toXyz(cloud);
    const lines = text.trim().split('\n');
    expect(lines[0]).toBe('100.000 200.000 300.000');
    expect(lines[1]).toBe('101.000 202.000 303.000');
  });

  test('includes r g b columns when the cloud has colour', () => {
    const cloud = makeCloud([0, 0, 0], [0, 0, 0], [255, 128, 0]);
    expect(toXyz(cloud).trim()).toBe('0.000 0.000 0.000 255 128 0');
  });

  test('CSV is comma-delimited with a header row', () => {
    const cloud = makeCloud([0, 0, 0, 1, 1, 1], [0, 0, 0]);
    const lines = toCsv(cloud).trim().split('\n');
    expect(lines[0]).toBe('x,y,z');
    expect(lines[1]).toBe('0.000,0.000,0.000');
  });
});

describe('XYZ/CSV optional columns + geographic precision (v0.4.5, C5)', () => {
  test('geographic CRS writes lat/lon at 7 dp; z stays 3 dp', () => {
    // Origin carries the degrees as exact doubles; local offset 0.5 is
    // exact in binary, so the sum is exactly 12.8456789 / -33.6456789.
    const cloud = makeRichCloud({
      positions: [0.5, 0.5, 0.25],
      origin: [12.3456789, -34.1456789, 100],
      geographic: true,
    });
    expect(toXyz(cloud).trim()).toBe('12.8456789 -33.6456789 100.250');
    expect(toCsv(cloud).trim().split('\n')[1]).toBe('12.8456789,-33.6456789,100.250');
  });

  test('projected CRS keeps the millimetre 3 dp', () => {
    const cloud = makeRichCloud({
      positions: [0.5, 0.5, 0.25],
      origin: [500000, 4100000, 100],
      geographic: false,
    });
    expect(toXyz(cloud).trim()).toBe('500000.500 4100000.500 100.250');
  });

  test('intensity + classification columns follow rgb, in header order', () => {
    const cloud = makeRichCloud({
      positions: [1, 2, 3],
      origin: [0, 0, 0],
      colors: [255, 128, 0],
      intensity: [40000],
      classification: [2],
    });
    const csv = toCsv(cloud).trim().split('\n');
    expect(csv[0]).toBe('x,y,z,r,g,b,intensity,classification,classification_origin');
    expect(csv[1]).toBe('1.000,2.000,3.000,255,128,0,40000,2,source');
  });

  test('XYZ documents the optional columns in a # header line', () => {
    const cloud = makeRichCloud({
      positions: [1, 2, 3],
      origin: [0, 0, 0],
      intensity: [123],
      classification: [5],
    });
    const lines = toXyz(cloud).trim().split('\n');
    expect(lines[0]).toBe('# columns: x y z intensity classification');
    expect(lines[1]).toBe('1.000 2.000 3.000 123 5');
  });

  test('a plain x-y-z cloud stays byte-identical to earlier releases (no header)', () => {
    const cloud = makeCloud([0, 0, 0], [0, 0, 0]);
    expect(toXyz(cloud)).toBe('0.000 0.000 0.000\n');
  });

  test('XYZ with the # header line still round-trips through loadXyz', async () => {
    const cloud = makeRichCloud({
      positions: [0.5, 1.5, 2.5],
      origin: [500000, 4100000, 100],
      intensity: [7],
      classification: [2],
    });
    const text = toXyz(cloud);
    const reloaded = await loadXyz(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(reloaded.pointCount).toBe(1);
    expect(reloaded.positions[0] + reloaded.origin[0]).toBeCloseTo(500000.5, 2);
  });
});

describe('toPly', () => {
  test('writes a valid ASCII PLY header with the vertex count', () => {
    const cloud = makeCloud([0, 0, 0, 1, 1, 1], [0, 0, 0]);
    const text = toPly(cloud);
    expect(text.startsWith('ply\nformat ascii 1.0')).toBe(true);
    expect(text).toContain('element vertex 2');
    expect(text).toContain('end_header');
  });

  test('declares colour properties only when colour is present', () => {
    expect(toPly(makeCloud([0, 0, 0], [0, 0, 0]))).not.toContain('property uchar red');
    expect(toPly(makeCloud([0, 0, 0], [0, 0, 0], [1, 2, 3]))).toContain('property uchar red');
  });
});

describe('toObj', () => {
  test('writes one v line per point', () => {
    const cloud = makeCloud([0, 0, 0, 5, 5, 5], [10, 0, 0]);
    const vLines = toObj(cloud).split('\n').filter((l) => l.startsWith('v '));
    expect(vLines).toHaveLength(2);
    expect(vLines[0]).toBe('v 10.000 0.000 0.000');
  });
});

describe('exportCloud + round-trip', () => {
  test('exportCloud dispatches by format', () => {
    const cloud = makeCloud([0, 0, 0], [0, 0, 0]);
    expect(exportCloud(cloud, 'ply').startsWith('ply')).toBe(true);
    expect(exportCloud(cloud, 'obj').startsWith('#')).toBe(true);
  });

  test('XYZ export stamps a DERIVED provenance comment for a derived classification', () => {
    const cloud = makeCloud([0, 0, 0, 1, 1, 1], [0, 0, 0]);
    cloud.attachDerivedClassification(new Uint8Array([2, 5]));
    const text = toXyz(cloud);
    expect(text).toMatch(/# classification: DERIVED/);
    expect(text).toMatch(/not survey-grade/);
    // A file-original classification carries no such stamp.
    const original = makeCloud([0, 0, 0, 1, 1, 1], [0, 0, 0]);
    // (no attachDerivedClassification → no classification at all → no stamp)
    expect(toXyz(original)).not.toMatch(/DERIVED/);
  });

  test('XYZ export re-imports to the same global coordinates', async () => {
    const cloud = makeCloud([0.5, 1.5, 2.5, 3, 4, 5], [500000, 4100000, 100], [10, 20, 30, 40, 50, 60]);
    const text = toXyz(cloud);
    const reloaded = await loadXyz(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(reloaded.pointCount).toBe(2);
    // Global coordinate of the first point survives the round-trip.
    expect(reloaded.positions[0] + reloaded.origin[0]).toBeCloseTo(500000.5, 2);
    expect(reloaded.positions[1] + reloaded.origin[1]).toBeCloseTo(4100001.5, 2);
    expect(reloaded.colors?.[0]).toBe(10);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// v0.5.4: geographic precision in PLY/OBJ, declared-provenance headers, and
// honest channel-drop disclosure.
// ─────────────────────────────────────────────────────────────────────────────

/** The declared source metadata of a real-world sample file, abridged. */
function sampleSourceMetadata(): SourceMetadata {
  return {
    standard: [
      { name: 'name', value: 'Tikal Temple I synthetic reference model — A. Urias / Aurtech' },
      { name: 'sensorModel', value: 'Procedural heritage reference reconstruction' },
    ],
    extensions: [
      {
        name: 'license',
        value: 'CC-BY-4.0',
        namespaceUri: 'https://aurtech.mx/openlidarviewer/metadata/1.0',
      },
      {
        name: 'limitations',
        value:
          'Not photogrammetric, not archaeological survey data, not suitable for ' +
          'conservation measurements or survey certification.',
        namespaceUri: 'https://aurtech.mx/openlidarviewer/metadata/1.0',
      },
    ],
  };
}

function makeDeclaredCloud(extra?: {
  intensity?: number[];
  normals?: number[];
  sourceMetadata?: SourceMetadata;
}): PointCloud {
  return new PointCloud({
    positions: new Float32Array([1, 2, 3]),
    colors: new Uint8Array([255, 128, 0]),
    intensity: extra?.intensity ? new Uint16Array(extra.intensity) : undefined,
    normals: extra?.normals ? new Float32Array(extra.normals) : undefined,
    origin: [0, 0, 0],
    sourceFormat: 'e57',
    name: 'tikal_sample.e57',
    metadata: { sourceMetadata: extra?.sourceMetadata ?? sampleSourceMetadata() },
  });
}

describe('geographic precision in PLY/OBJ (same defect class as the v0.4.5 XYZ/CSV fix)', () => {
  test('OBJ writes lat/lon at 7 dp under a geographic CRS; z stays 3 dp', () => {
    const cloud = makeRichCloud({
      positions: [0.5, 0.5, 0.25],
      origin: [12.3456789, -34.1456789, 100],
      geographic: true,
    });
    const v = toObj(cloud).split('\n').find((l) => l.startsWith('v '));
    expect(v).toBe('v 12.8456789 -33.6456789 100.250');
  });

  test('PLY writes lat/lon at 7 dp under a geographic CRS; z stays 3 dp', () => {
    const cloud = makeRichCloud({
      positions: [0.5, 0.5, 0.25],
      origin: [12.3456789, -34.1456789, 100],
      geographic: true,
    });
    const body = toPly(cloud).split('end_header\n')[1].trim();
    expect(body).toBe('12.8456789 -33.6456789 100.250');
  });

  test('a projected CRS keeps the millimetre 3 dp in PLY/OBJ', () => {
    const cloud = makeRichCloud({
      positions: [0.5, 0.5, 0.25],
      origin: [500000, 4100000, 100],
      geographic: false,
    });
    expect(toObj(cloud)).toContain('v 500000.500 4100000.500 100.250');
    expect(toPly(cloud)).toContain('500000.500 4100000.500 100.250');
  });
});

describe('declared-provenance headers (v0.5.4)', () => {
  test('OBJ carries the declared provenance block as # comments', () => {
    const text = toObj(makeDeclaredCloud());
    expect(text).toContain(`# exported by OpenLiDARViewer v${__APP_VERSION__}`);
    expect(text).toContain('# source file: tikal_sample.e57');
    expect(text).toContain('# declared source: Procedural heritage reference reconstruction');
    // The license line, verbatim.
    expect(text).toContain('# declared license: CC-BY-4.0');
    expect(text).toContain(
      '# declared limitations: Not photogrammetric, not archaeological survey ' +
        'data, not suitable for conservation measurements or survey certification.',
    );
    expect(text).toContain('# declared by the file, not verified by OpenLiDARViewer');
  });

  test('PLY carries the same block as header comment lines, before end_header', () => {
    const text = toPly(makeDeclaredCloud());
    const header = text.split('end_header')[0];
    expect(header).toContain(`comment exported by OpenLiDARViewer v${__APP_VERSION__}`);
    expect(header).toContain('comment source file: tikal_sample.e57');
    expect(header).toContain('comment declared license: CC-BY-4.0');
    expect(header).toContain('comment declared by the file, not verified by OpenLiDARViewer');
  });

  test('XYZ carries the block as # comments; CSV stays pure data', () => {
    const cloud = makeDeclaredCloud();
    expect(toXyz(cloud)).toContain('# declared license: CC-BY-4.0');
    // CSV has no comment convention naive parsers survive — the FIRST line
    // must remain the column header and no line may start with '#'.
    const csv = toCsv(cloud).trim().split('\n');
    expect(csv[0]).toBe('x,y,z,r,g,b');
    expect(csv.some((l) => l.startsWith('#'))).toBe(false);
  });

  test('falls back to the declared scan name when no sensorModel is declared', () => {
    const cloud = makeDeclaredCloud({
      sourceMetadata: {
        standard: [{ name: 'name', value: 'Tikal Temple I synthetic reference model' }],
        extensions: [],
      },
    });
    expect(toObj(cloud)).toContain(
      '# declared source: Tikal Temple I synthetic reference model',
    );
  });

  test('multi-scan "scan N sensorModel" field names still match', () => {
    const cloud = makeDeclaredCloud({
      sourceMetadata: {
        standard: [{ name: 'scan 1 sensorModel', value: 'VZ-400i' }],
        extensions: [],
      },
    });
    expect(toObj(cloud)).toContain('# declared source: VZ-400i');
  });

  test('the whole section is omitted when nothing is declared — outputs stay byte-identical', () => {
    const plain = makeCloud([0, 0, 0], [0, 0, 0]);
    expect(toXyz(plain)).toBe('0.000 0.000 0.000\n');
    expect(toObj(plain)).toBe(
      '# OpenLiDARViewer point-cloud export\n# 1 points\nv 0.000 0.000 0.000\n',
    );
    expect(toPly(plain)).not.toContain('comment source file');
    expect(toPly(plain)).not.toContain('comment declared');
  });

  test('declared values with newlines are flattened so they cannot break the format', () => {
    const cloud = makeDeclaredCloud({
      sourceMetadata: {
        standard: [{ name: 'sensorModel', value: 'line one\nline two' }],
        extensions: [],
      },
    });
    expect(toObj(cloud)).toContain('# declared source: line one line two');
  });

  test('an over-long declared limitations value is truncated with an ellipsis', () => {
    const long = 'x'.repeat(400);
    const cloud = makeDeclaredCloud({
      sourceMetadata: {
        standard: [],
        extensions: [{ name: 'limitations', value: long, namespaceUri: 'ns' }],
      },
    });
    const line = toObj(cloud)
      .split('\n')
      .find((l) => l.startsWith('# declared limitations:'))!;
    expect(line.length).toBeLessThan(220);
    expect(line.endsWith('...')).toBe(true);
  });
});

describe('honest channel-drop disclosure (v0.5.4)', () => {
  test('OBJ discloses a dropped intensity channel', () => {
    const cloud = makeDeclaredCloud({ intensity: [18350] });
    expect(toObj(cloud)).toContain(
      '# intensity channel not representable in OBJ - omitted',
    );
  });

  test('OBJ discloses dropped classification and normals', () => {
    const cloud = makeCloud([0, 0, 0], [0, 0, 0]);
    cloud.attachDerivedClassification(new Uint8Array([2]));
    expect(toObj(cloud)).toContain(
      '# classification channel not representable in OBJ - omitted',
    );
    const withNormals = makeDeclaredCloud({ normals: [0, 0, 1] });
    expect(toObj(withNormals)).toContain(
      '# normals channel not written by this exporter - omitted',
    );
  });

  test('PLY discloses dropped intensity / classification / normals as comments', () => {
    const cloud = makeDeclaredCloud({ intensity: [18350], normals: [0, 0, 1] });
    const header = toPly(cloud).split('end_header')[0];
    expect(header).toContain('comment intensity channel not written by this exporter - omitted');
    expect(header).toContain('comment normals channel not written by this exporter - omitted');
  });

  test('XYZ discloses dropped normals (intensity/classification are carried as columns)', () => {
    const cloud = makeDeclaredCloud({ intensity: [18350], normals: [0, 0, 1] });
    const text = toXyz(cloud);
    expect(text).toContain('# normals channel not written by this exporter - omitted');
    expect(text).not.toContain('# intensity channel');
    // The intensity COLUMN is present — the channel is carried, not dropped.
    expect(text).toContain('# columns: x y z r g b intensity');
  });

  test('no channels → no disclosure lines', () => {
    const plain = makeCloud([0, 0, 0], [0, 0, 0]);
    expect(toObj(plain)).not.toContain('omitted');
    expect(toPly(plain)).not.toContain('omitted');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// v0.6.0: PLY/OBJ re-import recentring, double-precision PLY declarations,
// and non-finite point disclosure.
// ─────────────────────────────────────────────────────────────────────────────

describe('PLY/OBJ re-import recentres survey coordinates (f64 bridge)', () => {
  // UTM-scale origin with mm-scale local structure: a float32 holding the
  // GLOBAL northing quantises onto a ~0.25 m grid, so the round-trip only
  // survives if the importer recentres in float64 first.
  const origin: [number, number, number] = [500000, 4100000, 1000];
  const local = [0.123, 0.456, 0.789, 1.001, 2.002, 3.003];

  const globalOf = (c: PointCloud, i: number, a: number): number =>
    c.positions[i * 3 + a] + c.origin[a];

  test('toPly → loadPly round-trips global coordinates to < 1 mm', async () => {
    const cloud = makeCloud(local, origin);
    const text = toPly(cloud);
    const reloaded = await loadPly(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(reloaded.pointCount).toBe(2);
    for (let i = 0; i < 2; i++) {
      for (let a = 0; a < 3; a++) {
        expect(Math.abs(globalOf(reloaded, i, a) - globalOf(cloud, i, a))).toBeLessThan(1e-3);
      }
    }
  });

  test('toObj → loadObj round-trips global coordinates to < 1 mm', async () => {
    const cloud = makeCloud(local, origin);
    const text = toObj(cloud);
    const reloaded = await loadObj(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(reloaded.pointCount).toBe(2);
    for (let i = 0; i < 2; i++) {
      for (let a = 0; a < 3; a++) {
        expect(Math.abs(globalOf(reloaded, i, a) - globalOf(cloud, i, a))).toBeLessThan(1e-3);
      }
    }
  });
});

describe('PLY header declares double-precision coordinates', () => {
  test('property double x/y/z — a float declaration tells conforming readers to quantise', () => {
    const header = toPly(makeCloud([0.5, 0.5, 0.25], [500000, 4100000, 100])).split('end_header')[0];
    expect(header).toContain('property double x');
    expect(header).toContain('property double y');
    expect(header).toContain('property double z');
    expect(header).not.toContain('property float x');
  });
});

describe('non-finite points are omitted and the omission is disclosed', () => {
  const nanCloud = (): PointCloud =>
    new PointCloud({
      positions: Float32Array.of(0, 0, 0, NaN, NaN, NaN),
      origin: [0, 0, 0],
      sourceFormat: 'xyz',
      name: 'test',
    });

  test('toXyz writes no NaN token and discloses the omission count', () => {
    const text = toXyz(nanCloud());
    expect(text).not.toContain('NaN');
    expect(text).toContain('# 1 point with non-finite coordinates - omitted');
    expect(text.trim().split('\n').filter((l) => !l.startsWith('#'))).toHaveLength(1);
  });

  test('toPly declares a vertex count consistent with the emitted rows', () => {
    const text = toPly(nanCloud());
    expect(text).not.toContain('NaN');
    expect(text).toContain('element vertex 1');
    expect(text).toContain('comment 1 point with non-finite coordinates - omitted');
    expect(text.split('end_header\n')[1].trim().split('\n')).toHaveLength(1);
  });

  test('toObj writes no NaN token and discloses the omission count', () => {
    const text = toObj(nanCloud());
    expect(text).not.toContain('NaN');
    expect(text).toContain('# 1 points');
    expect(text).toContain('# 1 point with non-finite coordinates - omitted');
    expect(text.split('\n').filter((l) => l.startsWith('v '))).toHaveLength(1);
  });
});

describe('exportCloud: resolved CRS drives lat/lon precision', () => {
  // A file that DECLARES projected while the user resolved it to geographic: the
  // coordinates are lat/lon and must print at 7 dp, not the projected 3 dp.
  const declaredProjectedLatLon = () =>
    makeRichCloud({ positions: [0.5, 0.5, 0.25], origin: [12.3456789, -34.1456789, 100], geographic: false });

  test('a resolved geographic flag overrides a projected declaration → 7 dp', () => {
    expect(exportCloud(declaredProjectedLatLon(), 'xyz', true).trim()).toBe('12.8456789 -33.6456789 100.250');
  });

  test('a resolved projected flag (false) does not resurrect a declared geographic → 3 dp', () => {
    const declaredGeographic = makeRichCloud({ positions: [0.5, 0.5, 0.25], origin: [500000, 4100000, 100], geographic: true });
    expect(exportCloud(declaredGeographic, 'xyz', false).trim()).toBe('500000.500 4100000.500 100.250');
  });

  test('no resolved flag falls back to the declared CRS (projected → 3 dp)', () => {
    expect(exportCloud(declaredProjectedLatLon(), 'xyz').trim()).toBe('12.846 -33.646 100.250');
  });
});

describe('PLY/OBJ/XYZ comment lines are ASCII', () => {
  // ASCII PLY's header is ASCII by spec, and OBJ/XYZ readers vary in what
  // encoding they assume for comments. The writer's own text uses ASCII
  // punctuation; a declared value from the source is folded.
  const cloud = (): PointCloud => {
    const c = new PointCloud({
      positions: Float32Array.of(0, 0, 0, NaN, NaN, NaN),
      intensity: Uint16Array.of(5, 6),
      normals: Float32Array.of(0, 0, 1, 0, 0, 1),
      origin: [0, 0, 0],
      sourceFormat: 'laz',
      name: 'tile',
      declaredPointCount: 10,
      loadStride: 2,
      pointReduction: 'voxel-centroids',
      metadata: {
        sourceMetadata: {
          standard: [{ name: 'license', value: 'CC BY 4.0 — Zürich © 2026' }],
          extensions: [],
        },
      } as unknown as PointCloud['metadata'],
    });
    c.attachDerivedClassification(Uint8Array.of(2, 2));
    return c;
  };
  const comments = (text: string, marker: string): string[] =>
    text.split('\n').filter((l) => l.startsWith(marker));

  test.each([
    ['PLY', () => comments(toPly(cloud()).split('end_header')[0]!, 'comment')],
    ['OBJ', () => comments(toObj(cloud()), '#')],
    ['XYZ', () => comments(toXyz(cloud()), '#')],
  ])('%s', (_f, lines) => {
    const out = lines();
    expect(out.some((l) => /SUBSET/.test(l))).toBe(true);
    expect(out.some((l) => /omitted/.test(l))).toBe(true);
    for (const l of out) expect(l, l).toMatch(/^[\x20-\x7e]*$/);
    // A declared value keeps its letters, folded to ASCII.
    expect(out.some((l) => l.includes('CC BY 4.0 - Zurich'))).toBe(true);
  });
});
