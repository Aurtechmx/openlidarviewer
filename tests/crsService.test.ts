/**
 * crsService.test.ts
 *
 * Contract tests for the centralised CRS service. Each test exercises
 * one boundary of the service — detection, override, validation, UTM,
 * subscribe / unsubscribe, disposal — using a fake override port so
 * no localStorage is touched.
 */

import { describe, it, expect, vi } from 'vitest';
import { CrsService, datasetIdentity, type CrsOverridePort } from '../src/geo/CrsService';
import type { CrsInfo } from '../src/io/crs';
import type { CrsOverride } from '../src/geo/CrsOverrideStore';

// ── port factories ──────────────────────────────────────────────────

/** A fresh in-memory port that mimics the real override store. */
function makePort(): CrsOverridePort & {
  store: Map<string, CrsOverride>;
} {
  const store = new Map<string, CrsOverride>();
  return {
    store,
    get: (k) => store.get(k),
    set: (k, override) =>
      void store.set(k, { ...override, updatedAt: Date.now() }),
    clear: (k) => void store.delete(k),
  };
}

/**
 * The identity a stored override needs to be applied silently: a record that
 * observed the file's declaration and its position, matched by the loaded scan.
 */
const ID = { pointCount: 1000, extent: [10, 10, 1] as [number, number, number], min: [100, 200, 0] as [number, number, number] };
function verified(o: Omit<CrsOverride, 'identity' | 'identityVersion' | 'detectedEpsgObserved'>): CrsOverride {
  return { ...o, detectedEpsgObserved: true, identity: ID, identityVersion: 2 };
}

const NAD83_UTM_18N: CrsInfo = {
  source: 'wkt',
  name: 'NAD83 / UTM zone 18N',
  epsg: 26918,
  linearUnit: 'metre',
  linearUnitToMetres: 1,
  isGeographic: false,
};

const WGS84_GEOGRAPHIC: CrsInfo = {
  source: 'wkt',
  name: 'WGS 84',
  epsg: 4326,
  linearUnit: 'unknown',
  linearUnitToMetres: 1,
  isGeographic: true,
};

// ── tests ───────────────────────────────────────────────────────────

describe('CrsService — initial state', () => {
  it('starts with no current CRS', () => {
    const svc = new CrsService(makePort());
    expect(svc.current()).toBeNull();
    expect(svc.currentDatasetKey()).toBeUndefined();
  });

  it('reports unknown-needs-confirmation validation when no scan is open', () => {
    const svc = new CrsService(makePort());
    expect(svc.validation().validity).toBe('unknown-needs-confirmation');
  });

  it('displayLabel reads "No scan loaded" before any resolve', () => {
    const svc = new CrsService(makePort());
    expect(svc.displayLabel()).toBe('No scan loaded');
  });
});

describe('CrsService.resolveForScan — detection path', () => {
  it('caches the resolved CRS for the active scan', () => {
    const svc = new CrsService(makePort());
    const resolved = svc.resolveForScan({
      name: 'East Levee.copc.laz',
      detected: NAD83_UTM_18N,
      source: 'copc-meta',
    });
    expect(resolved.kind).toBe('projected');
    expect(resolved.epsg).toBe(26918);
    expect(svc.current()).toBe(resolved);
  });

  it('does not advance the revision when a re-resolution lands the same frame', () => {
    // Opening a second tile of one survey re-resolves the same CRS. The
    // revision advanced on every call, so the freshness stamps refused the
    // on-screen result as "coordinate system changed" and every derived
    // classification was marked frame-invalid for a frame that had not moved.
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'tile-a.laz', detected: NAD83_UTM_18N, source: 'las-vlr' });
    const after = svc.crsRevision();
    svc.resolveForScan({ name: 'tile-b.laz', detected: NAD83_UTM_18N, source: 'las-vlr' });
    expect(svc.crsRevision(), 'an identical frame counted as a frame change').toBe(after);
  });

  it('still advances the revision when any fact of the frame differs', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'a.laz', detected: NAD83_UTM_18N, source: 'las-vlr' });
    const r1 = svc.crsRevision();
    // Same CRS, different SOURCE: the claims a frame permits depend on it.
    svc.resolveForScan({ name: 'b.laz', detected: NAD83_UTM_18N, source: 'copc-meta' });
    expect(svc.crsRevision()).not.toBe(r1);
    const r2 = svc.crsRevision();
    svc.resolveForScan({ name: 'c.laz', detected: undefined, source: 'las-vlr' });
    expect(svc.crsRevision()).not.toBe(r2);
  });

  it('normalises the dataset key (case + whitespace)', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({
      name: '  East Levee.LAZ  ',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    expect(svc.currentDatasetKey()).toBe('east levee.laz');
  });

  it('falls back to unknown CRS when no detection signal is present', () => {
    const svc = new CrsService(makePort());
    const resolved = svc.resolveForScan({
      name: 'mystery.laz',
      detected: undefined,
      source: 'las-vlr',
    });
    expect(resolved.kind).toBe('unknown');
  });
});

describe('CrsService.resolveForScan — override precedence', () => {
  it('uses a persisted override over the detected CRS', () => {
    const port = makePort();
    port.store.set('east levee.copc.laz', verified({
      epsg: 32618,
      kind: 'projected',
      updatedAt: Date.now(),
      detectedEpsg: NAD83_UTM_18N.epsg,
    }));
    const svc = new CrsService(port);
    const resolved = svc.resolveForScan({
      name: 'east levee.copc.laz',
      detected: NAD83_UTM_18N,
      source: 'copc-meta',
      identity: ID,
    });
    expect(resolved.epsg).toBe(32618);
    expect(resolved.source).toBe('user-override');
    expect(resolved.userConfirmed).toBe(true);
  });

  /**
   * Confirming a file's own CRS in the picker must not change its units. The
   * coordinator used to run a second, weaker copy of this resolution that wrote
   * `linearUnitToMetres: 1` for every projected override, and ITS value is what
   * reached the point inspector — so the inspector and the measurement HUD
   * disagreed by 3.28x on the same foot-based scan.
   */
  /**
   * Overrides are keyed by the dataset NAME alone, so `site-a/points.laz` and an
   * unrelated `site-b/points.laz` collide. The stored override then outranks the
   * second file's own correct declaration and it is displayed under someone
   * else's CRS, at `confidence: 'high'`.
   *
   * The override records what the file it was made for had DECLARED. When that
   * no longer matches, the entry belongs to a different file and is ignored —
   * which still lets the user override a file's own wrong CRS, because the
   * recorded declaration matches on every reopen of that same file.
   */
  it('ignores an override recorded against a different declared CRS', () => {
    const port = makePort();
    port.store.set('points.laz', {
      epsg: 32612, kind: 'projected', updatedAt: Date.now(), detectedEpsg: 26913,
    });
    const resolved = new CrsService(port).resolveForScan({
      name: 'points.laz',
      detected: { ...NAD83_UTM_18N, epsg: 2276 },
      source: 'las-vlr',
    });
    expect(resolved.epsg).toBe(2276);
    expect(resolved.source).not.toBe('user-override');
  });

  it('still applies the override when the file declares what it declared before', () => {
    const port = makePort();
    port.store.set('points.laz', verified({
      epsg: 32612, kind: 'projected', updatedAt: Date.now(), detectedEpsg: 26913,
    }));
    const resolved = new CrsService(port).resolveForScan({
      name: 'points.laz',
      detected: { ...NAD83_UTM_18N, epsg: 26913 },
      source: 'las-vlr',
      identity: ID,
    });
    expect(resolved.epsg).toBe(32612);
    expect(resolved.source).toBe('user-override');
  });

  it('offers, but does not apply, a legacy override with no recorded declaration or position', () => {
    // A legacy entry cannot be verified as belonging to this file, so it must
    // not replace the file's own declaration. The choice is kept and offered.
    const port = makePort();
    port.store.set('points.laz', { epsg: 32612, kind: 'projected', updatedAt: Date.now() });
    const svc = new CrsService(port);
    const resolved = svc.resolveForScan({
      name: 'points.laz',
      detected: { ...NAD83_UTM_18N, epsg: 2276 },
      source: 'las-vlr',
      identity: ID,
    });
    expect(resolved.epsg).toBe(2276);
    expect(svc.overrideSuggestion()).toMatchObject({ epsg: 32612, reason: 'legacy' });
    expect(port.store.has('points.laz')).toBe(true);
  });

  it('keeps the detected foot unit when the override names the SAME EPSG', () => {
    const US_FOOT = 1200 / 3937;
    const detectedFeet: CrsInfo = {
      source: 'wkt',
      name: 'NAD83 / Colorado Central (ftUS)',
      epsg: 2231,
      linearUnit: 'us-survey-foot',
      linearUnitToMetres: US_FOOT,
      isGeographic: false,
    };
    const port = makePort();
    port.store.set('site.laz', verified({ epsg: 2231, kind: 'projected', updatedAt: Date.now(), detectedEpsg: 2231 }));
    const resolved = new CrsService(port).resolveForScan({
      name: 'site.laz',
      detected: detectedFeet,
      source: 'las-vlr',
      identity: ID,
    });
    expect(resolved.source).toBe('user-override');
    expect(resolved.epsg).toBe(2231);
    expect(resolved.linearUnitToMetres).toBeCloseTo(US_FOOT, 9);
    expect(resolved.linearUnit).toBe('us-survey-foot');
  });

  it('borrows the detector\'s WKT when the override matches its EPSG', () => {
    const detected: CrsInfo = {
      ...NAD83_UTM_18N,
      wkt: 'PROJCS["NAD83 / UTM zone 18N",GEOGCS["NAD83",DATUM["..."]],PROJECTION["Transverse_Mercator"]]',
    };
    const port = makePort();
    port.store.set('match.laz', verified({
      epsg: 26918,
      kind: 'projected',
      updatedAt: Date.now(),
      detectedEpsg: 26918,
    }));
    const svc = new CrsService(port);
    const resolved = svc.resolveForScan({
      name: 'match.laz',
      detected,
      source: 'las-vlr',
      identity: ID,
    });
    expect(resolved.source).toBe('user-override');
    expect(resolved.wkt).toContain('PROJCS');
  });

  it('falls back to local override when override is the local sentinel', () => {
    const port = makePort();
    port.store.set('phone.ply', verified({
      epsg: null,
      kind: 'local',
      updatedAt: Date.now(),
    }));
    const svc = new CrsService(port);
    const resolved = svc.resolveForScan({
      name: 'phone.ply',
      detected: undefined,
      source: 'las-vlr',
      identity: ID,
    });
    expect(resolved.kind).toBe('local');
    expect(resolved.userConfirmed).toBe(true);
  });
});

describe('CrsService.setOverride', () => {
  it('persists a new override and re-resolves immediately', () => {
    const port = makePort();
    const svc = new CrsService(port);
    svc.resolveForScan({
      name: 'levee.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    const next = svc.setOverride({
      override: { epsg: 32618, kind: 'projected' },
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    expect(next?.epsg).toBe(32618);
    expect(next?.userConfirmed).toBe(true);
    expect(port.store.get('levee.laz')?.epsg).toBe(32618);
  });

  it('clears a persisted override on the "use detected" sentinel', () => {
    const port = makePort();
    port.store.set('levee.laz', {
      epsg: 32618,
      kind: 'projected',
      updatedAt: Date.now(),
    });
    const svc = new CrsService(port);
    svc.resolveForScan({
      name: 'levee.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    const next = svc.setOverride({
      // 'detected' is the clear/use-detected command (C3) — 'local' now PERSISTS
      // a genuine local override instead of clearing.
      override: { epsg: null, kind: 'detected' },
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    expect(port.store.has('levee.laz')).toBe(false);
    // Falls back to the detected CRS (26918), NOT the local fallback.
    expect(next?.epsg).toBe(26918);
    expect(next?.userConfirmed).toBe(false);
  });

  it('is a no-op when there is no active scan', () => {
    const port = makePort();
    const svc = new CrsService(port);
    const next = svc.setOverride({
      override: { epsg: 26918, kind: 'projected' },
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    expect(next).toBeNull();
    expect(port.store.size).toBe(0);
  });
});

describe('CrsService.clear — disposal contract', () => {
  it('clears the current CRS and dataset key', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({
      name: 'one.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    svc.clear();
    expect(svc.current()).toBeNull();
    expect(svc.currentDatasetKey()).toBeUndefined();
  });

  it('is idempotent — clearing twice does not throw', () => {
    const svc = new CrsService(makePort());
    expect(() => {
      svc.clear();
      svc.clear();
    }).not.toThrow();
  });

  it('broadcasts null to subscribers on clear', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({
      name: 'one.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    const seen: (string | null)[] = [];
    svc.subscribe((crs) => {
      seen.push(crs ? `${crs.epsg ?? 'none'}` : null);
    });
    svc.clear();
    // [initial-on-subscribe, clear]
    expect(seen[seen.length - 1]).toBeNull();
  });
});

describe('CrsService — repeated open/close cycles', () => {
  it('does not leak state across distinct scans', () => {
    const port = makePort();
    const svc = new CrsService(port);

    svc.resolveForScan({
      name: 'first.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    expect(svc.currentDatasetKey()).toBe('first.laz');
    svc.clear();

    svc.resolveForScan({
      name: 'second.laz',
      detected: WGS84_GEOGRAPHIC,
      source: 'las-vlr',
    });
    expect(svc.currentDatasetKey()).toBe('second.laz');
    expect(svc.current()?.epsg).toBe(4326);
  });

  it('survives a tight open / close / open loop without retaining stale validation', () => {
    const svc = new CrsService(makePort());
    for (let i = 0; i < 50; i++) {
      svc.resolveForScan({
        name: `scan-${i}.laz`,
        detected: NAD83_UTM_18N,
        source: 'las-vlr',
      });
      svc.clear();
    }
    // After 50 cycles ending in clear(), the validation is the "no scan"
    // verdict, not stale projected metric.
    expect(svc.validation().validity).toBe('unknown-needs-confirmation');
  });
});

describe('CrsService.validation — bridges to CrsValidation', () => {
  it('returns safe-metric for a projected detected CRS', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({
      name: 'projected.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    expect(svc.validation().canDisplayMetric).toBe(true);
    expect(svc.validation().canSaveMeasurement).toBe(true);
  });

  it('returns requires-projection for a geographic detected CRS', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({
      name: 'geo.laz',
      detected: WGS84_GEOGRAPHIC,
      source: 'las-vlr',
    });
    expect(svc.validation().canDisplayMetric).toBe(false);
    expect(svc.validation().canSaveMeasurement).toBe(false);
  });
});

describe('CrsService.utmFor — passthrough', () => {
  it('returns the same UTM result as the underlying helper', () => {
    const svc = new CrsService(makePort());
    const result = svc.utmFor(40.7128, -74.006);
    expect(result.zone).toBe(18);
    expect(result.hemisphere).toBe('N');
    expect(Number.isFinite(result.easting)).toBe(true);
  });

  it('utmZoneFor returns the canonical zone + hemisphere', () => {
    const svc = new CrsService(makePort());
    expect(svc.utmZoneFor(48.8566, 2.3522).zone).toBe(31);
    expect(svc.utmZoneFor(-33.8688, 151.2093).hemisphere).toBe('S');
  });
});

describe('CrsService.subscribe — pub/sub contract', () => {
  it('fires the listener immediately with the current value', () => {
    const svc = new CrsService(makePort());
    const listener = vi.fn();
    svc.subscribe(listener);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(null);
  });

  it('broadcasts on every resolve', () => {
    const svc = new CrsService(makePort());
    const listener = vi.fn();
    svc.subscribe(listener);
    svc.resolveForScan({
      name: 'a.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    // initial + resolve
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('returns an unsubscribe function that actually detaches', () => {
    const svc = new CrsService(makePort());
    const listener = vi.fn();
    const unsubscribe = svc.subscribe(listener);
    unsubscribe();
    svc.resolveForScan({
      name: 'a.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    // Only the initial-on-subscribe firing.
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('isolates a buggy subscriber so others still fire', () => {
    const svc = new CrsService(makePort());
    const bad = vi.fn(() => {
      throw new Error('boom');
    });
    const good = vi.fn();
    svc.subscribe(bad);
    svc.subscribe(good);
    svc.resolveForScan({
      name: 'a.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    expect(good).toHaveBeenCalledTimes(2);
  });

  it('subscriberCount tracks add + remove accurately', () => {
    const svc = new CrsService(makePort());
    expect(svc.subscriberCount()).toBe(0);
    const u1 = svc.subscribe(() => {});
    const u2 = svc.subscribe(() => {});
    expect(svc.subscriberCount()).toBe(2);
    u1();
    expect(svc.subscriberCount()).toBe(1);
    u2();
    expect(svc.subscriberCount()).toBe(0);
  });
});

describe('CrsService.displayLabel', () => {
  it('formats EPSG + name when both are known', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({
      name: 'levee.laz',
      detected: NAD83_UTM_18N,
      source: 'las-vlr',
    });
    expect(svc.displayLabel()).toContain('EPSG:26918');
  });

  it('reads "Local coordinates" for a local-kind CRS', () => {
    const port = makePort();
    port.store.set('phone.ply', verified({
      epsg: null,
      kind: 'local',
      updatedAt: Date.now(),
    }));
    const svc = new CrsService(port);
    svc.resolveForScan({
      name: 'phone.ply',
      detected: undefined,
      source: 'las-vlr',
      identity: ID,
    });
    expect(svc.displayLabel()).toBe('Local coordinates');
  });

  it('reads "CRS unknown" when nothing was detected', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({
      name: 'mystery.laz',
      detected: undefined,
      source: 'las-vlr',
    });
    expect(svc.displayLabel()).toBe('CRS unknown');
  });
});

describe('CrsService — horizontal datum (single source of truth)', () => {
  // A file whose WKT preserves the NAD83(2011) realization, EPSG 26918.
  const NAD83_2011_18N: CrsInfo = {
    source: 'wkt',
    name: 'NAD83(2011) / UTM zone 18N',
    epsg: 26918,
    linearUnit: 'metre',
    linearUnitToMetres: 1,
    isGeographic: false,
    horizontalDatum: 'NAD83(2011)',
  };

  it('resolves the WKT datum, preserving the realization', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'a.copc.laz', detected: NAD83_2011_18N, source: 'copc-meta' });
    expect(svc.horizontalDatum()).toBe('NAD83(2011)');
  });

  it('fills the registry datum when the file declared none', () => {
    const svc = new CrsService(makePort());
    // NAD83_UTM_18N has no horizontalDatum; EPSG 26918 ⇒ registry NAD83.
    svc.resolveForScan({ name: 'b.copc.laz', detected: NAD83_UTM_18N, source: 'copc-meta' });
    expect(svc.horizontalDatum()).toBe('NAD83');
  });

  it('keeps the WKT datum when an override picks the SAME EPSG (never downgrade)', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'c.copc.laz', detected: NAD83_2011_18N, source: 'copc-meta' });
    const r = svc.setOverride({
      override: { epsg: 26918, kind: 'projected' },
      detected: NAD83_2011_18N,
      source: 'copc-meta',
    });
    expect(r?.horizontalDatum).toBe('NAD83(2011)'); // not collapsed to registry 'NAD83'
  });

  it('uses the registry datum when the override switches to a DIFFERENT EPSG', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'd.copc.laz', detected: NAD83_2011_18N, source: 'copc-meta' });
    // Reassigned to WGS84 / UTM 18N (32618) — the NAD83(2011) WKT no longer applies.
    const r = svc.setOverride({
      override: { epsg: 32618, kind: 'projected' },
      detected: NAD83_2011_18N,
      source: 'copc-meta',
    });
    expect(r?.horizontalDatum).toBe('WGS 84');
  });
});

// ── C1/C2: override CRS integrity (WKT + vertical fields) ────────────

/** A compound CRS: NAD83/UTM 18N horizontal + NAVD88 height, with a WKT. */
const COMPOUND_26918_NAVD88: CrsInfo = {
  source: 'wkt',
  name: 'NAD83 / UTM zone 18N + NAVD88 height',
  epsg: 26918,
  linearUnit: 'metre',
  linearUnitToMetres: 1,
  isGeographic: false,
  wkt: 'COMPD_CS["NAD83 / UTM zone 18N + NAVD88 height", PROJCS["NAD83 / UTM zone 18N", ...], VERT_CS["NAVD88 height", ...]]',
  verticalEpsg: 5703,
  verticalDatum: 'NAVD88',
  verticalUnitToMetres: 1,
};

describe('CrsService — override does not carry a stale WKT (C1)', () => {
  it('drops the detected WKT when the override chooses a DIFFERENT epsg', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'site.laz', detected: COMPOUND_26918_NAVD88, source: 'las-vlr' });
    // User rejects 26918 → chooses 32612 (WGS84 / UTM 12N).
    const r = svc.setOverride({
      override: { epsg: 32612, kind: 'projected' },
      detected: COMPOUND_26918_NAVD88,
      source: 'las-vlr',
    });
    expect(r?.epsg).toBe(32612);
    // The old WKT described 26918 — it must not travel with the new EPSG.
    expect(r?.wkt).toBeUndefined();
  });

  it('keeps the detected WKT when the override CONFIRMS the detected epsg', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'site.laz', detected: COMPOUND_26918_NAVD88, source: 'las-vlr' });
    const r = svc.setOverride({
      override: { epsg: 26918, kind: 'projected' },
      detected: COMPOUND_26918_NAVD88,
      source: 'las-vlr',
    });
    expect(r?.epsg).toBe(26918);
    expect(r?.wkt).toBe(COMPOUND_26918_NAVD88.wkt);
  });
});

describe('CrsService — override preserves vertical metadata (C2)', () => {
  it('a same-epsg confirmation keeps verticalEpsg/datum/unit', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'site.laz', detected: COMPOUND_26918_NAVD88, source: 'las-vlr' });
    const r = svc.setOverride({
      override: { epsg: 26918, kind: 'projected' },
      detected: COMPOUND_26918_NAVD88,
      source: 'las-vlr',
    });
    expect(r?.verticalEpsg).toBe(5703);
    expect(r?.verticalDatum).toBe('NAVD88');
    expect(r?.verticalUnitToMetres).toBe(1);
  });

  it('a horizontal-only override to a different epsg still preserves the vertical component', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'site.laz', detected: COMPOUND_26918_NAVD88, source: 'las-vlr' });
    const r = svc.setOverride({
      override: { epsg: 32612, kind: 'projected' },
      detected: COMPOUND_26918_NAVD88,
      source: 'las-vlr',
    });
    expect(r?.verticalEpsg).toBe(5703);
    expect(r?.verticalDatum).toBe('NAVD88');
  });
});

describe('CrsService — resolveFor resolves any cloud without mutating state', () => {
  it('applies a persisted override for a non-active dataset and leaves current() untouched', () => {
    const port = makePort();
    const svc = new CrsService(port);
    // Active scan is dataset A.
    svc.resolveForScan({ name: 'a.laz', detected: NAD83_UTM_18N, source: 'las-vlr' });
    // A persisted override exists for a DIFFERENT dataset B.
    port.set('b.laz', { epsg: 32612, kind: 'projected', detectedEpsg: 26918, detectedEpsgObserved: true, identity: ID, identityVersion: 2 });
    const before = svc.current();
    const resolvedB = svc.resolveFor({ name: 'b.laz', detected: NAD83_UTM_18N, source: 'las-vlr', identity: ID });
    // B resolves to its override…
    expect(resolvedB.epsg).toBe(32612);
    // …without disturbing the active scan (A) or its dataset key.
    expect(svc.current()).toBe(before);
    expect(svc.currentDatasetKey()).toBe('a.laz');
  });

  it('falls back to the detected CRS when no override applies', () => {
    const svc = new CrsService(makePort());
    const r = svc.resolveFor({ name: 'x.laz', detected: NAD83_UTM_18N, source: 'las-vlr' });
    expect(r.epsg).toBe(26918);
    expect(r.userConfirmed).toBe(false);
  });
});

// ── C3: "use detected" and "local" are distinct commands ────────────

describe('CrsService — detected vs local are distinct (C3)', () => {
  it("'detected' clears the override and falls back to the detected CRS", () => {
    const port = makePort();
    const svc = new CrsService(port);
    svc.resolveForScan({ name: 's.laz', detected: NAD83_UTM_18N, source: 'las-vlr' });
    // First pin a projected override, so there is something to clear.
    svc.setOverride({ override: { epsg: 32612, kind: 'projected' }, detected: NAD83_UTM_18N, source: 'las-vlr' });
    expect(svc.current()?.epsg).toBe(32612);
    // 'detected' clears it → back to the detected 26918.
    const r = svc.setOverride({ override: { epsg: null, kind: 'detected' }, detected: NAD83_UTM_18N, source: 'las-vlr' });
    expect(r?.epsg).toBe(26918);
    expect(r?.userConfirmed).toBe(false);
    expect(port.store.has('s.laz')).toBe(false); // cleared
  });

  it("'local' PERSISTS a genuine local-coordinates override (does not revert to detected)", () => {
    const port = makePort();
    const svc = new CrsService(port);
    svc.resolveForScan({ name: 's.laz', detected: NAD83_UTM_18N, source: 'las-vlr', identity: ID });
    const r = svc.setOverride({ override: { epsg: null, kind: 'local' }, detected: NAD83_UTM_18N, source: 'las-vlr' });
    expect(r?.kind).toBe('local');
    // The override is stored (not cleared)…
    expect(port.store.get('s.laz')?.kind).toBe('local');
    // …and survives a re-resolve of the same scan — it does NOT fall back to
    // the detected 26918 the way the old collided sentinel did.
    const reresolved = svc.resolveForScan({ name: 's.laz', detected: NAD83_UTM_18N, source: 'las-vlr', identity: ID });
    expect(reresolved.kind).toBe('local');
  });
});

describe('CrsService.setOverride — session-scoped (persist: false)', () => {
  const resolve = (svc: CrsService) =>
    svc.resolveForScan({ name: 's.laz', detected: undefined, source: 'las-vlr', identity: ID });

  it('applies the override to the active scan without writing to the persistent store', () => {
    const port = makePort();
    const svc = new CrsService(port);
    resolve(svc);
    const out = svc.setOverride({ override: { epsg: 2225, kind: 'projected' }, detected: undefined, source: 'las-vlr', persist: false });
    expect(out?.epsg).toBe(2225);
    expect(svc.current()?.epsg).toBe(2225);
    expect(port.store.size).toBe(0);
  });

  it('keeps applying it on a re-resolve of the same scan, and drops it when the scan is closed', () => {
    const port = makePort();
    const svc = new CrsService(port);
    resolve(svc);
    svc.setOverride({ override: { epsg: 2225, kind: 'projected' }, detected: undefined, source: 'las-vlr', persist: false });
    expect(resolve(svc).epsg).toBe(2225);
    svc.clear();
    expect(resolve(svc).kind).toBe('unknown');
    expect(port.store.size).toBe(0);
  });

  it('persists when the user keeps it (default persist) and the persisted record supersedes the session one', () => {
    const port = makePort();
    const svc = new CrsService(port);
    resolve(svc);
    svc.setOverride({ override: { epsg: 2225, kind: 'projected' }, detected: undefined, source: 'las-vlr', persist: false });
    svc.setOverride({ override: { epsg: 32613, kind: 'projected' }, detected: undefined, source: 'las-vlr' });
    expect(port.store.get('s.laz')?.epsg).toBe(32613);
    expect(resolve(svc).epsg).toBe(32613);
  });
});

describe('CrsService.setOverride for a scan that is not the active one', () => {
  const other = { name: 'other.laz', pointCount: 5, bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }), sourceOrigin: [1, 2, 3] };
  const pick = { override: { epsg: 32633, kind: 'projected' as const }, detected: undefined, source: 'user-override' as const, persist: false };

  it('resolves that scan with it and leaves the active one', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'active.laz', detected: NAD83_UTM_18N, source: 'las-vlr' });
    const before = svc.current();
    const revision = svc.crsRevision();
    expect(svc.setOverride({ ...pick, target: other })?.epsg).toBe(32633);
    expect(svc.current()).toEqual(before);
    expect(svc.crsRevision()).toBeGreaterThan(revision);
    expect(svc.resolveFor({ name: 'other.laz', detected: undefined, source: 'las-vlr', identity: datasetIdentity(other) }).epsg).toBe(32633);
  });

  it('applies to the active scan when that is the one named', () => {
    const svc = new CrsService(makePort());
    svc.resolveForScan({ name: 'other.laz', detected: undefined, source: 'las-vlr', identity: datasetIdentity(other) });
    svc.setOverride({ ...pick, target: other });
    expect(svc.current()?.epsg).toBe(32633);
  });
});
