/**
 * tests/sessionSaveHistoryCap.test.ts
 *
 * Save session leaves out an analysis history above the size the reader keeps
 * and the save says so, naming the scan. A history under the cap is written
 * and the save says nothing about it.
 */

import { describe, it, expect } from 'vitest';
import * as sessionIo from '../src/io/session';
import { parseSession, MAX_MANIFEST_BYTES } from '../src/io/session';
import { serializeActiveSession, serializePackagedSession, type SessionSnapshotDeps, type SessionWriterModules } from '../src/app/sessionSnapshot';

function modules(manifest: unknown): SessionWriterModules {
  return {
    ...sessionIo,
    buildExportProvenance: (() => ({})) as never,
    processingManifestFromProvenance: (() => manifest) as never,
  };
}

function deps(withheld: string[]): SessionSnapshotDeps {
  const viewer = {
    streamingCloud: null, clouds: () => [],
    measure: { unitSystem: 'metric', getMeasurements: () => [] },
    annotate: { getAnnotations: () => [] },
  };
  const cloud = {
    name: 'site.laz', pointCount: 10, sourceFormat: 'las', sourceOrigin: [0, 0, 0],
    bounds: () => ({ min: [0, 0, 0], max: [1, 1, 1] }),
  };
  return {
    getViewer: () => viewer as never,
    activeCloud: () => cloud as never,
    analysedResult: () => ({}) as never,
    verticalUnitToMetres: () => null,
    captureViewState: () => ({}) as never,
    savedViews: () => [],
    origin: () => [0, 0, 0],
    crs: () => null,
    layerGroups: () => [],
    onWithheld: (s) => { withheld.push(s); },
    appVersion: 'test',
  };
}

describe('analysis history size cap on Save session', () => {
  it('leaves out a history above the cap and names the scan', () => {
    const withheld: string[] = [];
    const big = { ops: ['x'.repeat(MAX_MANIFEST_BYTES)] };
    const text = serializeActiveSession(modules(big), deps(withheld));
    expect(parseSession(text).processingManifest).toBeUndefined();
    expect('processingManifest' in JSON.parse(text)).toBe(false);
    expect(withheld).toHaveLength(1);
    expect(withheld[0]).toContain('analysis history');
    expect(withheld[0]).toContain('site.laz');
    expect(withheld[0]).toContain('4 MB');
  });

  it('writes a history under the cap and says nothing about it', () => {
    const withheld: string[] = [];
    const small = { ops: ['x'] };
    const text = serializeActiveSession(modules(small), deps(withheld));
    expect(parseSession(text).processingManifest).toEqual(small);
    expect(withheld).toEqual([]);
  });
});

describe('the session of a review package', () => {
  it('reports what it leaves out, as a save does, and nothing when it leaves nothing out', () => {
    const big = { ops: ['x'.repeat(MAX_MANIFEST_BYTES)] };
    const saved: string[] = [];
    serializeActiveSession(modules(big), deps(saved));
    const packaged: string[] = [];
    serializePackagedSession(modules(big), deps([]), (s) => { packaged.push(s); });
    expect(packaged).toHaveLength(1);
    expect(packaged).toEqual(saved);
    const none: string[] = [];
    serializePackagedSession(modules({ ops: [] }), deps([]), (s) => { none.push(s); });
    expect(none).toEqual([]);
  });
});
