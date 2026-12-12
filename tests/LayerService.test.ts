/**
 * tests/LayerService.test.ts
 *
 * Characterizes the LayerService extracted from main.ts in v0.6: it must map
 * loaded clouds to layer records, resolve effective visibility (explicit intent
 * + solo) onto the viewer, and surface CRS flags / compare-availability / the
 * compass — all reading and writing the shared AppContext. Behaviour must match
 * what the old free functions did.
 */

import { describe, it, expect } from 'vitest';
import { createLayerService } from '../src/app/LayerService';
import { resolvedFromCrsInfo, unknownCrs } from '../src/geo/CoordinateTypes';
import { createAppContext } from '../src/app/appContext';
import { createProjectFrameService } from '../src/app/projectFrame';
import type { Viewer } from '../src/render/Viewer';
import type { Inspector } from '../src/ui/Inspector';

interface FakeCrs {
  epsg?: number;
  /** Real resolved CRSs always carry this; the precision gate needs it. */
  linearUnitToMetres?: number;
  /**
   * Metres per VERTICAL unit. `null` means the fixture deliberately leaves it
   * undeclared (the gate must refuse); leaving it off lets `setup` default it.
   */
  verticalUnitToMetres?: number | null;
  name?: string;
  verticalDatum?: string | null;
  isGeographic?: boolean;
}
interface FakeCloud {
  name?: string;
  pointCount?: number;
  metadata?: { crs?: FakeCrs | null } | null;
  /** The cloud's `floor(min)` recentre origin, when it is georeferenced. */
  origin?: readonly [number, number, number];
  /** The origin the FILE declared — fixed, whatever the frame does to `origin`. */
  sourceOrigin?: readonly [number, number, number];
  /**
   * Float32 step a mount would land on; fixtures are close together, so 0.
   * A bare number sets BOTH axes; the object form separates them, because
   * horizontal and vertical are judged through different CRS units.
   */
  rebaseQuantum?: number | { horizontal: number; vertical: number };
}

function setup(
  clouds: Record<string, FakeCloud>,
  locked: Set<string> = new Set(),
  // These specs describe what mounting DOES, so they exercise it explicitly.
  // The shipped default is off in v0.6.0; `mount disabled` below pins
  // that side, so neither state is left unverified.
  multiLayerMount = true,
  onVisibilityApplied?: () => void,
) {
  // A freshly loaded cloud's source origin IS its origin — the constructor
  // copies it. Defaulting here (as a COPY, so the rebase cannot reach it)
  // keeps every fixture honest about the real object's shape.
  for (const c of Object.values(clouds)) {
    if (c.origin && !c.sourceOrigin) c.sourceOrigin = [c.origin[0], c.origin[1], c.origin[2]];
    // A resolved projected CRS always states its linear unit — the resolver
    // defaults it to metre. Fixtures must carry it too, or they would be
    // testing the "unit unknown" refusal rather than the case they describe.
    const crs = c.metadata?.crs;
    if (crs && !crs.isGeographic && crs.linearUnitToMetres === undefined) {
      crs.linearUnitToMetres = 1;
    }
    // Same reasoning for the vertical unit: a fixture that says nothing would
    // be testing the "vertical unit unknown" refusal instead of its own case.
    // `null` is how a fixture asks for that refusal on purpose.
    if (crs && !crs.isGeographic && crs.verticalUnitToMetres === undefined) {
      crs.verticalUnitToMetres = crs.linearUnitToMetres;
    }
  }
  const context = createAppContext();
  const visibleCalls: Array<[string, boolean]> = [];
  const soloCalls: Array<string | null> = [];
  const intensityCalls: unknown[] = [];
  const crsFlagCalls: Array<{ ids: string[]; summary: unknown }> = [];
  const compareCalls: boolean[] = [];
  const choiceCalls: string[][] = [];
  let compassRefreshes = 0;

  const rebaseCalls = new Map<string, readonly [number, number, number]>();
  const restoreCalls: string[] = [];
  const placements = new Set<string>();
  const healthCalls: Array<{ n: number; report: unknown }> = [];
  const compatCalls = new Map<string, string>();
  const mountCalls = new Map<string, boolean>();
  const unmountedCalls: string[][] = [];
  const viewer = {
    clouds: () => Object.keys(clouds),
    getCloud: (id: string) => {
      const c = clouds[id];
      if (!c) return null;
      // The real PointCloud exposes this; a mount consults it before moving
      // geometry. Tiny fixtures sit close together, so it is effectively zero.
      const q = c.rebaseQuantum ?? 0;
      const quantum = typeof q === 'number' ? { horizontal: q, vertical: q } : q;
      return { ...c, rebaseQuantum: () => quantum };
    },
    isCloudLocked: (id: string) => locked.has(id),
    setCloudVisible: (id: string, on: boolean) => {
      visibleCalls.push([id, on]);
    },
    // Mounting is a Float64 placement now (float64-transform.md): the mock
    // translates each call back into the observable these specs were written
    // against — the origin the layer EFFECTIVELY sits on (sourceOrigin −
    // sourceToProject), which the new mechanism genuinely preserves. The live
    // origin never moves, so there is nothing to mirror; a cleared placement
    // records a restore only when one existed, matching the real no-op.
    setLayerPlacement: (
      id: string,
      placement: {
        sourceOrigin: readonly [number, number, number];
        sourceToProject: readonly [number, number, number];
      } | null,
    ) => {
      if (placement) {
        placements.add(id);
        rebaseCalls.set(id, [
          placement.sourceOrigin[0] - placement.sourceToProject[0],
          placement.sourceOrigin[1] - placement.sourceToProject[1],
          placement.sourceOrigin[2] - placement.sourceToProject[2],
        ]);
      } else if (placements.has(id)) {
        placements.delete(id);
        restoreCalls.push(id);
      }
    },
    setCloudCompatibility: (id: string, c: string) => {
      compatCalls.set(id, c);
    },
    setCloudMounted: (id: string, m: boolean) => {
      mountCalls.set(id, m);
    },
    // Project-shared elevation scale — the mount refresh re-runs these; the
    // mock only needs them to exist (no rendering in a unit test).
    refreshProjectSharedElevation: () => {},
    projectSharedElevationRange: () => null,
    projectSharedElevation: false,
    // Reads the visible set the last setCloudVisible calls left behind.
    intensityExtent: () => {
      const shown = new Map(visibleCalls);
      const n = Object.keys(clouds).filter((id) => shown.get(id) !== false).length;
      return n > 0 ? { min: 0, max: 255, layers: n } : null;
    },
  } as unknown as Viewer;

  const inspector = {
    setIntensityExtent: (e: unknown) => {
      intensityCalls.push(e);
    },
    setLayerSolo: (s: string | null) => {
      soloCalls.push(s);
    },
    setLayerCrsFlags: (ids: Set<string>, summary: unknown, _c?: unknown, unmounted?: ReadonlySet<string>) => {
      crsFlagCalls.push({ ids: [...ids], summary });
      unmountedCalls.push([...(unmounted ?? [])].sort());
    },
    setLayerHealth: (layers: unknown[], report: unknown) => {
      healthCalls.push({ n: layers.length, report });
    },
    setCompareChoices: (c: readonly { id: string; name: string }[]) => {
      choiceCalls.push(c.map((x) => `${x.id}:${x.name}`));
    },
    setLayerCompareAvailable: (b: boolean) => {
      compareCalls.push(b);
    },
    setProjectSharedElevationAvailable: () => {},
  } as unknown as Inspector;

  const projectFrame = createProjectFrameService(context);

  const service = createLayerService({
    getViewer: () => viewer,
    getInspector: () => inspector,
    context,
    refreshCompass: () => {
      compassRefreshes += 1;
    },
    projectFrame,
    multiLayerMount,
    onVisibilityApplied,
    resolveCrs: (_name, detected) =>
      resolvedFromCrsInfo(detected ?? undefined, 'las-vlr') ?? unknownCrs(),
  });

  return {
    service,
    context,
    projectFrame,
    rebaseCalls,
    restoreCalls,
    compatCalls,
    mountCalls,
    unmountedCalls,
    visibleCalls,
    soloCalls,
    intensityCalls,
    crsFlagCalls,
    compareCalls,
    choiceCalls,
    compassRefreshes: () => compassRefreshes,
  };
}

const twoClouds = {
  a: { name: 'A', pointCount: 10, metadata: { crs: { epsg: 32613, name: 'UTM13N' } } },
  b: { name: 'B', pointCount: 20, metadata: { crs: { epsg: 32613, name: 'UTM13N' } } },
};

describe('LayerService — buildLayerInfos', () => {
  it('maps each cloud, defaulting visibility to true and reflecting lock state', () => {
    const { service } = setup(twoClouds, new Set(['b']));
    const infos = service.buildLayerInfos();
    expect(infos.map((i) => i.id)).toEqual(['a', 'b']);
    expect(infos[0]).toMatchObject({ name: 'A', pointCount: 10, visible: true, locked: false });
    expect(infos[1]).toMatchObject({ locked: true, epsg: 32613, crsName: 'UTM13N' });
  });

  it('reflects the context visibility intent', () => {
    const { service, context } = setup(twoClouds);
    context.layers.visible.set('a', false);
    expect(service.buildLayerInfos()[0].visible).toBe(false);
  });
});

describe('LayerService — applyVisibility / setVisible / toggleSolo', () => {
  it('re-seeds the scene-wide intensity range after every visibility change', () => {
    const { service, intensityCalls } = setup(twoClouds);
    service.setVisible('a', false);
    expect(intensityCalls.at(-1)).toEqual({ min: 0, max: 255, layers: 1 });
    service.toggleSolo('b');
    service.toggleSolo('b');
    service.setVisible('a', true);
    expect(intensityCalls.at(-1)).toEqual({ min: 0, max: 255, layers: 2 });
    service.soloOnly('a');
    expect(intensityCalls.at(-1)).toEqual({ min: 0, max: 255, layers: 1 });
  });

  it('leaves a stream-only scene to its own intensity seed', () => {
    const { service, intensityCalls } = setup({});
    service.applyVisibility();
    service.refreshIntensityExtent();
    expect(intensityCalls).toEqual([]);
  });

  it('with no solo, pushes each layer intent to the viewer and clears solo on the Inspector', () => {
    const { service, visibleCalls, soloCalls } = setup(twoClouds);
    service.applyVisibility();
    expect(visibleCalls).toEqual([
      ['a', true],
      ['b', true],
    ]);
    expect(soloCalls.at(-1)).toBeNull();
  });

  it('setVisible records intent on the context and re-applies', () => {
    const { service, context, visibleCalls } = setup(twoClouds);
    service.setVisible('a', false);
    expect(context.layers.visible.get('a')).toBe(false);
    expect(visibleCalls).toContainEqual(['a', false]);
    expect(visibleCalls).toContainEqual(['b', true]);
  });

  it('tells the host after the viewer holds the new visibility, for every way a layer is shown or hidden', () => {
    const seen: Array<Array<[string, boolean]>> = [];
    const { service, visibleCalls } = setup(twoClouds, new Set(), true, () => seen.push(visibleCalls.slice(-2)));
    service.setVisible('b', false);
    expect(seen.at(-1)).toEqual([['a', true], ['b', false]]);
    service.toggleSolo('b');
    expect(seen.at(-1)).toEqual([['a', false], ['b', true]]);
    service.soloOnly('a');
    expect(seen.at(-1)).toEqual([['a', true], ['b', false]]);
    service.applyVisibility();
    expect(seen).toHaveLength(4);
  });

  it('toggleSolo isolates a layer, then clears it when toggled again', () => {
    const { service, context, visibleCalls, soloCalls } = setup(twoClouds);
    service.toggleSolo('a');
    expect(context.layers.solo).toBe('a');
    expect(soloCalls.at(-1)).toBe('a');
    // Only the soloed layer stays visible.
    expect(visibleCalls).toContainEqual(['a', true]);
    expect(visibleCalls).toContainEqual(['b', false]);

    visibleCalls.length = 0;
    service.toggleSolo('a');
    expect(context.layers.solo).toBeNull();
    expect(visibleCalls).toEqual([
      ['a', true],
      ['b', true],
    ]);
  });
});

describe('LayerService — refreshCrsFlags', () => {
  it('marks compare available only with two or more layers and refreshes the compass', () => {
    const two = setup(twoClouds);
    two.service.refreshCrsFlags();
    expect(two.compareCalls.at(-1)).toBe(true);
    expect(two.crsFlagCalls).toHaveLength(1);
    expect(two.compassRefreshes()).toBe(1);

    const one = setup({ a: twoClouds.a });
    one.service.refreshCrsFlags();
    expect(one.compareCalls.at(-1)).toBe(false);
  });

  it('keeps compare available with three layers and lists all three as choices', () => {
    const three = setup({ ...twoClouds, c: { ...twoClouds.a, name: 'C' } });
    three.service.refreshCrsFlags();
    expect(three.compareCalls.at(-1)).toBe(true);
    expect(three.choiceCalls.at(-1)).toEqual(['a:A', 'b:B', 'c:C']);
  });
});


/**
 * The project frame is seeded HERE, from the same layer-set reconciliation that
 * refreshes the CRS flags, rather than from the add/remove call sites in
 * main.ts. These pin that wiring: without it the frame stays null forever and
 * the shared-frame work is dead code — which is exactly what it was before.
 */
describe('LayerService seeds the shared project frame', () => {
  const utm = { epsg: 32612 };

  it('anchors the frame at the lowest origin across the loaded layers', () => {
    const t = setup({
      east: { origin: [501_000, 4_500_000, 120], metadata: { crs: utm } },
      west: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } },
    });
    t.service.refreshCrsFlags();
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 100]);
    expect(t.projectFrame.transformFor('east')!.sourceToProject).toEqual([1_000, 0, 20]);
  });

  it('leaves a single layer on the identity transform', () => {
    const t = setup({ only: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } } });
    t.service.refreshCrsFlags();
    expect(t.projectFrame.transformFor('only')!.sourceToProject).toEqual([0, 0, 0]);
  });

  it('skips a cloud with no origin instead of anchoring the project at zero', () => {
    // An unreferenced mesh at implicit zero would drag the anchor to 0 and push
    // the georeferenced scan 500 km out of frame.
    const t = setup({
      mesh: { metadata: { crs: null } },
      scan: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } },
    });
    t.service.refreshCrsFlags();
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 100]);
    expect(t.projectFrame.transformFor('mesh')).toBeNull();
    expect(t.projectFrame.transformFor('scan')!.sourceToProject).toEqual([0, 0, 0]);
  });

  it('re-anchors when a layer is removed and the set is refreshed', () => {
    const clouds: Record<string, FakeCloud> = {
      low: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } },
      high: { origin: [501_000, 4_500_000, 120], metadata: { crs: utm } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    delete clouds.low;
    t.service.refreshCrsFlags();
    // The survivor's origin IS the shared anchor now — the mount rebased its
    // data there — so the recomputed frame anchors at the CURRENT origin, not
    // the one the file was loaded with. That is the point: closing a sibling
    // must not move a mounted layer again.
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 100]);
    expect(t.projectFrame.transformFor('low')).toBeNull();
  });

  it('keeps a later layer in place when the scan that set the origin closes', () => {
    // Open A alone, then add B, measure on B, close A. The measurement is
    // stored in the project frame and nothing rebases it, so B must stay
    // exactly where it was when the measurement was taken.
    const withDatum = { epsg: 32612, verticalDatum: 'EPSG:5703' };
    const clouds: Record<string, FakeCloud> = {
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: withDatum } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    clouds.b = {
      origin: [500_100, 4_500_000, 100],
      sourceOrigin: [500_100, 4_500_000, 100],
      metadata: { crs: withDatum },
    };
    t.service.refreshCrsFlags();
    const local: [number, number, number] = [2, 3, 4];
    // The rendered project-local position of a B-local point is the point
    // plus B's placement offset (sourceOrigin minus the origin it sits on).
    const toProject = (id: string) => {
      const so = clouds[id]!.sourceOrigin!;
      const eff = t.rebaseCalls.get(id)!;
      return [0, 1, 2].map((k) => local[k]! + so[k]! - eff[k]!);
    };
    const measured = toProject('b');
    expect(measured).toEqual([102, 3, 4]);
    delete clouds.a;
    t.service.refreshCrsFlags();
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 100]);
    expect(t.rebaseCalls.get('b')).toEqual([500_000, 4_500_000, 100]);
    expect(t.projectFrame.transformFor('b')!.sourceToProject).toEqual([100, 0, 0]);
    expect(toProject('b')).toEqual(measured);
    // Float32 is unaffected: B sits exactly as far from the origin as it did
    // while A was open, so the precision gate gives the same answer.
    expect(t.compatCalls.get('b')).toBe('verified');
  });

  it('keeps a horizontal-only survivor placed when the scan that set the origin closes', () => {
    // No vertical datum: the pair shares X/Y only. Judged alone, the survivor
    // would be `verified` and need a vertical unit it does not have, which
    // cleared its placement and moved it off its measurements.
    const noDatum = { epsg: 32612 };
    const clouds: Record<string, FakeCloud> = {
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: noDatum } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    clouds.b = {
      origin: [500_100, 4_500_000, 100],
      sourceOrigin: [500_100, 4_500_000, 100],
      metadata: { crs: noDatum },
    };
    t.service.refreshCrsFlags();
    const before = t.rebaseCalls.get('b');
    const stateBefore = t.compatCalls.get('b');
    delete clouds.a;
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('b')).toBe(stateBefore);
    expect(t.rebaseCalls.get('b')).toEqual(before);
  });

  it('places a DIFFERENT-VERTICAL-DATUM layer in X/Y and leaves its height alone', () => {
    // Same horizontal CRS, different vertical datum. The horizontal agreement
    // is real and worth using; the heights are not comparable — NAVD88 and
    // ellipsoidal differ by tens of metres — so Z must not be folded onto the
    // shared anchor. Earlier this pair was excluded from the frame entirely,
    // which threw away a true alignment, AND both layers still fed the same
    // combined estimators. Now: aligned in plan, untouched in height, and out
    // of every merged result.
    const t = setup({
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: { epsg: 32612, verticalDatum: 'NAVD88' } } },
      b: { origin: [500_100, 4_500_000, 10], metadata: { crs: { epsg: 32612, verticalDatum: 'EPSG:4979' } } },
    });
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('b')).toBe('horizontal-only');
    // X/Y onto the project anchor, Z left on the layer's own origin.
    expect(t.rebaseCalls.get('b')).toEqual([500_000, 4_500_000, 10]);
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 10]);
  });

  it('still shares a frame when only ONE layer declares a vertical datum', () => {
    // Absence of evidence is not disagreement — the same rule the panel applies.
    const t = setup({
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: { epsg: 32612, verticalDatum: 'NAVD88' } } },
      b: { origin: [500_100, 4_500_000, 110], metadata: { crs: { epsg: 32612 } } },
    });
    t.service.refreshCrsFlags();
    expect(t.projectFrame.unaligned).toEqual([]);
    expect(t.projectFrame.transformFor('b')!.sourceToProject).toEqual([100, 0, 10]);
  });

  it('excludes a foreign-CRS layer from the anchor and flags it', () => {
    const t = setup({
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } },
      b: { origin: [300_000, 3_000_000, 10], metadata: { crs: { epsg: 32613 } } },
    });
    t.service.refreshCrsFlags();
    expect(t.projectFrame.unaligned).toEqual(['b']);
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 100]);
  });
});


/**
 * Steps 2 + 4 as one mechanism: every aligned layer's DATA is rebased onto the
 * project origin. The first implementation translated the MESH instead, which
 * split the scene — rendering saw project space while picking, terrain, lasso,
 * volumes and export bounds still read cloud-local positions, so layers LOOKED
 * aligned while every calculation used a different frame.
 */
describe('LayerService rebases each aligned layer onto the project origin', () => {
  const utm = { epsg: 32612 };

  it('rebases every VERIFIED layer to the ONE project origin, all three axes', () => {
    const withDatum = { epsg: 32612, verticalDatum: 'EPSG:5703' };
    const t = setup({
      west: { origin: [500_000, 4_500_000, 100], metadata: { crs: withDatum } },
      east: { origin: [501_000, 4_500_000, 120], metadata: { crs: withDatum } },
    });
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('east')).toBe('verified');
    expect(t.rebaseCalls.get('west')).toEqual([500_000, 4_500_000, 100]);
    expect(t.rebaseCalls.get('east')).toEqual([500_000, 4_500_000, 100]);
  });

  it('does NOT fold Z when neither layer declares a vertical datum', () => {
    // Undeclared is not agreed. Two scans can share a UTM zone and still be
    // metres against feet, or orthometric against ellipsoidal.
    const t = setup({
      west: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } },
      east: { origin: [501_000, 4_500_000, 120], metadata: { crs: utm } },
    });
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('east')).toBe('horizontal-only');
    expect(t.rebaseCalls.get('east')).toEqual([500_000, 4_500_000, 120]);
  });

  it('mounts a horizontal-only layer even when the vertical unit is unknown', () => {
    // The common real case: a projected scan with a horizontal CRS but no
    // declared vertical unit. The mount is X/Y only (dz = 0), so the unknown
    // vertical unit must not refuse the placement — the mount-precision gate
    // reads the Z budget only for a vertical mount. `verticalUnitToMetres: null`
    // is an EXPLICIT unknown, so the harness does not fill it from the
    // horizontal unit the way an omitted value is.
    const noVertUnit = { epsg: 32612, verticalUnitToMetres: null };
    const t = setup({
      west: { origin: [500_000, 4_500_000, 100], metadata: { crs: noVertUnit } },
      east: { origin: [501_000, 4_500_000, 120], metadata: { crs: noVertUnit } },
    });
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('east')).toBe('horizontal-only');
    // Mounted in X/Y onto the shared origin; Z kept per source (dz = 0).
    expect(t.rebaseCalls.get('east')).toEqual([500_000, 4_500_000, 120]);
  });

  it('keeps an UNDECLARED-CRS layer out of the frame entirely', () => {
    // The reported defect: a mesh with no CRS mounted beside a georeferenced
    // scan because nothing had contradicted it.
    const t = setup({
      scan: { origin: [500_000, 4_500_000, 100], metadata: { crs: { epsg: 32612, verticalDatum: 'EPSG:5703' } } },
      mesh: { origin: [0, 0, 0], metadata: null },
    });
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('mesh')).toBe('unknown');
    expect(t.rebaseCalls.has('mesh')).toBe(false);
    // Placement-era: a layer that never mounted has nothing to clear —
    // there is no parked state left to defensively reset.
    expect(t.restoreCalls).toEqual([]);
  });

  it('refuses a mount that would cost more than a millimetre of Float32', () => {
    // Distant layers are placed correctly only by spending the mantissa the
    // residual was using. Past the budget the layer keeps its own frame and
    // is reported as not in the project's.
    const withDatum = { epsg: 32612, verticalDatum: 'EPSG:5703' };
    const t = setup({
      near: { origin: [500_000, 4_500_000, 0], metadata: { crs: withDatum } },
      far: { origin: [600_000, 4_500_000, 0], metadata: { crs: withDatum }, rebaseQuantum: 0.0078 },
    });
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('far')).toBe('incompatible');
    expect(t.rebaseCalls.has('far')).toBe(false);
  });

  it('a lone layer rebases to its own origin — the identity, single-scan path unchanged', () => {
    const t = setup({ only: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } } });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.get('only')).toEqual([500_000, 4_500_000, 100]);
  });

  it('never rebases a layer outside the frame', () => {
    // An unreferenced mesh has no origin to rebase; a foreign-CRS layer must
    // not be dragged onto an origin computed in a different CRS.
    const t = setup({
      mesh: { metadata: { crs: null } },
      scan: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } },
      foreign: { origin: [300_000, 3_000_000, 10], metadata: { crs: { epsg: 32613 } } },
    });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.has('mesh')).toBe(false);
    expect(t.rebaseCalls.has('foreign')).toBe(false);
    expect(t.rebaseCalls.get('scan')).toEqual([500_000, 4_500_000, 100]);
  });

  it('leaves the survivor where it was when the anchor layer is removed', () => {
    const clouds: Record<string, FakeCloud> = {
      low: { origin: [500_000, 4_500_000, 100], metadata: { crs: utm } },
      high: { origin: [501_000, 4_500_000, 120], metadata: { crs: utm } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    // Both now sit at the shared anchor (the harness mirrors the origin move).
    delete clouds.low;
    t.service.refreshCrsFlags();
    // The project origin holds and the survivor keeps the horizontal-only
    // placement it had beside `low`: X/Y on the shared origin, Z on its own.
    // Re-judging it alone as `verified` moved its Z by the 20 m between the
    // two origins.
    expect(t.rebaseCalls.get('high')).toEqual([500_000, 4_500_000, 120]);
  });
});

/**
 * Leaving the project frame puts a layer back where its file said it was.
 *
 * `rebaseOrigin` overwrote `origin`, and this service re-read that same live
 * `origin` as the layer's "source origin" on every reconcile — so one refresh
 * after a rebase the frame had overwritten its own record of where the layer
 * came from. A layer later found incompatible stayed parked on the project
 * origin with nothing left that could put it back.
 */
describe('LayerService project-frame reversibility', () => {
  const utm13 = { epsg: 32613, name: 'UTM13N' };
  const alignedPair = () => ({
    a: {
      name: 'A', pointCount: 10, metadata: { crs: { ...utm13 } },
      origin: [500_000, 4_500_000, 0] as readonly [number, number, number],
      sourceOrigin: [500_000, 4_500_000, 0] as readonly [number, number, number],
    },
    b: {
      name: 'B', pointCount: 20, metadata: { crs: { ...utm13 } },
      origin: [501_000, 4_500_000, 0] as readonly [number, number, number],
      sourceOrigin: [501_000, 4_500_000, 0] as readonly [number, number, number],
    },
  });

  it('anchors both layers on the shared origin while they agree', () => {
    const clouds = alignedPair();
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 0]);
    // Both layers anchor on the shared origin THROUGH their placements; the
    // data and its origin never move (float64-transform.md).
    expect(t.rebaseCalls.get('a')).toEqual([500_000, 4_500_000, 0]);
    expect(t.rebaseCalls.get('b')).toEqual([500_000, 4_500_000, 0]);
    expect(clouds.b.origin).toEqual([501_000, 4_500_000, 0]);
  });

  it('restores a layer whose CRS turns out to be incompatible', () => {
    const clouds = alignedPair();
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.get('b')).toEqual([500_000, 4_500_000, 0]); // mounted

    // The override case: B is now a different frame entirely.
    clouds.b.metadata = { crs: { epsg: 25832, name: 'ETRS89 / UTM32N' } };
    t.service.refreshCrsFlags();

    expect(t.restoreCalls).toContain('b');
    // The origin was never written, so there is nothing to put back — exact
    // reversibility is clearing a transform, not undoing a rewrite.
    expect(clouds.b.origin).toEqual([501_000, 4_500_000, 0]);
  });

  it('keeps describing B by its FILE offset after B has been mounted', () => {
    // The discriminating assertion. Seeding from the LIVE origin made B's
    // offset collapse to zero the moment it mounted — the frame forgot that B
    // came from 1 km east, which is precisely the relationship a
    // source-coordinate export or an audit needs to read back.
    const clouds = alignedPair();
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    t.service.refreshCrsFlags();
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 0]);
    expect(t.projectFrame.transformFor('b')!.sourceToProject).toEqual([1_000, 0, 0]);
    expect(clouds.b.sourceOrigin).toEqual([501_000, 4_500_000, 0]);
  });

  it('re-anchors when the layer set is replaced wholesale', () => {
    // The anchor persists only while it still describes the set. A different
    // project's layers must not inherit the previous one's origin.
    const clouds: Record<string, FakeCloud> = alignedPair();
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 0]);

    delete clouds.a;
    delete clouds.b;
    clouds.c = {
      name: 'C', pointCount: 5, metadata: { crs: { ...utm13 } },
      origin: [700_000, 4_500_000, 0], sourceOrigin: [700_000, 4_500_000, 0],
    };
    t.service.refreshCrsFlags();
    expect(t.projectFrame.frame?.projectOrigin).toEqual([700_000, 4_500_000, 0]);
  });

  it('does not restore a layer that is still aligned', () => {
    const clouds = alignedPair();
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    t.service.refreshCrsFlags();
    expect(t.restoreCalls).toEqual([]);
  });
});

/**
 * Two defects in the frame gates I introduced, both reproduced.
 */
describe('LayerService frame gate corrections', () => {
  const navd = { epsg: 32612, verticalDatum: 'EPSG:5703' };

  it('restores the FILE height when a verified layer is demoted to horizontal-only', () => {
    // The reproduction: B mounts as verified and its live Z becomes the
    // project's. Its CRS then changes so the pair is only horizontal-only —
    // and the demotion read `cloud.origin[2]`, the Z the mount had already
    // overwritten, so B stayed pinned to a vertical datum the panel now says
    // is unverified. It must go back to the height its FILE declared.
    const clouds: Record<string, FakeCloud> = {
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: { ...navd } } },
      b: { origin: [500_100, 4_500_000, 200], metadata: { crs: { ...navd } } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('b')).toBe('verified');
    // Placement-era: the origin never moves; the project Z shows in the
    // placement's effective anchor instead.
    expect(t.rebaseCalls.get('b')![2]).toBe(100); // mounted onto the project Z

    // Now B declares a different vertical datum → horizontal-only.
    clouds.b.metadata = {
      crs: {
        epsg: 32612, verticalDatum: 'EPSG:4979',
        linearUnitToMetres: 1, verticalUnitToMetres: 1,
      },
    };
    t.service.refreshCrsFlags();

    expect(t.compatCalls.get('b')).toBe('horizontal-only');
    expect(t.rebaseCalls.get('b')![2]).toBe(200); // the FILE's height, not 100
  });

  it('refuses a destructive mount on GEOGRAPHIC coordinates outright', () => {
    // The budget is in metres; the quantum is in source units. On degrees a
    // Float32 step of 9.5e-7 is ~10.6 cm and sailed through a gate named for
    // a millimetre. Degrees are not a linear metre frame, so the mount is
    // refused rather than converted.
    const geo = { epsg: 4326, verticalDatum: 'EPSG:5703', isGeographic: true };
    const t = setup({
      a: { origin: [-8, 41, 0], metadata: { crs: { ...geo } } },
      b: { origin: [-8.5, 41.5, 0], metadata: { crs: { ...geo } }, rebaseQuantum: 9.5367431640625e-7 },
    });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.has('b')).toBe(false);
    expect(t.compatCalls.get('b')).toBe('incompatible');
  });

  it('converts the quantum through the CRS unit before judging it', () => {
    // A foot-based CRS: 0.004 ft is 1.2 mm, over budget, even though the raw
    // number looks comfortably under 0.001 "metres".
    const feet = { epsg: 2231, verticalDatum: 'EPSG:6360', linearUnitToMetres: 0.3048 };
    const t = setup({
      a: { origin: [500_000, 4_500_000, 0], metadata: { crs: { ...feet } } },
      b: { origin: [500_100, 4_500_000, 0], metadata: { crs: { ...feet } }, rebaseQuantum: 0.004 },
    });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.has('b')).toBe(false);
  });

  it('still allows a foot mount comfortably inside the budget', () => {
    const feet = { epsg: 2231, verticalDatum: 'EPSG:6360', linearUnitToMetres: 0.3048 };
    const t = setup({
      a: { origin: [500_000, 4_500_000, 0], metadata: { crs: { ...feet } } },
      b: { origin: [500_100, 4_500_000, 0], metadata: { crs: { ...feet } }, rebaseQuantum: 0.001 },
    });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.has('b')).toBe(true);
  });

  it('judges the VERTICAL quantum through the vertical unit, not the horizontal one', () => {
    // A compound CRS: horizontal in feet, heights in metres. The worst step is
    // on Z, 0.00195 — 1.95 mm of real height error, over budget. Converting it
    // through the HORIZONTAL unit made it read 0.6 mm and let the mount through,
    // silently rounding survey heights by twice the budget.
    const compound = {
      epsg: 2231, verticalDatum: 'EPSG:5703',
      linearUnitToMetres: 0.3048, verticalUnitToMetres: 1,
    };
    const t = setup({
      a: { origin: [500_000, 4_500_000, 0], metadata: { crs: { ...compound } } },
      b: {
        origin: [500_100, 4_500_000, 0], metadata: { crs: { ...compound } },
        rebaseQuantum: { horizontal: 0.0009765625, vertical: 0.001953125 },
      },
    });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.has('b')).toBe(false);
  });

  it('still allows a compound mount when BOTH axes are inside the budget', () => {
    const compound = {
      epsg: 2231, verticalDatum: 'EPSG:5703',
      linearUnitToMetres: 0.3048, verticalUnitToMetres: 1,
    };
    const t = setup({
      a: { origin: [500_000, 4_500_000, 0], metadata: { crs: { ...compound } } },
      b: {
        origin: [500_100, 4_500_000, 0], metadata: { crs: { ...compound } },
        // 0.002 ft = 0.61 mm horizontally; 0.0005 m = 0.5 mm vertically.
        rebaseQuantum: { horizontal: 0.002, vertical: 0.0005 },
      },
    });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.has('b')).toBe(true);
  });

  it('refuses when the HORIZONTAL quantum is the one over budget', () => {
    const compound = {
      epsg: 2231, verticalDatum: 'EPSG:5703',
      linearUnitToMetres: 0.3048, verticalUnitToMetres: 1,
    };
    const t = setup({
      a: { origin: [500_000, 4_500_000, 0], metadata: { crs: { ...compound } } },
      b: {
        origin: [500_100, 4_500_000, 0], metadata: { crs: { ...compound } },
        // 0.008 ft = 2.4 mm horizontally, while Z is comfortably fine.
        rebaseQuantum: { horizontal: 0.008, vertical: 0.0001 },
      },
    });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.has('b')).toBe(false);
  });

  it('refuses when the vertical unit is undeclared, rather than borrowing the horizontal one', () => {
    // The bug's cousin: falling back to the horizontal factor would state a
    // height error the CRS never justified. An unknown unit has no budget.
    const metres = { epsg: 32612, verticalDatum: 'EPSG:5703', linearUnitToMetres: 1 };
    const t = setup({
      a: { origin: [500_000, 4_500_000, 0], metadata: { crs: { ...metres, verticalUnitToMetres: null } } },
      b: {
        origin: [500_100, 4_500_000, 0],
        metadata: { crs: { ...metres, verticalUnitToMetres: null } },
        rebaseQuantum: 0.0001,
      },
    });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.has('b')).toBe(false);
  });
});

/**
 * The shipped default: multi-layer mounting is OFF in v0.6.0.
 *
 * The mount writes the project offset into the Float32 position array, so it
 * permanently edits the only copy of the source values — bounded by the
 * precision gate, refused past a millimetre, but the wrong trade to make by
 * default before the transform is held in Float64 beside source-local
 * vertices.
 *
 * Turning it off is only safe because the merge gate asks for BOTH proven
 * compatibility and an actual mount. Without that second condition, disabling
 * the mount would leave two `verified` layers sitting at their own origins and
 * still eligible to be averaged together — a worse error than the precision
 * cost being avoided.
 */
describe('multi-layer mount is disabled by default', () => {
  const utm = { epsg: 32612, verticalDatum: 'EPSG:5703' };
  const pair = () => ({
    a: { origin: [500_000, 4_500_000, 100] as readonly [number, number, number], metadata: { crs: { ...utm } } },
    b: { origin: [501_000, 4_500_000, 100] as readonly [number, number, number], metadata: { crs: { ...utm } } },
  });

  it('does not move any layer when the mount is off', () => {
    const t = setup(pair(), new Set(), false);
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.size).toBe(0);
  });

  it('reports both layers as NOT mounted, so estimators refuse to merge them', () => {
    const t = setup(pair(), new Set(), false);
    t.service.refreshCrsFlags();
    expect(t.mountCalls.get('a')).toBe(false);
    expect(t.mountCalls.get('b')).toBe(false);
  });

  it('still classifies compatibility honestly — the frame is carried, not claimed', () => {
    const t = setup(pair(), new Set(), false);
    t.service.refreshCrsFlags();
    expect(t.compatCalls.get('a')).toBe('verified');
    expect(t.compatCalls.get('b')).toBe('verified');
  });

  it('leaves the single-layer path completely untouched', () => {
    // A lone layer's mount was always the identity, so nothing changes for it.
    const one = { only: { origin: [500_000, 4_500_000, 100] as readonly [number, number, number], metadata: { crs: { ...utm } } } };
    const t = setup(one, new Set(), false);
    t.service.refreshCrsFlags();
    expect(t.mountCalls.get('only')).toBe(true);
  });
});

/**
 * A layer excluded for NOT BEING MOUNTED must say so too.
 *
 * The panel explains exclusion by compatibility state. With mounting disabled,
 * two layers that are perfectly compatible are both `verified` — so nothing is
 * flagged — yet neither can enter a combined estimator, because merging
 * requires an actual mount. Terrain, profile and volume then return nothing
 * with the layer list showing no problem at all.
 *
 * That is the same silent-exclusion failure the compatibility note was written
 * to prevent, reintroduced through the other half of the rule.
 */
describe('unmounted layers are disclosed, not silently dropped', () => {
  const utm = { epsg: 32612, verticalDatum: 'EPSG:5703' };
  const pair = () => ({
    a: { origin: [500_000, 4_500_000, 100] as readonly [number, number, number], metadata: { crs: { ...utm } } },
    b: { origin: [501_000, 4_500_000, 100] as readonly [number, number, number], metadata: { crs: { ...utm } } },
  });

  it('reports compatible-but-unmounted layers to the panel', () => {
    const t = setup(pair(), new Set(), false);
    t.service.refreshCrsFlags();
    // Both are genuinely verified — that is the point. Compatibility alone
    // would tell the user nothing is wrong while nothing works.
    expect(t.compatCalls.get('a')).toBe('verified');
    expect(t.unmountedCalls.at(-1)).toEqual(['a', 'b']);
  });

  it('reports nothing unmounted when the mount is enabled', () => {
    const t = setup(pair(), new Set(), true);
    t.service.refreshCrsFlags();
    expect(t.unmountedCalls.at(-1)).toEqual([]);
  });

  it('does not flag a lone layer, which needs no mount', () => {
    const one = { only: { origin: [500_000, 4_500_000, 100] as readonly [number, number, number], metadata: { crs: { ...utm } } } };
    const t = setup(one, new Set(), false);
    t.service.refreshCrsFlags();
    expect(t.unmountedCalls.at(-1)).toEqual([]);
  });
});

/**
 * A placed layer stays where it is while it stays open. Its user work —
 * measurements, annotations, clip box, saved views — is stored in scene
 * coordinates and is not moved, and exports convert through the layer's
 * CURRENT placement. Re-judging the whole group on every add or remove let a
 * newcomer change an existing layer's verdict and therefore its placement.
 */
describe('adding or removing a layer never re-places another', () => {
  const navd = (epsg: number) => ({ epsg, verticalDatum: 'EPSG:5703' });
  // A layer opened after `setup` needs the shape `setup` gives the initial set:
  // a file origin and declared units.
  const opened = (origin: readonly [number, number, number], crs: FakeCrs): FakeCloud => ({
    origin,
    sourceOrigin: [origin[0], origin[1], origin[2]],
    metadata: { crs: { linearUnitToMetres: 1, verticalUnitToMetres: 1, ...crs } },
  });

  it('keeps a verified layer in height when a layer without a vertical datum is added', () => {
    const clouds: Record<string, FakeCloud> = {
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: navd(26910) } },
      b: { origin: [500_100, 4_500_000, 140], metadata: { crs: navd(26910) } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    const before = t.rebaseCalls.get('b');
    expect(before).toEqual([500_000, 4_500_000, 100]);
    expect(t.compatCalls.get('b')).toBe('verified');

    clouds.c = opened([500_200, 4_500_000, 90], { epsg: 26910 });
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.get('b')).toEqual(before);
    expect(t.compatCalls.get('b')).toBe('verified');
    expect(t.service.placementOf('b')).toEqual({ vertical: true });
    // The newcomer is the one judged against the frame: X/Y only, own height.
    expect(t.compatCalls.get('c')).toBe('horizontal-only');
    expect(t.rebaseCalls.get('c')).toEqual([500_000, 4_500_000, 90]);
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 100]);
  });

  it('leaves the verified layer unchanged when that layer is removed again', () => {
    const clouds: Record<string, FakeCloud> = {
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: navd(26910) } },
      b: { origin: [500_100, 4_500_000, 140], metadata: { crs: navd(26910) } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    const before = t.rebaseCalls.get('b');
    clouds.c = opened([500_200, 4_500_000, 90], { epsg: 26910 });
    t.service.refreshCrsFlags();
    delete clouds.c;
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.get('b')).toEqual(before);
    expect(t.compatCalls.get('b')).toBe('verified');
    expect(t.restoreCalls).not.toContain('b');
  });

  it('keeps a placed pair when two layers in another CRS are added', () => {
    const clouds: Record<string, FakeCloud> = {
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: navd(32613) } },
      b: { origin: [500_100, 4_500_000, 140], metadata: { crs: navd(32613) } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    const before = t.rebaseCalls.get('b');
    clouds.c = opened([300_000, 4_400_000, 90], navd(26913));
    clouds.d = opened([300_100, 4_400_000, 90], navd(26913));
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.get('b')).toEqual(before);
    expect(t.compatCalls.get('b')).toBe('verified');
    expect(t.projectFrame.frame?.projectOrigin).toEqual([500_000, 4_500_000, 100]);
    // The newcomers are the ones held out — not the pair already placed.
    expect(t.compatCalls.get('c')).toBe('incompatible');
    expect(t.compatCalls.get('d')).toBe('incompatible');
    expect(t.rebaseCalls.has('c')).toBe(false);
    expect(t.rebaseCalls.has('d')).toBe(false);
    expect([...t.projectFrame.unaligned].sort()).toEqual(['c', 'd']);
    expect(t.unmountedCalls.at(-1)).toEqual(['c', 'd']);
  });

  it('flags a single incompatible newcomer rather than the layers already placed', () => {
    const clouds: Record<string, FakeCloud> = {
      a: { origin: [500_000, 4_500_000, 100], metadata: { crs: navd(32613) } },
    };
    const t = setup(clouds);
    t.service.refreshCrsFlags();
    clouds.b = opened([500_100, 4_500_000, 140], navd(32613));
    t.service.refreshCrsFlags();
    const before = t.rebaseCalls.get('b');
    // With A and B open, a 1-1 tie can no longer be manufactured, but a
    // newcomer whose key would sort first must still not win the frame.
    clouds.z = opened([300_000, 4_400_000, 90], navd(2000));
    t.service.refreshCrsFlags();
    expect(t.rebaseCalls.get('b')).toEqual(before);
    expect(t.compatCalls.get('a')).toBe('verified');
    expect(t.compatCalls.get('z')).toBe('incompatible');
    expect(t.projectFrame.unaligned).toEqual(['z']);
  });
});
