/**
 * tilesetDracoStep.test.ts — a streamed tileset with Draco-compressed tiles
 * states its position quantisation step.
 *
 * Draco stores positions on a quantisation grid. A static Draco file states
 * the step on the Project card and in the Scan Report. A streamed tileset
 * decodes its tiles one at a time, so the step is known only after the first
 * Draco tile and can grow. These cases pin the decoder's change signal, the
 * report row, and the open path that wires the two together.
 */

import { describe, it, expect, vi } from 'vitest';
import { openRemoteTileset, tilesetDracoStepNotice } from '../src/app/openTilesetLayer';
import { runStreamingModules, streamingDracoStepRows, type StreamingReportCloud } from '../src/app/streamingScanReport';
import { spatialContextFrom } from '../src/geo/SpatialContext';
import { PntsChunkDecoder, type PntsDecodeMetadata } from '../src/io/tiles3d/pntsDecode';
import type { DracoPositionStep } from '../src/model/PointCloud';
import { dracoPntsTile, encodePntsDraco } from './helpers/dracoPnts';

/** Six points spanning 3 x 1.5 x 0.75: Draco quantises over the largest extent, 3. */
const positions = new Float32Array([
  0, 0, 0,
  3, 0.25, 0.5,
  1.25, 1.5, 0.75,
  2.5, 0.75, 0.125,
  0.5, 1.125, 0.375,
  1.75, 0.5, 0.625,
]);
const POINTS = positions.length / 3;
const step14 = 3 / (2 ** 14 - 1);

const scaled = (sx: number, sy = sx, sz = sx): PntsDecodeMetadata => ({
  format: 'pnts',
  tileTransform: [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1],
  renderOrigin: [0, 0, 0],
});

describe('PntsChunkDecoder: the Draco step change signal', () => {
  it('reports the first step and each later change, and nothing for a smaller step', async () => {
    const encoded = await encodePntsDraco({ positions });
    const seen: DracoPositionStep[] = [];
    const decoder = new PntsChunkDecoder({ onDracoPositionStep: (s) => seen.push(s) });
    await decoder.decode(dracoPntsTile(encoded, POINTS), scaled(2));
    expect(seen).toHaveLength(1);
    expect(seen[0].step).toBeCloseTo(2 * step14, 12);
    // The same placement again changes nothing.
    await decoder.decode(dracoPntsTile(encoded, POINTS), scaled(2));
    // A smaller placed step leaves the largest as it was, but differs by axis.
    await decoder.decode(dracoPntsTile(encoded, POINTS), scaled(1));
    expect(seen).toHaveLength(2);
    expect(seen[1]).toEqual({ step: seen[0].step, largestAxis: true });
    await decoder.decode(dracoPntsTile(encoded, POINTS), scaled(1));
    expect(seen).toHaveLength(2);
    await decoder.decode(dracoPntsTile(encoded, POINTS), scaled(4));
    expect(seen).toHaveLength(3);
    expect(seen[2].step).toBeCloseTo(4 * step14, 12);
  });

  it('stays silent for a tile with unquantised Draco positions', async () => {
    const encoded = await encodePntsDraco({ positions, positionBits: 0 });
    const onDracoPositionStep = vi.fn();
    await new PntsChunkDecoder({ onDracoPositionStep }).decode(dracoPntsTile(encoded, POINTS), scaled(1));
    expect(onDracoPositionStep).not.toHaveBeenCalled();
  });
});

describe('the streaming Scan Report row', () => {
  const base = {
    kind: '3dtiles',
    name: 'tileset.json',
    sourcePointCount: null,
  } as unknown as StreamingReportCloud;

  it('states the largest step of the tiles decoded so far', () => {
    const rows = runStreamingModules(
      { ...base, dracoPositionStep: () => ({ step: 0.000183, largestAxis: false }) },
      spatialContextFrom(null),
    );
    const row = rows.find((r) => r.label === 'Draco position step');
    expect(row?.value).toBe('0.000183 m, largest of the tiles decoded so far');
    expect(row?.status).toBe('info');
  });

  it('has no row while no tile was quantised, or on a source with no Draco getter', () => {
    expect(streamingDracoStepRows({ dracoPositionStep: () => undefined })).toEqual([]);
    expect(streamingDracoStepRows({})).toEqual([]);
  });

  it('words the one-time notice from the step', () => {
    expect(tilesetDracoStepNotice({ step: 0.0476, largestAxis: true })).toBe(
      'This tileset stores Draco-quantised positions: step 0.0476 m (largest axis) on the tiles decoded so far. ' +
        'The Scan Report states the largest step as more tiles load.',
    );
  });
});

const BOX_DOC = JSON.stringify({
  asset: { version: '1.0' },
  geometricError: 100,
  root: {
    boundingVolume: { box: [0, 0, 0, 10, 0, 0, 0, 10, 0, 0, 0, 10] },
    geometricError: 50,
    refine: 'REPLACE',
    content: { uri: 'r.pnts' },
  },
});

/** Deps thin enough to open with, capturing the decoder the open builds. */
function deps(onAttach?: (decoder: PntsChunkDecoder) => Promise<void>) {
  const viewer: Record<string, unknown> = {
    streamingCloud: null,
    hasStreamingCloud: false,
    clouds: () => [],
    setMode: vi.fn(),
    frameAll: vi.fn(),
    measure: { clear: vi.fn(), claimUnowned: vi.fn() },
    annotate: { clear: vi.fn(), claimUnowned: vi.fn() },
    availableImageExportModes: () => new Map(),
  };
  let decoder: PntsChunkDecoder | null = null;
  viewer.attachStreamingCloud = vi.fn(async (cloud: unknown, d: PntsChunkDecoder) => {
    decoder = d;
    viewer.streamingCloud = cloud;
    await onAttach?.(d);
  });
  const setReport = vi.fn();
  const showToast = vi.fn();
  return {
    setReport,
    showToast,
    viewer,
    decoder: () => decoder as PntsChunkDecoder | null,
    d: {
      isLoading: () => false,
      setLoading: () => {},
      viewerReady: Promise.resolve(),
      getViewer: () => viewer,
      getStreamingQuality: () => 'balanced',
      getStreamingBenchmark: () => null,
      isPhone: () => false,
      showToast,
      debug: false,
      closeStreaming: () => {},
      clearOpenStaticLayers: () => {},
      startStreamingStatusPolling: () => {},
      revealStreamingChrome: () => {},
      stage: { hideEmptyState: () => {} },
      inspector: { setReport, setStreamingMode: vi.fn() },
      setLastStreamingReportCloud: vi.fn(),
      runStreamingModules: (c: StreamingReportCloud) => runStreamingModules(c, spatialContextFrom(null)),
      classLegendPanel: {
        getVisibility: () => ({ isFiltered: () => false }),
        setClasses: vi.fn(),
        hide: vi.fn(),
      },
      hideReclassifyUi: vi.fn(),
      syncInspectClassScope: vi.fn(),
      exportPanel: {
        setImageExportEnabled: vi.fn(),
        setImageExportAvailability: vi.fn(),
        setStreamingMode: vi.fn(),
      },
      bookmarks: { clear: vi.fn() },
      revealAnalysePanel: vi.fn(),
      prewarmExportStudio: vi.fn(),
      refreshViewsUI: vi.fn(),
      inspectorCards: { refreshProvenanceFromStreaming: () => {} },
      crsCoordinator: { refreshCrsForStreamingCloud: () => {} },
      streamingPanel: {
        setColorModes: vi.fn(),
        setQuality: () => {},
        setSourceUrl: () => {},
        setPhase: () => {},
        setSummary: vi.fn(),
        show: vi.fn(),
      },
      dropZone: {
        setOpening: () => {},
        setCancelHandler: () => {},
        setProgress: () => {},
        setError: vi.fn(),
      },
    },
  };
}

async function open(t: ReturnType<typeof deps>): Promise<void> {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    if (String(input).endsWith('tileset.json')) {
      return new Response(BOX_DOC, { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(new ArrayBuffer(0), { status: 404 });
  }) as unknown as typeof fetch;
  try {
    await openRemoteTileset('https://host.example/d/tileset.json', undefined, t.d as never);
  } finally {
    globalThis.fetch = realFetch;
  }
}

const stepRow = (call: unknown[] | undefined): string | undefined =>
  ((call?.[0] as { label: string; value: string }[] | undefined) ?? []).find((r) => r.label === 'Draco position step')?.value;

describe('the tileset open states the step of 32-bit positions', () => {
  const floatTile = (east: number): ArrayBuffer => {
    let json = JSON.stringify({ POINTS_LENGTH: 1, POSITION: { byteOffset: 0 } });
    while ((28 + json.length) % 8 !== 0) json += ' ';
    const buf = new ArrayBuffer(28 + json.length + 12);
    const v = new DataView(buf);
    [0x73746e70, 1, buf.byteLength, json.length, 12, 0, 0].forEach((n, i) => v.setUint32(i * 4, n, true));
    new Uint8Array(buf, 28).set(new TextEncoder().encode(json));
    v.setFloat32(28 + json.length, east, true);
    return buf;
  };
  const storedRow = (t: ReturnType<typeof deps>): string | undefined =>
    (t.setReport.mock.calls.at(-1)?.[0] as { label: string; value: string }[]).find((r) => r.label === 'Stored position step')?.value;

  it('gives the source and the Scan Report the step of the tiles decoded so far', async () => {
    const t = deps();
    await open(t);
    await t.decoder()!.decode(floatTile(200), scaled(1));
    expect(storedRow(t)).toBeUndefined();
    await t.decoder()!.decode(floatTile(400000), scaled(1));
    expect(storedRow(t)).toBe('0.0313 source units (largest)');
    expect((t.viewer.streamingCloud as { sourceFloat32?: { step: number[] } }).sourceFloat32?.step[0]).toBe(0.03125);
  });
});

describe('the tileset open states the Draco step', () => {
  it('republishes the Scan Report and announces the step once when a Draco tile decodes', async () => {
    const t = deps();
    await open(t);
    expect(stepRow(t.setReport.mock.calls.at(-1))).toBeUndefined();
    const decoder = t.decoder();
    expect(decoder).not.toBeNull();
    const encoded = await encodePntsDraco({ positions });
    await decoder!.decode(dracoPntsTile(encoded, POINTS), scaled(1));
    expect(stepRow(t.setReport.mock.calls.at(-1))).toBe(
      `${step14.toPrecision(3)} m, largest of the tiles decoded so far`,
    );
    const notices = () => t.showToast.mock.calls.filter((c) => /Draco-quantised/.test(String(c[0])));
    expect(notices()).toHaveLength(1);
    // A larger step republishes the row, flagged because the tiles differ;
    // the notice is not repeated.
    await decoder!.decode(dracoPntsTile(encoded, POINTS), scaled(2));
    expect(stepRow(t.setReport.mock.calls.at(-1))).toBe(
      `${(2 * step14).toPrecision(3)} m (largest axis), largest of the tiles decoded so far`,
    );
    expect(notices()).toHaveLength(1);
  });

  it('states a step decoded before the commit in the first report', async () => {
    const encoded = await encodePntsDraco({ positions });
    const t = deps(async (d) => {
      await d.decode(dracoPntsTile(encoded, POINTS), scaled(1));
    });
    await open(t);
    expect(stepRow(t.setReport.mock.calls[0])).toBe(`${step14.toPrecision(3)} m, largest of the tiles decoded so far`);
    expect(t.showToast.mock.calls.filter((c) => /Draco-quantised/.test(String(c[0])))).toHaveLength(1);
  });

  it('writes nothing once another scan has replaced the layer', async () => {
    const t = deps();
    await open(t);
    const reports = t.setReport.mock.calls.length;
    t.viewer.streamingCloud = { other: true };
    const encoded = await encodePntsDraco({ positions });
    await t.decoder()!.decode(dracoPntsTile(encoded, POINTS), scaled(1));
    expect(t.setReport.mock.calls.length).toBe(reports);
    expect(t.showToast.mock.calls.filter((c) => /Draco-quantised/.test(String(c[0])))).toHaveLength(0);
  });
});
