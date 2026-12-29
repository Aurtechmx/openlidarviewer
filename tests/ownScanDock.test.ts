/**
 * ownScanDock.test.ts
 *
 * The Profile Workbench, its ground comparison and the profile sheet of a
 * profile on one of two scans that share no frame. They show the returns of
 * the scan the profile was drawn on, as with that scan alone.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/ui/ResultFocus', () => ({ openResultFocus: () => {} }));
/** What the Measurements panel hands the workbench. */
let handed: Parameters<typeof import('../src/app/profileWorkbenchRuntime').createProfileWorkbenchRuntime>[0];
vi.mock('../src/app/profileWorkbenchRuntime', async (importActual) => {
  const real = await importActual<typeof import('../src/app/profileWorkbenchRuntime')>();
  return { ...real, createProfileWorkbenchRuntime: (d: typeof handed) => { handed = d; return real.createProfileWorkbenchRuntime(d); } };
});

import { createMeasurePanelMount } from '../src/app/measurePanelMount';
import { compareSectionGround, groundCompareStale } from '../src/app/profileGroundCompare';
import { beginReturnsSection, finishReturnsSection } from '../src/app/profileReturnsExport';
import { profileSheetExtras } from '../src/app/profileSheetExtras';
import { sectionOnDatum } from '../src/app/profileWorkbenchSection';
import { PointCloud } from '../src/model/PointCloud';
import { compareGroundMethods } from '../src/terrain/ground/groundMethodComparison';
import { FakeEl, installFakeDom, uninstallFakeDom } from './support/measurePanelDom';
import { AT, COLORADO_FEET, gridScan, ownScanScene, PILE_LINE, pileScan, UTM33 } from './support/ownScanScene';

const page = globalThis as unknown as Record<string, unknown>;
beforeAll(() => {
  installFakeDom({ ns: true, docListeners: true });
  page.requestAnimationFrame = (fn: () => void) => setTimeout(fn, 0);
  page.window = { addEventListener: () => {}, removeEventListener: () => {}, innerWidth: 1440, innerHeight: 900, devicePixelRatio: 1, matchMedia: () => ({ matches: false }) };
});
afterAll(() => {
  uninstallFakeDom();
  delete page.requestAnimationFrame;
  delete page.window;
});

/** pile.las with every return in class 2 of its file, and a profile over the pile; `beside` opens survey.las first. */
function profiled(beside: boolean) {
  const s = ownScanScene();
  if (beside) s.open(gridScan('survey.las', AT.utm33, UTM33));
  const from = pileScan('pile.las', AT.colorado, COLORADO_FEET);
  const p = s.open(new PointCloud({ positions: from.positions, origin: from.origin, sourceFormat: 'las', name: from.name, metadata: from.metadata, classification: new Uint8Array(from.pointCount).fill(2) }));
  return { s, m: s.draw(p, 'profile', PILE_LINE) };
}

/** Wait for `done`, a turn at a time: Expand answers through two chunks and the walk is spread over frames. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !done(); i++) await new Promise((r) => setTimeout(r, 0));
}

/** Press Expand on the profile's row, and give the status line of the dock once the section is read. */
async function dock({ s }: ReturnType<typeof profiled>): Promise<string> {
  const app = new FakeEl('div'), stage = new FakeEl('div');
  app.clientHeight = 900;
  app.append(stage);
  const mount = createMeasurePanelMount({
    getViewer: () => s.viewer, crsService: s.crs, getExportPanel: () => ({ refresh: () => {} }), exportSession: () => {}, handleFile: () => {}, recordUsage: () => {},
    workbenchStage: { root: stage as unknown as HTMLElement },
  });
  mount.bindUnitFrames({ activeId: s.active, clouds: () => s.viewer.clouds(), cloud: (id) => s.viewer.getCloud(id), stableIdFor: s.stableIdFor });
  await mount.ensure();
  mount.refresh();
  (mount.panel!.element as unknown as FakeEl).querySelector('button.olv-mp-open-workbench')!.dispatchEvent({ type: 'click', stopPropagation: () => {} });
  const status = (): string => app.querySelector('div.olv-workbench-status')?.textContent ?? '';
  await until(() => /returns\.$/.test(status()));
  return status();
}

describe('a profile beside a scan in another coordinate system', () => {
  it('shows the returns of its own scan in the Profile Workbench', async () => {
    const alone = await dock(profiled(false));
    expect(alone).toMatch(/^Showing \d+ returns\.$/);
    expect(await dock(profiled(true))).toBe(alone);
  });

  /** Heights relative to the first one. The scene has a datum only while one scan is open, so beside survey.las the heights are not on it. */
  const rises = (heights: ArrayLike<number>): number[] => Array.from(heights, (h) => Math.round((h - heights[0]!) * 1e6) / 1e6);

  it('compares the ground of its own scan', async () => {
    const compared = [];
    for (const beside of [false, true]) {
      const at = profiled(beside), { id } = at.m;
      await dock(at);
      const ports = handed.returns!, before = beginReturnsSection(ports, id);
      const section = sectionOnDatum(at.s.seam.section(handed.scene.profile(id)!)!, handed.scene.heightDatum!() ?? 0);
      const inputs = { id, section, snapshot: finishReturnsSection(ports, id, before, '2026-12-27T00:00:00.000Z') };
      expect(groundCompareStale(ports, inputs)).toBeNull();
      const got = (await compareSectionGround(ports, { ...inputs, signal: new AbortController().signal, run: async (r) => compareGroundMethods(r) }))!;
      compared.push([got.scanName, got.returns, got.publisherReturns, got.olvReturns, rises(got.publisher), rises(got.olv)]);
    }
    expect(compared[0]!.slice(0, 3)).toEqual(['pile.las', 1681, 1681]);
    expect(compared[1]).toEqual(compared[0]);
  });

  it('has the returns of its own scan on the profile sheet', async () => {
    const [alone, both] = await Promise.all([false, true].map(async (beside) => {
      const { s, m } = profiled(beside);
      const { returns, returnsNote } = (await profileSheetExtras(s.viewer, m.id, s.measure.getSummaries()[0]!, () => null))!;
      return returnsNote ?? [returns!.accepted, ...Array.from(returns!.chainageM), ...rises(returns!.heightM)];
    }));
    expect(alone![0]).toBeGreaterThan(50);
    expect(both).toEqual(alone);
  });
});
