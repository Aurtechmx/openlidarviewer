/**
 * Sun shading is part of the render settings a session saves: strength, sun
 * direction and sun height. A restore applies them through the sun shading
 * controller, at once when it is mounted and when it mounts otherwise. A
 * malformed block is ignored, and a session without one leaves the shading as
 * it is.
 */

import { describe, expect, it, vi } from 'vitest';
import { parseSession, serializeSession, type SessionRenderSettings } from '../src/io/session';
import { createViewStateCoordinator, type ViewStateCoordinatorDeps, type ViewStateViewer } from '../src/app/viewStateCoordinator';
import { bindSunShading, sunShadingSession } from '../src/app/sunShadingSession';
import type { SunSettings } from '../src/render/sunShading/sunTable';

const RENDER: SessionRenderSettings = { pointSize: 2, edlEnabled: true, edlStrength: 0.4, pointSizeMode: 'adaptive', antialiasing: true };

function roundTrip(render: unknown): SessionRenderSettings | undefined {
  const json = serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [], render: render as SessionRenderSettings });
  return parseSession(json).render;
}

/** A controller stand-in that records what it was set to. */
function liveShading(start: SunSettings) {
  let settings = start;
  const set = vi.fn((patch: Partial<SunSettings>) => { settings = { ...settings, ...patch }; });
  return { get settings() { return settings; }, set };
}

function coordinator(sun: ViewStateCoordinatorDeps['sunShading']) {
  const viewer = {
    pointSize: 2, edlEnabled: true, edlStrength: 0.4, pointSizeMode: 'adaptive', antialiasing: true,
    twoFingerTwistEnabled: true, splatMode: 'classic', hasStreamingCloud: false,
    clouds: () => [], getCloud: () => undefined, streamingCloud: null, activeColorMode: () => 'elevation',
    getClip: () => null, getCameraState: () => ({}),
    setPointSize: () => {}, setPointSizeMode: () => {}, setEdlEnabled: () => {}, setEdlStrength: () => {}, setAntialiasing: () => {},
  } as unknown as ViewStateViewer;
  return createViewStateCoordinator({
    getViewer: () => viewer,
    inspector: { syncRendering: () => {}, restoreElevationFilter: () => {}, restoreIntensityFilter: () => {}, setViews: () => {} },
    classLegend: { getVisibility: () => ({ hiddenCodes: () => [] }), applyFilter: () => {} },
    clipPanel: { setVisible: () => {}, setState: () => {}, clear: () => {} },
    bookmarks: { add: () => '', get: () => undefined, names: () => [] },
    hasScan: () => false,
    getActiveScanId: () => null,
    getPointFilters: () => ({ elevation: null, intensity: null }),
    onElevationFilterRestored: () => {},
    onIntensityFilterRestored: () => {},
    sunShading: sun,
  });
}

describe('sun shading in the session render settings', () => {
  it('round-trips strength, sun direction and sun height', () => {
    const sunShading = { strength: 0.6, azimuthDeg: 135, altitudeDeg: 30 };
    expect(roundTrip({ ...RENDER, sunShading })).toEqual({ ...RENDER, sunShading });
  });

  it('keeps values inside the control ranges', () => {
    expect(roundTrip({ ...RENDER, sunShading: { strength: 3, azimuthDeg: 370, altitudeDeg: 100 } })!.sunShading)
      .toEqual({ strength: 1, azimuthDeg: 10, altitudeDeg: 85 });
  });

  it('ignores a malformed block and keeps the other render settings', () => {
    for (const bad of [{ strength: 'x', azimuthDeg: 135, altitudeDeg: 30 }, { strength: 0.5, azimuthDeg: 135 }, 'on', [0.5, 135, 30], null]) {
      const r = roundTrip({ ...RENDER, sunShading: bad });
      expect(r).toEqual(RENDER);
      expect(r).not.toHaveProperty('sunShading');
    }
  });

  it('a render block with no sun shading reads back without it', () => {
    expect(roundTrip(RENDER)).not.toHaveProperty('sunShading');
  });

  it('is captured from the live controller and re-applied through it', () => {
    const live = liveShading({ strength: 0.4, azimuthDeg: 200, altitudeDeg: 20 });
    bindSunShading(live);
    const c = coordinator(sunShadingSession);
    expect(c.capture().render!.sunShading).toEqual({ strength: 0.4, azimuthDeg: 200, altitudeDeg: 20 });
    c.apply({ render: { ...RENDER, sunShading: { strength: 0.8, azimuthDeg: 90, altitudeDeg: 60 } } });
    expect(live.set).toHaveBeenLastCalledWith({ strength: 0.8, azimuthDeg: 90, altitudeDeg: 60 });
    bindSunShading(null);
  });

  it('a session without sun shading leaves the shading as it is', () => {
    const live = liveShading({ strength: 0.4, azimuthDeg: 200, altitudeDeg: 20 });
    bindSunShading(live);
    coordinator(sunShadingSession).apply({ render: RENDER });
    expect(live.set).not.toHaveBeenCalled();
    expect(live.settings).toEqual({ strength: 0.4, azimuthDeg: 200, altitudeDeg: 20 });
    bindSunShading(null);
  });

  it('settings restored before the controls mount are applied when they mount', () => {
    const c = coordinator(sunShadingSession);
    expect(c.capture().render).not.toHaveProperty('sunShading');
    c.apply({ render: { ...RENDER, sunShading: { strength: 0.5, azimuthDeg: 45, altitudeDeg: 25 } } });
    // Saved again before the controls mount, the restored values are kept.
    expect(c.capture().render!.sunShading).toEqual({ strength: 0.5, azimuthDeg: 45, altitudeDeg: 25 });
    const live = liveShading({ strength: 0, azimuthDeg: 315, altitudeDeg: 45 });
    bindSunShading(live);
    expect(live.settings).toEqual({ strength: 0.5, azimuthDeg: 45, altitudeDeg: 25 });
    bindSunShading(null);
  });
});
