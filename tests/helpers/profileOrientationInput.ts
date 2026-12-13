/**
 * profileOrientationInput.ts (test helper, not a suite): a styled profile
 * set's input with a plan strip, returns, marks and a full title block.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProfilePdfInput } from '../../src/render/measure/profilePdf';
import type { ProfileChartSample } from '../../src/render/measure/types';

const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));
const D = new Date('2026-01-01T00:00:00.000Z');

function samples(): ProfileChartSample[] {
  const out: ProfileChartSample[] = [];
  for (let i = 0; i <= 200; i++) {
    const missing = i > 80 && i < 90;
    out.push({ distance: i, height: missing ? Number.NaN : 100 + 0.3 * i + 4 * Math.sin(i / 17), count: missing ? 0 : 20 + (i % 5) });
  }
  return out;
}

function plan() {
  const cols = 60, rows = 40;
  const z = new Float32Array(cols * rows), coverage = new Uint8Array(cols * rows).fill(2);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) z[r * cols + c] = 100 + 0.3 * c * 5;
  const features = [110, 120, 130].map((v, i) => ({ value: v, isIndex: i % 2 === 0, grade: 'solid' as const, meanConfidence: 90, closed: false, coordinates: [[(v - 100) / 1.5, 0], [(v - 100) / 1.5, 200]] as Array<[number, number]> }));
  return {
    relief: { cols, rows, cellSize: 5, originX: 0, originY: 0, z, coverage },
    a: [0, 100] as [number, number], b: [200, 100] as [number, number], unitToMetres: 1,
    contours: { features, crs: null, verticalDatum: null, intervalM: 10, contourStyle: 'smooth', bbox: { minX: 0, minY: 0, maxX: 200, maxY: 200 }, interpolatedFraction: 0, coverageMode: 'full', warnings: [] } as never,
  };
}

function returns() {
  const n = 2000, ch = new Float32Array(n), h = new Float64Array(n), g = new Uint8Array(n);
  for (let i = 0; i < n; i++) { const d = (i * 37) % 200; ch[i] = d; h[i] = 100 + 0.3 * d + 4 * Math.sin(d / 17) + (i % 4 === 0 ? 2 : 0); g[i] = i % 4 === 0 ? 0 : 1; }
  return { count: n, chainageM: ch, heightM: h, ground: g };
}

export function profileInput(over: Partial<ProfilePdfInput> = {}): ProfilePdfInput {
  return {
    name: 'Profile A - B', project: 'North access road, culvert crossing and drainage review', samples: samples(), generatedAt: D,
    crs: 'WGS 84 / UTM zone 12N', verticalDatum: 'NAVD88', corridorWidthM: 2, groundPercentile: 25, loadFont, style: 'light',
    extras: { returns: returns(), plan: plan(), indexCrossings: [{ chainage: 30, height: 110 }, { chainage: 95, height: 130 }] },
    deliverable: {
      company: 'A. Person and Sons Surveying', preparedBy: 'A. Person', checkedBy: 'B. Checker', approvedBy: 'C. Approver', client: 'County roads department',
      location: 'Mile 12, north access road', date: '2026-01-01', drawingNo: 'PR-0042', revision: 'B', status: 'review',
      notes: 'Ground under the culvert was not reached. Heights near the inlet are from the corridor edge.',
      marks: [{ chainage: 40, text: 'Culvert inlet' }, { chainage: 150, text: 'Fence' }],
    },
    ...over,
  } as ProfilePdfInput;
}

