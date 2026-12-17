/**
 * The Profile Workbench detail rows read the corridor width and the spans in
 * the Measurements panel's unit system. On a scan in US survey feet, 100 source
 * units of chainage read 100 US ft in imperial and 30.480 m in metric.
 */
import { describe, it, expect } from 'vitest';
import { prepareWorkbenchSection } from '../src/app/profileWorkbenchSection';
import type { ProfileSectionResult } from '../src/render/measure/profileSectionSeam';
import { PROFILE_ATTRIBUTE_BIT } from '../src/render/measure/profileSectionBuilder';
import { profileAxisUnit } from '../src/render/measure/profileAxes';

const US_FT = 1200 / 3937;
const USFT = profileAxisUnit(US_FT);

function recordingContext() {
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 0,
    globalAlpha: 1,
    font: '',
    textAlign: '',
    textBaseline: '',
    setTransform: (): void => {},
    clearRect: (): void => {},
    fillRect: (): void => {},
    beginPath: (): void => {},
    moveTo: (): void => {},
    lineTo: (): void => {},
    stroke: (): void => {},
    fillText: (): void => {},
  };
  return ctx;
}
class FakeCanvas {
  width = 0;
  height = 0;
  readonly ctx = recordingContext();
  readonly clientWidth: number;
  readonly clientHeight: number;
  constructor(clientWidth: number, clientHeight: number) {
    this.clientWidth = clientWidth;
    this.clientHeight = clientHeight;
  }
  getContext(): ReturnType<typeof recordingContext> {
    return this.ctx;
  }
}

/** A section of `count` returns, half ground (class 2), half vegetation (class 5). */
function mixedSection(count: number): ProfileSectionResult {
  const chainage = new Float32Array(count);
  const height = new Float64Array(count);
  const classification = new Uint8Array(count);
  const channelPresence = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    chainage[i] = (i / (count - 1)) * 100;
    height[i] = 1000 + (i / (count - 1)) * 10;
    classification[i] = i % 2 === 0 ? 2 : 5;
    channelPresence[i] = PROFILE_ATTRIBUTE_BIT.classification;
  }
  return {
    points: {
      count,
      chainage,
      height,
      lateralOffset: new Float32Array(count),
      sourceSlot: new Uint16Array(count),
      pointIndex: new Uint32Array(count),
      channelPresence,
      classification,
    },
    frame: null as never,
    band: 2,
    scope: 'static' as never,
    scopeLabel: 'One loaded layer.',
    streamingComplete: null,
    sources: [],
    generation: 1,
    aborted: false,
    skippedSlots: [],
    examined: count,
    withheld: { sourcePoints: count, withheldExcluded: 0, analysedPoints: count },
  } as unknown as ProfileSectionResult;
}

const row = (plot: ReturnType<typeof prepareWorkbenchSection>, label: string): string | undefined =>
  plot.view.detail?.find((r) => r.label === label)?.value;

function plot(spanUnits?: { system: 'metric' | 'imperial'; foot?: 'us' | 'intl' }) {
  return prepareWorkbenchSection({
    section: mixedSection(100),
    canvas: new FakeCanvas(640, 320) as never,
    horizontalUnit: USFT,
    verticalUnit: USFT,
    ...(spanUnits ? { spanUnits } : {}),
  });
}

describe('workbench detail spans follow the unit system', () => {
  it('reads US survey feet on an imperial US survey foot scan', () => {
    const p = plot({ system: 'imperial', foot: 'us' });
    expect(row(p, 'Returns chainage span (incl. end caps)')).toBe('100.00 US ft');
    expect(row(p, 'Height span')).toBe('10.000 US ft');
    expect(row(p, 'Corridor half-width')).toBe('2.0000 US ft');
  });

  it('reads metres in metric and with no unit system given', () => {
    for (const p of [plot({ system: 'metric', foot: 'us' }), plot()]) {
      expect(row(p, 'Returns chainage span (incl. end caps)')).toBe('30.480 m');
      expect(row(p, 'Height span')).toBe('3.0480 m');
    }
  });

  it('keeps a source figure when the unit is unverified', () => {
    const p = prepareWorkbenchSection({
      section: mixedSection(100),
      canvas: new FakeCanvas(640, 320) as never,
      horizontalUnit: profileAxisUnit(null),
      verticalUnit: profileAxisUnit(null),
      spanUnits: { system: 'imperial', foot: 'us' },
    });
    expect(row(p, 'Returns chainage span (incl. end caps)')).toBe('100.00 unit unverified');
  });
});
