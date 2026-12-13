/**
 * spaceReportShellWiring.test.ts
 *
 * The scan route coordinator reads an absent `gatherKey` as one unchanging
 * set of layers and an absent `ownSource` as "skip the own-scan check", so
 * the space report would keep stale figures after a layer is hidden and
 * measure another layer's points under this scan's name. The coordinator
 * tests supply their own ports; these tests read the ports main.ts wires and
 * run them against a fake viewer, so removing the wiring fails here.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
const call = main.slice(main.indexOf('const routeCoordinator = createScanRouteCoordinator({'));
const geometry = call.slice(call.indexOf('  geometry: {'), call.indexOf('\n  },', call.indexOf('  geometry: {')));

/** The expression main.ts passes for `key` in the coordinator's geometry port. */
function port(key: string, next: string): string {
  const m = new RegExp(`${key}: (\\(\\) => .+?), ${next}`).exec(geometry);
  expect(m, `${key} is wired in main.ts`).not.toBeNull();
  return m![1];
}

type FakeViewer = {
  clouds: () => string[];
  getCloud: (id: string) => object | undefined;
  streamingCloud: { id: string } | null;
  gatherReads: (id: string) => boolean;
};
const evalPort = (expr: string, viewer: FakeViewer, active: string | null): (() => unknown) =>
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  new Function('viewer', 'scans', `return ${expr};`)(viewer, { activeExportTargetId: () => active }) as () => unknown;

describe('main.ts wires the space report geometry port', () => {
  const west = { name: 'west' }, east = { name: 'east' }, stream = { id: 'copc' };
  const read = new Set(['west', 'east']);
  const viewer: FakeViewer = {
    clouds: () => ['west', 'east'],
    getCloud: (id) => ({ west, east } as Record<string, object>)[id],
    streamingCloud: stream,
    gatherReads: (id) => read.has(id),
  };

  it('gatherKey lists the layers the gather reads, and changes when one is hidden', () => {
    const gatherKey = evalPort(port('gatherKey', '//'), viewer, 'east');
    expect(gatherKey()).toBe('west|east');
    read.delete('west');
    expect(gatherKey()).toBe('east');
    read.add('copc');
    expect(gatherKey()).toBe('east|copc');
    read.delete('copc');
    read.add('west');
  });

  it('sourceOf gives a layer by id, or the stream for its id', () => {
    const m = /sourceOf: (\(id\) => .+?), ownSource/.exec(geometry);
    expect(m, 'sourceOf is wired in main.ts').not.toBeNull();
    const sourceOf = new Function('viewer', `return ${m![1]};`)(viewer) as (id: string) => unknown;
    expect(sourceOf('west')).toBe(west);
    expect(sourceOf('copc')).toBe(stream);
    expect(sourceOf('gone')).toBeNull();
  });

  it("ownSource is the active scan's own layer, or the stream when the stream is active", () => {
    expect(evalPort(port('ownSource', 'gatherKey'), viewer, 'east')()).toBe(east);
    expect(evalPort(port('ownSource', 'gatherKey'), viewer, 'copc')()).toBe(stream);
    expect(evalPort(port('ownSource', 'gatherKey'), viewer, null)()).toBeNull();
  });

  it('an active scan change asks the coordinator to measure the report again', () => {
    expect(main).toMatch(/scans\.onActiveChange\(\(\) => \{[^}]*routeCoordinator\.remeasureForClip\(\);/);
  });
});
