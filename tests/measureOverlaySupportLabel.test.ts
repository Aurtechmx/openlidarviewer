/**
 * The headline label drawn in the view carries the same short support grade
 * the Measure panel shows ("12.4 m · Unverified"). An ungraded record prints
 * no grade, a refused geographic figure still prints no number, and the label
 * budget and layout use the longer text.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import * as THREE from 'three/webgpu';
import type { Measurement, Vec3 } from '../src/render/measure/types';
import { GEOGRAPHIC_NOT_AVAILABLE } from '../src/render/measure/types';
import { gradeMeasurement, type MeasurementTrust } from '../src/render/measure/measurementTrust';
import { MAX_DRAWN_LABELS } from '../src/render/measure/labelLayout';
import type { OverlayLabel } from '../src/render/measure/MeasureOverlay';
import { installFakeDom } from './support/measurePanelDom';

beforeAll(() => installFakeDom({ ns: true }));

const POINTS: Vec3[] = [[0, 0, 0], [12.4, 0, 0]];
const VOID = { snappedToPoint: false, pointsWithinRadius: 0 };
const DENSE = { snappedToPoint: true, pointsWithinRadius: 50 };

function distance(trust: MeasurementTrust | undefined): Measurement {
  return { id: 'd', kind: 'distance', name: 'Distance 1', points: POINTS, ...(trust ? { trust } : {}) } as Measurement;
}

async function model(m: Measurement, geographic = false): Promise<OverlayLabel[]> {
  const { MeasureController } = await import('../src/render/measure/MeasureController');
  const measure = new MeasureController({
    onExit: () => {}, getPickRay: () => null, getPointAt: () => null,
  } as unknown as ConstructorParameters<typeof MeasureController>[0]);
  measure.setCrsKnown(true);
  if (geographic) measure.setGeographicCrs(true);
  measure.loadMeasurements([m]);
  return (measure as unknown as { _buildModel(): { labels: OverlayLabel[] } })._buildModel().labels;
}

/** Draw labels through the real overlay and return the drawn label strings. */
async function draw(labels: OverlayLabel[]): Promise<string[]> {
  const { MeasureOverlay } = await import('../src/render/measure/MeasureOverlay');
  const overlay = new MeasureOverlay();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
  camera.position.set(0, 0, 10);
  camera.updateMatrixWorld(true);
  overlay.render(
    { polygons: [], edges: [], vertices: [], labels },
    camera,
    { clientWidth: 800, clientHeight: 600 } as HTMLCanvasElement,
  );
  const kids = (overlay.element as unknown as { children: Array<{ tagName: string; getAttribute(n: string): string | null; textContent: string }> }).children;
  return kids
    .filter((k) => k.tagName === 'text' && !(k.getAttribute('class') ?? '').includes('olv-m-label-note'))
    .map((k) => k.textContent);
}

/** The overlay's width estimate for a primary label. */
function drawnWidth(text: string): number {
  return text.length * 7.6 + 14;
}

describe('support grade on the drawn measurement label', () => {
  it('an endpoint in empty space reads Unverified, as in the panel', async () => {
    const trust = gradeMeasurement({ vertices: [DENSE, VOID], crsKnown: true });
    expect(trust.caption.startsWith('Unverified')).toBe(true);
    const drawn = await draw(await model(distance(trust)));
    const head = drawn.find((t) => t.includes('Unverified'));
    expect(head).toMatch(/\d.* · Unverified$/);
  });

  it('a supported measurement reads Supported', async () => {
    const trust = gradeMeasurement({ vertices: [DENSE, DENSE], crsKnown: true });
    expect(trust.grade).toBe('green');
    const drawn = await draw(await model(distance(trust)));
    expect(drawn.filter((t) => t.endsWith(' · Supported'))).toHaveLength(1);
  });

  it('an ungraded older record prints no grade', async () => {
    const drawn = await draw(await model(distance(undefined)));
    expect(drawn.length).toBeGreaterThan(0);
    for (const t of drawn) expect(t).not.toMatch(/Supported|Caution|Unverified|Not graded/);
  });

  it('a refused geographic distance still shows no number', async () => {
    const trust = gradeMeasurement({ vertices: [DENSE, DENSE], crsKnown: true, geographicCrs: true });
    expect(trust.grade).toBe('red');
    const drawn = await draw(await model(distance(trust), true));
    expect(drawn).toHaveLength(1);
    expect(drawn[0]).not.toMatch(/\d/);
    expect(drawn[0].startsWith(GEOGRAPHIC_NOT_AVAILABLE)).toBe(true);
  });

  it('a crowded view stays within the label cap with the graded text', async () => {
    const trust = gradeMeasurement({ vertices: [DENSE, VOID], crsKnown: true });
    const head = (await model(distance(trust))).find((l) => l.primary)!;
    const labels: OverlayLabel[] = Array.from({ length: 1_000 }, (_, i) => ({
      ...head,
      anchor: [(i % 40) * 0.2 - 4, Math.floor(i / 40) * 0.3 - 4, 0] as Vec3,
    }));
    const drawn = await draw(labels);
    expect(drawn).toHaveLength(MAX_DRAWN_LABELS);
    expect(drawn.every((t) => t.endsWith(' · Unverified'))).toBe(true);
  });

  it('the non-overlap layout spaces labels by the graded text', async () => {
    const trust = gradeMeasurement({ vertices: [DENSE, VOID], crsKnown: true });
    const head = (await model(distance(trust))).find((l) => l.primary)!;
    // Two labels on one row, far enough apart for the bare figure and too
    // close for the figure with its grade: the layout must move one of them.
    const { MeasureOverlay } = await import('../src/render/measure/MeasureOverlay');
    const overlay = new MeasureOverlay();
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1000);
    camera.position.set(0, 0, 10);
    camera.updateMatrixWorld(true);
    const canvas = { clientWidth: 800, clientHeight: 600 } as HTMLCanvasElement;
    const a = overlay.project([0, 0, 0], camera, 800, 600);
    const unit = overlay.project([1, 0, 0], camera, 800, 600).x - a.x;
    const bare = drawnWidth(head.text);
    const graded = drawnWidth(`${head.text} · Unverified`);
    const gap = (bare + graded) / 2 / unit;
    overlay.render(
      { polygons: [], edges: [], vertices: [], labels: [{ ...head, anchor: [0, 0, 0] }, { ...head, anchor: [gap, 0, 0] }] },
      camera,
      canvas,
    );
    const kids = (overlay.element as unknown as { children: Array<{ tagName: string; getAttribute(n: string): string | null }> }).children;
    expect(kids.filter((k) => k.tagName === 'line' && k.getAttribute('class') === 'olv-m-leader')).toHaveLength(1);
  });
});
