/**
 * sectionMenuFocus.test.ts
 *
 * The Coordinate system and Provenance sections are drawn again by a pick in
 * one of their own menus. The menu that had the keyboard focus is replaced, so
 * the focus goes to the same menu of the new drawing, and a section that did
 * not have it never takes it. In the browser a removed element loses the focus
 * to the page; the stub below does the same.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCrsCoordinator } from '../src/app/crsCoordinator';
import { fingerprintFor, type CaptureType } from '../src/diagnostics/provenance';
import { CrsService } from '../src/geo/CrsService';
import { PointCloud } from '../src/model/PointCloud';
import { Inspector } from '../src/ui/Inspector';
import { memoryPort } from './helpers/crsTestKit';
import { fakeCallbacks, installInspectorFakeDom } from './helpers/inspectorLazyHarness';
import { FakeEl } from './support/measurePanelDom';

let page: FakeEl;
let focused: FakeEl | null = null;

beforeAll(() => {
  installInspectorFakeDom();
  FakeEl.prototype.focus = function focus(this: FakeEl): void { focused = this; };
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => (focused && page.contains(focused) ? focused : null) });
});
beforeEach(() => { focused = null; });

const active = (): FakeEl | null => document.activeElement as unknown as FakeEl | null;

/** An Inspector with a PLY open whose points show Z up, as `main.ts` wires it. */
async function openMesh() {
  const inspector = new Inspector(fakeCallbacks());
  page = (inspector as unknown as { element: FakeEl }).element;
  const crs = new CrsService(memoryPort());
  const coordinator = createCrsCoordinator({ crsService: crs, getViewer: () => ({ clouds: () => [] }) as never, isViewerReady: () => false, getActiveId: () => null, debug: true });
  inspector.upAxisSection = coordinator.upAxisSection;
  inspector.setOnCrsOverride(coordinator.handleCrsOverride);
  crs.subscribe((resolved) => { if (resolved) inspector.setCrs(resolved, crs.overrideSaveState(), crs.recordsNotRead()); });
  coordinator.refreshCrsForStaticCloud(new PointCloud({
    positions: new Float32Array(9), origin: [0, 0, 0], sourceFormat: 'ply', name: 'hall.ply', metadata: { upReading: 'z' } as unknown as PointCloud['metadata'],
  }) as never);
  const menu = (name: string): FakeEl | undefined => page.querySelectorAll('select').find((s) => s.getAttribute('aria-label') === name);
  await expect.poll(() => menu('Up axis')).toBeDefined();
  return {
    inspector, menu,
    pick: (name: string, value: string): void => { const m = menu(name)!; m.value = value; m.dispatchEvent({ type: 'change' }); },
  };
}

describe('a pick in the Coordinate system section', () => {
  it.each([['Up axis', 'y'], ['Up axis', 'z'], ['Coordinate reference system', '__local_m__'], ['Coordinate reference system', '32613']])('in %s (%s) keeps the focus on that menu', async (name, value) => {
    const { menu, pick } = await openMesh();
    const before = menu(name)!;
    before.focus();
    pick(name, value);
    const after = menu(name)!;
    expect(after === before).toBe(false);
    expect(active() === after).toBe(true);
  });

  it('takes no focus when it was elsewhere on the page or nowhere', async () => {
    const { pick } = await openMesh();
    pick('Up axis', 'y');
    expect(active()).toBeNull();
    const other = new FakeEl('button');
    page.append(other);
    other.focus();
    pick('Up axis', 'z');
    expect(active() === other).toBe(true);
  });
});

describe('a pick in the Provenance section', () => {
  it('keeps the focus on the capture type menu', async () => {
    const inspector = new Inspector(fakeCallbacks());
    page = (inspector as unknown as { element: FakeEl }).element;
    const draw = (type: CaptureType): void => inspector.setProvenance(fingerprintFor(type));
    inspector.setOnProvenanceOverride(draw);
    draw('unknown');
    const menu = (): FakeEl => page.querySelector('.olv-prov-override-select')!;
    await expect.poll(menu).toBeTruthy();
    const before = menu();
    before.focus();
    before.value = 'terrestrial';
    before.dispatchEvent({ type: 'change' });
    expect(menu() === before).toBe(false);
    expect(active() === menu()).toBe(true);
  });
});
