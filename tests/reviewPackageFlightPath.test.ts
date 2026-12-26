/**
 * reviewPackageFlightPath.test.ts: a review package carries the shown flight
 * path in its packaged session. Opening the package hands that session to the
 * session loader, which draws the path again with the same positions and the
 * same notice as a session file. A package without a path opens with none.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { FakeEl } from './support/measurePanelDom';
import { serializeSession, parseSession, MAX_SESSION_FLIGHT_PATH_POINTS, type InspectionSession, type SessionFlightPath } from '../src/io/session';
import { assembleReviewPackage, PACKAGED_SESSION_PATH } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';
import { openReviewPackage } from '../src/review/openPackage';
import { rememberCloudFile } from '../src/io/sourceFiles';
import type { ReviewShell } from '../src/app/reviewPackageWiring';

vi.mock('../src/app/flightPathPlacement', () => ({ placeFlightPath: () => ({ ok: true, verts: new Float32Array(6), apart: false }) }));
vi.mock('../src/render/FlightPathOverlay', () => ({
  FlightPathOverlay: class { show(): void {} hide(): void {} dispose(): void {} },
}));
vi.mock('../src/ui/flightPathDialog', () => ({ openFlightPathDialog: () => {} }));

import { restoreFlightPathFromSession, flightPathForSession, removeFlightPath } from '../src/app/flightPathWiring';

const body = new FakeEl('body');
beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag), body };
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
});
beforeEach(() => removeFlightPath());

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };
const scanBytes = new Uint8Array(2048).map((_, i) => (i * 5) % 251);

const flight: SessionFlightPath = {
  name: 'survey.csv',
  runs: [[500100.25, 4200300.5, 812.125, 500110.75, 4200310, 813.5], [500120, 4200320.25, 814, 500130.5, 4200330, 815.25, 500140, 4200340.75, 816]],
  skipped: 1,
  skippedLines: [4],
};

function sessionJson(withPath: boolean): string {
  return serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [],
    annotations: [{ id: 'a1', title: 'Crack', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 'L1', cameraState: { position: [0, 0, 9], target: [0, 0, 0] } }],
    ...(withPath ? { flightPath: flight } : {}),
  } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
}

async function packageBlob(withPath: boolean): Promise<Blob> {
  const { input } = await assembleReviewPackage({
    title: 'North wall', project: {}, createdAt: '2026-12-14T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson: sessionJson(withPath), findings: [{ id: 'a1', choice: { kind: 'snapshot' } }],
    sources: [{ id: 'L1', name: 'north.laz', sha256: await sha256OfBytes(scanBytes), file: new File([scanBytes], 'north.laz') }],
    includeScans: true, report: null, overview: null, attachmentBlob: () => undefined,
  });
  return (await buildReviewPackage(input)).blob;
}

/**
 * The shell's session import, reduced to the flight path step of
 * `src/app/sessionIo.ts`: parse the file, and when it holds a path, draw it
 * through the session restore.
 */
function shell(toasts: string[]) {
  const imported: string[] = [];
  const clouds = new Map<string, object>();
  const s: ReviewShell = {
    viewer: {
      clouds: () => [...clouds.keys()],
      getCloud: (id: string) => clouds.get(id),
      annotate: { attachments: { put: () => {}, get: () => undefined }, select: () => {} },
    } as unknown as ReviewShell['viewer'],
    stableIdFor: () => 'L1',
    sessionJson: async () => ({ refused: 'unused' }),
    report: async () => [],
    measurementFigure: async () => [],
    heldComparison: () => null,
    handleFile: async (f: File) => { const cloud = { name: f.name }; rememberCloudFile(cloud, f); clouds.set(`c${clouds.size}`, cloud); },
    importSession: async (f: File) => {
      const text = await f.text();
      imported.push(text);
      const session = parseSession(text);
      const fp = { viewer: { getCloud: () => undefined, derivedLayerHost: () => ({}) }, activeScanId: () => null, crsService: {}, toast: () => {} } as never;
      if (session.flightPath) toasts.push(`Session restored. ${restoreFlightPathFromSession(fp, session.flightPath)}`);
      return true;
    },
    applyView: () => {},
    savedViewFrom: (_file: File, i: number) => i,
    toast: () => {},
    setBusy: () => {},
  };
  return { s, imported };
}

async function openAndRestore(blob: Blob, s: ReviewShell): Promise<void> {
  const { openReviewPackageFile } = await import('../src/app/reviewPackageWiring');
  await openReviewPackageFile(new File([blob], 'north.olvreview'), s);
  const root = body.children.at(-1)!;
  root.querySelectorAll('button').find((b) => b.textContent === 'Open included scan')!.click();
  await settle();
}

describe('a review package with a flight path', () => {
  it('keeps the path in the packaged session', async () => {
    const pkg = await openReviewPackage(await packageBlob(true));
    const r = await pkg.readArtifact(PACKAGED_SESSION_PATH);
    expect(r.ok).toBe(true);
    const text = new TextDecoder().decode((r as { bytes: Uint8Array }).bytes);
    expect(parseSession(text).flightPath).toEqual(flight);
  });

  it('draws the path again on open, with the same positions and the session notice', async () => {
    const toasts: string[] = [];
    const { s, imported } = shell(toasts);
    await openAndRestore(await packageBlob(true), s);
    expect(imported).toHaveLength(1);
    expect(flightPathForSession()).toEqual(flight);
    expect(toasts).toEqual(['Session restored. survey.csv: 5 positions in 2 parts, drawn in file order. 1 row was skipped (line 4), with an X, Y or Z that cannot be read or more fields than the header names. The path breaks there.']);
  });

  it('opens a package without a path as before: no path, no notice', async () => {
    const toasts: string[] = [];
    const { s, imported } = shell(toasts);
    await openAndRestore(await packageBlob(false), s);
    expect(imported).toHaveLength(1);
    expect(JSON.parse(imported[0]!).flightPath).toBeUndefined();
    expect(flightPathForSession()).toBeNull();
    expect(toasts).toEqual([]);
  });

  it('refuses to build a package whose path is over the session cap', async () => {
    const doc = JSON.parse(sessionJson(true));
    doc.flightPath.runs = [new Array((MAX_SESSION_FLIGHT_PATH_POINTS + 1) * 3).fill(0)];
    await expect(assembleReviewPackage({
      title: 'North wall', project: {}, createdAt: '2026-12-14T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
      sessionJson: JSON.stringify(doc), findings: [{ id: 'a1', choice: { kind: 'snapshot' } }],
      sources: [{ id: 'L1', name: 'north.laz', sha256: await sha256OfBytes(scanBytes), file: null }],
      includeScans: false, report: null, overview: null, attachmentBlob: () => undefined,
    })).rejects.toThrow(/positions/);
  });
});
