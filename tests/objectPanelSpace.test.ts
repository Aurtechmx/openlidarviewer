/**
 * objectPanelSpace.test.ts
 *
 * The unified non-terrain panel renders the INTERIOR room report for an
 * interior scan and the OBJECT report for an object scan. The test runs in the
 * node environment (no DOM), so it drives `ObjectPanel` through a minimal
 * recording DOM stub — the same stub-the-slice approach used elsewhere — and
 * asserts on the gathered text rather than pixels.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl } from './support/objectPanelDom';

/** A tiny fake element supporting only the surface ObjectPanel touches. */

/** Depth-first flatten of a FakeEl tree (self included). */
function flatten(root: FakeEl, acc: FakeEl[] = []): FakeEl[] {
  acc.push(root);
  for (const c of root.children) flatten(c, acc);
  return acc;
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
});

describe('ObjectPanel: space / object routing', () => {
  function room(W = 14, D = 29, H = 5, step = 0.5): Float32Array {
    const t: number[] = [];
    const push = (x: number, y: number, z: number): void => { t.push(x, y, z); };
    for (let x = 0; x <= W; x += step)
      for (let y = 0; y <= D; y += step) { push(x, y, 0); push(x, y, H); }
    for (let z = 0; z <= H; z += step)
      for (let x = 0; x <= W; x += step) { push(x, 0, z); push(x, D, z); }
    for (let z = 0; z <= H; z += step)
      for (let y = 0; y <= D; y += step) { push(0, y, z); push(W, y, z); }
    return Float32Array.from(t);
  }

  it('separates height along scan up from perpendicular plane spacing', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const space = spaceMetrics(room(), { upAxis: 'z', spaceKind: 'interior', unitKnown: true });
    const panel = new ObjectPanel();
    panel.showSpace({ ...space, ceilingHeightM: 3.0115, indoorPlanePair: {
      method: 'parallel-planes-v1', separationM: 3, upAxisHeightM: 3.0115, tiltDeg: 5,
      residualRmsM: 0.003, supportFraction: 0.8, histogramHeightM: 2.62,
    } }, null);
    const text = (panel.element as unknown as FakeEl).textContent;
    for (const s of ['3.01 m', 'Perpendicular spacing', '3.00 m', '5.0°', '80% · 3.0 mm RMS']) expect(text).toContain(s);
  });

  it('renders the interior room fields when spaceKind is interior', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const { classifyScanShape } = await import('../src/terrain/scanShape');

    const pos = room();
    const shape = classifyScanShape(pos);
    expect(shape.spaceKind).toBe('interior');
    const space = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior' });

    const panel = new ObjectPanel();
    panel.showSpace(space, shape);
    const text = (panel.element as unknown as FakeEl).textContent;
    for (const field of [
      'Space scan', 'Dimensions (L×W×H)', 'Footprint area', 'Ceiling height',
      'Enclosed volume', 'Storeys', 'Planes', 'Walls', 'Capture quality',
      'Based on the points loaded in the viewer',
    ]) {
      expect(text).toContain(field);
    }
  });

  it('does not print interior dimensions as metres when the linear unit is unverified', async () => {
    // The OBJECT path already switches to source-unit formatting on an
    // unverified scale; the SPACE path did not. It measured the file's own
    // coordinates and printed "10.0 m (32.8 ft)" beside a caveat saying the
    // units were unverified. A reader takes the number over the note, and the
    // foot conversion made the metre claim look doubly established.
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const { classifyScanShape } = await import('../src/terrain/scanShape');

    const pos = room();
    const shape = classifyScanShape(pos);
    const unverified = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior', unitKnown: false });
    expect(unverified.linearUnit.known, 'the fixture must have an UNVERIFIED unit').toBe(false);

    const panel = new ObjectPanel();
    panel.showSpace(unverified, shape);
    const text = flatten(panel.element as unknown as FakeEl).map((e) => e.textContent).join(' | ');
    expect(text, 'an unverified interior scan still reported metres').not.toMatch(/[\d.] m\b/);
    expect(text, 'an unverified interior scan still converted to feet').not.toMatch(/[\d.] ft\b/);
    expect(text).toMatch(/source units/);

    // A KNOWN unit still reports metres, so the refusal is not vacuous.
    const verified = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior', unitKnown: true, unitToMetres: 1 });
    expect(verified.linearUnit.known).toBe(true);
    const metric = new ObjectPanel();
    metric.showSpace(verified, shape);
    const metricText = flatten(metric.element as unknown as FakeEl).map((e) => e.textContent).join(' | ');
    expect(metricText).toMatch(/[\d.] m\b/);
  });

  it('surfaces a "Preliminary: partial stream" caveat for a resident-only space', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const { classifyScanShape } = await import('../src/terrain/scanShape');
    const pos = room();
    const shape = classifyScanShape(pos);
    const space = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior', residentOnly: true });
    const panel = new ObjectPanel();
    panel.showSpace(space, shape);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain('Preliminary:');
    expect(text).toContain('will change as more loads');
  });

  function cubeShell(): Float32Array {
    const cube: number[] = [];
    for (let u = 0; u <= 4; u += 0.5)
      for (let w = 0; w <= 4; w += 0.5) {
        cube.push(u, w, 0, u, w, 4, u, 0, w, u, 4, w, 0, u, w, 4, u, w);
      }
    return Float32Array.from(cube);
  }

  it('renders the object fields when showing an object', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { objectMetrics } = await import('../src/terrain/objectMetrics');

    const panel = new ObjectPanel();
    panel.showObject(objectMetrics(cubeShell()), null, null);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain('Object scan');
    expect(text).toContain('Dimensions (oriented)');
    expect(text).toContain('Envelope volume');
  });

  it('object report reaches interior parity: m+ft, largest dim, surface, quality', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { objectMetrics } = await import('../src/terrain/objectMetrics');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');

    const pos = cubeShell();
    // A DECLARED metre CRS: the metric render is only honest when the unit
    // authority actually resolved a linear unit.
    const space = spaceMetrics(pos, {
      upAxis: 'z', spaceKind: 'object', hasRgb: true, unitToMetres: 1, unitKnown: true,
    });

    const panel = new ObjectPanel();
    panel.showObject(objectMetrics(pos), space, null);
    const text = (panel.element as unknown as FakeEl).textContent;
    for (const field of [
      'Object scan',
      'Dimensions (oriented)',
      'Largest dimension',
      'Envelope volume',
      'ft³',           // envelope volume shows feet³ alongside metres³
      'Bounding surface area',
      'ft²',           // surface area shows feet² alongside metres²
      'ft)',           // largest dimension shows feet alongside metres
      'Capture quality',
      'Density',
      'Colour (RGB)',
    ]) {
      expect(text).toContain(field);
    }
  });

  // The dead-panel fix: when detection reads the scan as interior/object the
  // host passes a disabled-with-reason map for the Terrain segment. The
  // ObjectPanel must carry it through every body rebuild (showSpace/showObject
  // re-render the control), keep the visible reason line, and keep the
  // "Run terrain contours anyway" escape hatch functional.
  it('keeps the Treat-as Terrain segment disabled (with reason) across a re-render', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const { classifyScanShape } = await import('../src/terrain/scanShape');

    const REASON =
      "This scan reads as an interior: terrain analysis would be misleading. " +
      "Use 'Run terrain contours anyway' to override.";
    const pos = room();
    const shape = classifyScanShape(pos);
    const space = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior' });

    const panel = new ObjectPanel();
    panel.setScanType('auto', 'interior', { terrain: REASON });
    panel.showSpace(space, shape); // body rebuild — the disabled state must survive

    const root = panel.element as unknown as FakeEl;
    const all = flatten(root);
    const pill = (v: string) =>
      all.find((e) => e.className.includes('olv-scan-type-opt') && e.dataset.value === v)!;

    // Terrain: disabled + the reason as its title (the codebase pattern).
    expect(pill('terrain').disabled).toBe(true);
    expect(pill('terrain').title).toBe(REASON);
    // The other three routes stay clickable.
    for (const v of ['object', 'interior', 'auto']) expect(pill(v).disabled).toBe(false);
    // The visible reason line rides in the rendered panel text.
    expect(root.textContent).toContain("Use 'Run terrain contours anyway' to override");
    // The explicit escape hatch is still rendered.
    expect(all.some((e) => e.className.includes('olv-object-run-anyway'))).toBe(true);
  });

  // FIX 2: the secondary caveats collapse into ONE <details> disclosure
  // (collapsed by default), with the single decision-critical "not a certified
  // survey" line kept visible above it. Nothing is removed — every caveat
  // string stays in the DOM (the collapsed <details> content), so selectors
  // and AT users still reach them.
  it('collapses the secondary caveats into one disclosure, lead kept visible', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const { classifyScanShape } = await import('../src/terrain/scanShape');

    const pos = room();
    const shape = classifyScanShape(pos);
    const space = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior' });

    const panel = new ObjectPanel();
    panel.showSpace(space, shape);
    const root = panel.element as unknown as FakeEl;
    const all = flatten(root);

    // Exactly ONE collapsible caveat disclosure, with a "details"/"summary".
    const details = all.filter((e) => e.tagName === 'details' && e.className.includes('olv-object-caveats'));
    expect(details).toHaveLength(1);
    const summary = all.find((e) => e.className.includes('olv-object-caveats-summary'));
    expect(summary).toBeDefined();
    expect(summary!.textContent).toMatch(/About these figures/);

    // The decision-critical honesty line stays a VISIBLE lead note (not tucked
    // inside the disclosure).
    const lead = all.find((e) => e.className.includes('is-lead'));
    expect(lead).toBeDefined();
    expect(lead!.textContent).toMatch(/not a certified survey/i);

    // Every secondary caveat is still present in the DOM (collapsed, not gone).
    expect(root.textContent).toContain('Based on the points loaded in the viewer');
    expect(root.textContent).toMatch(/pragmatic estimates, not a certified survey/);
  });

  it('shows that a second surface is close above the lowest one, beside the unit line', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const { classifyScanShape } = await import('../src/terrain/scanShape');
    const pos = room();
    const shape = classifyScanShape(pos);
    const space = spaceMetrics(pos, { upAxis: shape.up, spaceKind: 'interior', unitKnown: false });
    const close = 'Another broad surface lies a short way above the lowest one.';
    const leads = (reasons: readonly string[]): string[] => {
      const panel = new ObjectPanel();
      panel.showSpace({ ...space, reasons }, shape);
      return flatten(panel.element as unknown as FakeEl).filter((e) => e.className.includes('is-lead')).map((e) => e.textContent);
    };
    expect(leads(space.reasons)).toHaveLength(1);
    expect(leads([...space.reasons, close])).toEqual([expect.stringMatching(/^Coordinate units are unverified/), close]);
  });

  it('promotes the unverified-unit caveat to the VISIBLE lead (unknown-unit CRS)', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const { classifyScanShape } = await import('../src/terrain/scanShape');

    const pos = room();
    const shape = classifyScanShape(pos);
    // Unknown-unit CRS: display factor 1, but the scale is NOT confirmed metres.
    const space = spaceMetrics(pos, {
      upAxis: shape.up,
      spaceKind: 'interior',
      unitToMetres: 1,
      unitKnown: false,
    });

    const panel = new ObjectPanel();
    panel.showSpace(space, shape);
    const root = panel.element as unknown as FakeEl;
    const all = flatten(root);

    // The unit caveat is the visible lead — not folded behind the disclosure —
    // so the metre figures are never presented as a confirmed metric claim.
    const lead = all.find((e) => e.className.includes('is-lead'));
    expect(lead).toBeDefined();
    expect(lead!.textContent).toMatch(/^Coordinate units are unverified/);
    expect(lead!.textContent).toMatch(/Confirm the source CRS/);
  });

  it('the empty interior state still offers the Treat-as control and the hatch', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const panel = new ObjectPanel();
    // The graceful-recovery path: a forced non-terrain route with no metrics
    // available must render an alive panel, never a torn-down one.
    panel.showSpace(null, null);
    const root = panel.element as unknown as FakeEl;
    const all = flatten(root);
    expect(root.textContent).toContain('No space measurements yet');
    expect(all.filter((e) => e.className.includes('olv-scan-type-opt'))).toHaveLength(4);
    expect(all.some((e) => e.className.includes('olv-object-run-anyway'))).toBe(true);
  });
});

// ── Angular coverage is a shape signature, not a capture defect ─────────────
// The panel warned "Parts of the surface (often the underside / occluded sides)
// were not captured." below 65%. The statistic is angular coverage about the
// centroid, which a concave, elongated, open or anisotropically sampled object
// depresses just as readily as occlusion does. It cannot separate those causes,
// so no capture conclusion is drawn from it at any value.
describe('ObjectPanel - angular coverage draws no capture conclusion', () => {
  const CAPTURE_CLAIM = /were not captured|underside|occluded/i;

  /** Hand-built metrics: the gate is about labels, never the computation. */
  function box(L: number, W: number, H: number, coveragePct: number): {
    pointCount: number;
    obb: { lengthM: number; widthM: number; heightM: number };
    aabb: { lengthM: number; widthM: number; heightM: number };
    longestDimensionM: number;
    envelopeVolumeM3: number;
    surfaceAreaM2: number;
    medianSpacingM: number;
    completenessPct: number;
  } {
    return {
      pointCount: 59_029,
      obb: { lengthM: L, widthM: W, heightM: H },
      aabb: { lengthM: L, widthM: W, heightM: H },
      longestDimensionM: L,
      envelopeVolumeM3: L * W * H,
      surfaceAreaM2: 2 * (L * W + L * H + W * H),
      medianSpacingM: 0.42,
      completenessPct: coveragePct,
    };
  }

  async function render(L: number, W: number, H: number, pct: number): Promise<string> {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const panel = new ObjectPanel();
    panel.showObject(box(L, W, H, pct), null, null);
    const root = panel.element as unknown as FakeEl;
    const titles = flatten(root).map((e) => e.title).filter(Boolean).join(' ');
    return `${root.textContent} ${titles}`;
  }

  it('a low-coverage sheet draws no missing-capture conclusion', async () => {
    // The field case: a 1270 x 977 x 268 m terrain tile reporting 56%.
    expect(await render(1270.87, 977.35, 268.22, 56)).not.toMatch(CAPTURE_CLAIM);
  });

  it('a low-coverage compact object draws no missing-capture conclusion', async () => {
    expect(await render(1.2, 1.1, 0.9, 41)).not.toMatch(CAPTURE_CLAIM);
  });

  it('a high-coverage object makes no completeness claim either', async () => {
    expect(await render(1.2, 1.1, 0.9, 88)).not.toMatch(/completeness/i);
  });

  it('every case shows the angular coverage label and its basis', async () => {
    const { ANGULAR_COVERAGE_LABEL, ANGULAR_COVERAGE_HINT } =
      await import('../src/terrain/objectMetrics');
    for (const pct of [41, 56, 88]) {
      const text = await render(1.2, 1.1, 0.9, pct);
      expect(text).toContain(ANGULAR_COVERAGE_LABEL);
      expect(text).toContain(ANGULAR_COVERAGE_HINT);
    }
  });
});

// ── One name for the two point populations ─────────────────────────────────
// The report says "measured / loaded"; the panel still said "used / source",
// and "source" invited the reader to treat a display sample as the whole file.
describe('ObjectPanel - point populations are named as the report names them', () => {
  function room2(W = 14, D = 29, H = 5, step = 0.5): Float32Array {
    const t: number[] = [];
    const push = (x: number, y: number, z: number): void => { t.push(x, y, z); };
    for (let x = 0; x <= W; x += step)
      for (let y = 0; y <= D; y += step) { push(x, y, 0); push(x, y, H); }
    for (let z = 0; z <= H; z += step)
      for (let x = 0; x <= W; x += step) { push(x, 0, z); push(x, D, z); }
    for (let z = 0; z <= H; z += step)
      for (let y = 0; y <= D; y += step) { push(0, y, z); push(W, y, z); }
    return Float32Array.from(t);
  }

  it('uses the report label verbatim and never calls the loaded sample "source"', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const { spaceMetrics } = await import('../src/terrain/spaceMetrics');
    const { classifyScanShape } = await import('../src/terrain/scanShape');
    const { buildSpaceReportContent } = await import(
      '../src/terrain/space/spaceReportLayout'
    );
    const pos = room2();
    const shape = classifyScanShape(pos);
    const space = spaceMetrics(pos, {
      upAxis: shape.up, spaceKind: 'interior', sourcePointCount: 1_888_921,
    });
    const reportLabel = buildSpaceReportContent({ space, name: 'Populations' })
      .sections.flatMap((s) => s.rows)
      .find((r) => r.label.startsWith('Points'))!.label;

    const panel = new ObjectPanel();
    panel.showSpace(space, shape);
    const text = (panel.element as unknown as FakeEl).textContent;
    expect(text).toContain(reportLabel);
    expect(text).toMatch(/measured/i);
    expect(text).not.toContain('Points (used');
  });

  it('the escape hatch leads the panel, ahead of the scan title', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    // It used to sit at the foot of the panel, below the measurements, the
    // caveats, the export row and the "Treat as" selector. A ground scan routed
    // to the object path had its recovery furthest from the eye.
    const panel = new ObjectPanel({});
    const root = panel.element as unknown as FakeEl;
    const first = root.children[0] as FakeEl;
    expect(first.className).toContain('olv-object-run-anyway');
    expect(first.tagName.toLowerCase()).toBe('button');
    const titleIndex = root.children.findIndex((c) => (c as FakeEl).className.includes('olv-panel-head'));
    expect(titleIndex).toBeGreaterThan(0);
  });
});
