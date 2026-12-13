/**
 * labFirstUse.test.ts — the first-use guide the three labs share: the
 * readiness rule, the Observatory's no-station row, and the copy each lab and
 * its Analyse home row show (purpose, stages, legend, how to read, method
 * details). Values and methods are untouched; these pin presentation only.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { installRecordingDom, type RecordingEl } from './helpers/recordingDom';
import { flowDtmOfCounted as dtmOf } from './helpers/flowFixtures';
import type { ProductId, ScanFacts } from '../src/process/ProcessPlan';
import type { CrsInfo } from '../src/io/crs';

beforeAll(() => {
  installRecordingDom();
  const g = globalThis as unknown as Record<string, unknown>;
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
});

const copy = await import('../src/process/labGuideCopy');
const { analysisRows } = await import('../src/process/analysisStatus');
const { renderFlowPulseLab, renderFlowPulseNeedsGround, runLabFlowPulse } = await import('../src/ui/fieldSimulation/flowPulseLab');
const { renderTerrainAccessRunCard, terrainAccessElevationReference, terrainAccessReadiness } = await import('../src/ui/fieldSimulation/terrainAccessLab');
const { renderObservatoryPanel } = await import('../src/ui/observatory/observatoryPanel');
const { runObservatoryOverCloud } = await import('../src/app/observatoryFromCloud');
const { wallAndGroundCloud } = await import('./helpers/observatoryPlanningFixtures');

const text = (n: HTMLElement): string => (n as unknown as RecordingEl).textContent;
const rec = (n: HTMLElement): RecordingEl => n as unknown as RecordingEl;

const metreCrs = { source: 'epsg', linearUnit: 'metre', linearUnitToMetres: 1, verticalDatum: 'NAVD88' } as unknown as CrsInfo;
const facts = {
  kind: 'static', coverage: 'full', crs: metreCrs, pointCount: 1_000_000,
  hasRgb: false, hasIntensity: false, hasGpsTime: false, hasReturnNumber: false, hasPointSourceId: false,
  classification: 'full', classificationProvenance: 'producer', groundClassified: true, hasBuildingClass: false,
} as ScanFacts;
const baseInput = (over: object = {}) => ({ facts, view: undefined, produced: new Set<ProductId>(), hasRange: false, hasFeatures: false, ...over });

describe('purpose lines', () => {
  it('are the agreed plain sentences', () => {
    expect(copy.LAB_PURPOSE['flow-pulse']).toBe('See which way water would run over the ground surface and which area drains to a point. Gives a rough peak flow for a rainfall you set.');
    expect(copy.LAB_PURPOSE['terrain-access']).toBe('Screen a possible route over the ground for a vehicle or walker you describe. Not a safety guarantee.');
    expect(copy.LAB_PURPOSE.observatory).toBe('Shows what each scanner setup saw and what stayed hidden behind objects.');
  });

  it('each lab has three to five numbered stages', () => {
    for (const stages of Object.values(copy.LAB_STAGES)) {
      expect(stages.length).toBeGreaterThanOrEqual(3);
      expect(stages.length).toBeLessThanOrEqual(5);
    }
  });
});

describe('readiness', () => {
  it('a missing ground surface blocks both labs, and units are not checked yet', () => {
    for (const lab of ['flow-pulse', 'terrain-access'] as const) {
      const items = copy.labReadiness(lab, false, false);
      expect(copy.firstBlocker(items)?.label).toBe('Ground surface (terrain run)');
      expect(items[1]!.note).toBe('Checked once the ground surface exists.');
    }
  });

  it('unknown units block Terrain Access but only withhold areas in Flow Pulse', () => {
    expect(copy.firstBlocker(copy.labReadiness('terrain-access', true, false))?.label).toBe('Units known');
    const flow = copy.labReadiness('flow-pulse', true, false);
    expect(copy.firstBlocker(flow)).toBeNull();
    expect(flow[1]!.met).toBe(false);
    expect(flow[1]!.note).toContain('areas are withheld');
  });

  it('everything met: no blocker', () => {
    expect(copy.firstBlocker(copy.labReadiness('terrain-access', true, true))).toBeNull();
  });

  it('Terrain Access reads units the way its runner does', () => {
    const dtm = { verticalUnitToMetres: 1 } as never;
    const scale = { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true };
    const ok = { dtm, scale, layerId: null, filename: null, verticalScaleResolved: true };
    expect(copy.firstBlocker(terrainAccessReadiness(ok))).toBeNull();
    expect(copy.firstBlocker(terrainAccessReadiness({ ...ok, scale: { ...scale, resolved: false } }))?.label).toBe('Units known');
    expect(copy.firstBlocker(terrainAccessReadiness({ ...ok, scale: { ...scale, isGeographic: true } }))?.label).toBe('Units known');
    expect(copy.firstBlocker(terrainAccessReadiness({ ...ok, dtm: { verticalUnitToMetres: null } as never }))?.label).toBe('Units known');
    expect(copy.firstBlocker(terrainAccessReadiness(null))?.label).toBe('Ground surface (terrain run)');
  });

  it('Terrain Access counts an absent or false vertical-scale statement as unresolved', () => {
    const dtm = { verticalUnitToMetres: 0.3048 } as never;
    const scale = { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true };
    const base = { dtm, scale, layerId: null, filename: null };
    expect(copy.firstBlocker(terrainAccessReadiness(base))?.label).toBe('Units known');
    expect(copy.firstBlocker(terrainAccessReadiness({ ...base, verticalScaleResolved: false }))?.label).toBe('Units known');
    expect(copy.firstBlocker(terrainAccessReadiness({ ...base, verticalScaleResolved: true }))).toBeNull();
    const ref = (v?: boolean) => terrainAccessElevationReference({ ...base, worldOriginZ: 10, verticalScaleResolved: v });
    expect(ref(undefined)).toMatchObject({ unitLabel: 'units', metresPerVerticalUnit: null });
    expect(ref(true)).toMatchObject({ unitLabel: 'ft', metresPerVerticalUnit: 0.3048 });
  });

  it('shows a grade in degrees next to its tangent', () => {
    expect(copy.tangentToDegrees(1)).toBe('45.0°');
    expect(copy.tangentToDegrees(0)).toBe('0.0°');
  });
});

describe('Observatory row', () => {
  const obs = (over: object) => analysisRows(baseInput(over)).find((r) => r.id === 'observatory')!;

  it('a scan with no declared stations is never Ready', () => {
    const r = obs({ hasStations: false });
    expect(r.status).toBe('blocked');
    expect(r.reason).toBe(copy.NEEDS_STATIONS);
    expect(r.reason).toBe('Needs scanner setups (station positions), for example from PTX files.');
  });

  it('declared stations, or no station fact, leave the row as before', () => {
    expect(obs({ hasStations: true })).toEqual(obs({}));
  });

  it('the panel refusal uses the same sentence', () => {
    const node = renderObservatoryPanel({ phase: 'committed', outcome: { status: 'ineligible', reason: 'no-stations' } }, { run: () => {}, onExport: () => {} });
    expect(text(node)).toContain(copy.NEEDS_STATIONS);
    expect(text(node)).toContain(copy.LAB_PURPOSE.observatory);
  });
});

describe('lab copy', () => {
  it('Flow Pulse with no ground surface: purpose, stages, checklist and the terrain run, no refusal dead end', () => {
    const node = renderFlowPulseNeedsGround(() => {});
    const t = text(node);
    expect(t).toContain(copy.LAB_PURPOSE['flow-pulse']);
    expect(t).toContain('1. Ground surface');
    expect(t).toContain('Ground surface (terrain run)');
    expect(t).toContain(copy.NEEDS_GROUND);
    expect(rec(node).find('olv-lab-fix')?.textContent).toBe('Run terrain analysis');
    // The notice's one bright step is the go pill, its mark a decoration.
    expect(rec(node).find('olv-lab-fix')!.className.split(' ')).toContain('olv-lt-go');
    expect(rec(node).find('olv-lab-fix')!.find('olv-lt-go-mark')!.getAttribute('aria-hidden')).toBe('true');
    expect(t).not.toContain('Retry');
  });

  it('Flow Pulse result keeps its method ID inside Method details', () => {
    const input = {
      result: { dtm: dtmOf([[3, 2, 1], [3, 2, 1]]), horizontalScaleResolved: true } as never,
      isGeographic: false, worldOriginY: null, resolvedUnitToMetres: 1, layerId: null, filename: null,
    };
    const card = rec(renderFlowPulseLab(runLabFlowPulse(input)));
    const details = card.find('olv-lab-method')!;
    expect(details.tagName).toBe('details');
    expect(details.textContent).toContain('Method details');
    expect(details.textContent).toContain('olv.simulation.terrain-flow.d8');
  });

  it('a Terrain Access refusal names the reason in plain text and keeps the code in Method details', () => {
    const card = rec(renderTerrainAccessRunCard({ ok: false, code: 'NO_DTM', reason: 'No terrain surface is available.' } as never));
    expect(card.find('olv-story-headline')!.textContent).toBe('Terrain Access did not run');
    expect(card.find('olv-lab-method')!.textContent).toContain('NO_DTM');
  });

  it('Observatory evidence pairs each code with a plain label, and moves IDs into Method details', () => {
    const outcome = runObservatoryOverCloud(wallAndGroundCloud('DECLARED'), {
      voxelEdge: 0.5, declaredStepBudget: 50_000_000, filename: null, metresPerUnit: null, buildTag: 'test', planning: { candidateCap: 6 },
    });
    const node = rec(renderObservatoryPanel({ phase: 'committed', outcome } as never, { run: () => {}, onExport: () => {} }));
    const counts = node.find('olv-observatory-state-counts')!.textContent;
    expect(counts).toContain('Shadowed: behind something the scanner hit');
    expect(counts).toMatch(/SHADOWED: \d+/);
    expect(node.textContent).toContain('How to read this');
    const method = node.find('olv-lab-method')!.textContent;
    expect(method).toContain('OB-EXP-01');
    expect(method).toContain('Digest:');
  });
});

describe('the ground row on an unusable terrain run', () => {
  it('reads not met, without blocking, and names the verdict and interpolated share', () => {
    const items = copy.labReadiness('flow-pulse', true, true, { verdict: 'Blocked', interpolatedPercent: 99 });
    expect(items[0]!.met).toBe(false);
    expect(items[0]!.blocking).toBe(false);
    // Same verdict text as the Flow Pulse banner, so the row and banner cannot give different causes.
    expect(items[0]!.note).toBe('Terrain verdict: Blocked; 99% of the ground surface is interpolated, not measured.');
    expect(copy.firstBlocker(items)).toBeNull();
  });

  it('names the partial basis as the cause when it alone holds the run at Preview', () => {
    // SL west: 247,843 of 991,369 points analysed, surface gate passed, 2% interpolated.
    const items = copy.labReadiness('flow-pulse', true, true, { verdict: 'Preview', interpolatedPercent: 2, partialBasis: true, heldByBasis: true });
    expect(items[0]!.note).toBe('Terrain verdict: Preview, only part of the scan was analysed; 2% of the ground surface is interpolated, not measured.');
  });

  it('adds the partial basis as a further fact when the surface sets the verdict', () => {
    const items = copy.labReadiness('flow-pulse', true, true, { verdict: 'Blocked', interpolatedPercent: 99, partialBasis: true });
    expect(items[0]!.note).toBe('Terrain verdict: Blocked; 99% of the ground surface is interpolated, not measured; also, only part of the scan was analysed.');
  });

  it('renders the ground row with the ! glyph, not a tick', async () => {
    const { readinessList } = await import('../src/ui/labGuide');
    const list = readinessList(copy.labReadiness('flow-pulse', true, true, { verdict: 'Preview', interpolatedPercent: 60 })) as unknown as RecordingEl;
    const ground = list.children[0] as RecordingEl;
    expect(ground.dataset.state).toBe('partial');
    expect((ground.children[0] as RecordingEl).textContent).toBe('!');
  });

  it('the Flow Pulse units note names the geographic refusal', () => {
    expect(copy.labReadiness('flow-pulse', true, false)[1]!.note).toContain('geographic degrees with no known latitude does not run');
  });

  it('the Flow Pulse units note says how to turn areas on', () => {
    expect(copy.labReadiness('flow-pulse', true, false)[1]!.note).toContain('Assign a coordinate system with known units to the scan, then run terrain analysis again.');
  });
});

describe('the status chip', () => {
  it('folds every caveat into one line, and shows the stricter of the lab and its home row', async () => {
    const { statusChip } = await import('../src/ui/labGuide');
    const { setLabPageStatus } = await import('../src/ui/labSurface');
    const chip = statusChip('flow-pulse');
    const banner = document.createElement('p');
    banner.textContent = 'Terrain run not usable: read this as illustration only.';
    chip.set({ tone: 'review', summary: 'Illustration only · 53% interpolated', lines: [banner] });
    const root = rec(chip.element);
    const badge = (): string => root.find('olv-ah-badge')!.textContent;
    const words = (): string => root.find('olv-lab-chip-text')!.textContent;
    expect(badge()).toBe('Review');
    expect(words()).toBe('Illustration only · 53% interpolated');
    // The caveat is folded, not dropped: it is inside the chip, word for word.
    expect(root.find('olv-lab-chip-body')!.textContent).toContain('read this as illustration only');
    // A stricter home row takes the badge and the words.
    setLabPageStatus('flow-pulse', { tone: 'blocked', badge: 'Blocked', reason: 'Terrain run: Not usable for terrain products as-is.' });
    expect(badge()).toBe('Blocked');
    expect(words()).toBe('Terrain run: Not usable for terrain products as-is.');
    // A milder one keeps the lab's own words and adds its reason inside.
    setLabPageStatus('flow-pulse', { tone: 'ready', badge: 'Ready', reason: 'Reads the DTM from the latest terrain run.' });
    expect(badge()).toBe('Review');
    expect(words()).toBe('Illustration only · 53% interpolated');
    expect(root.find('olv-lab-chip-reason')!.textContent).toBe('Reads the DTM from the latest terrain run.');
    chip.dispose();
    setLabPageStatus('flow-pulse', null);
  });
});
