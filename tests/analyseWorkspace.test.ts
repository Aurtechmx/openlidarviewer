/**
 * analyseWorkspace.test.ts
 *
 * The Analyse home and its pages over the real router and workspace: one row
 * per analysis from Process Studio's state, lab rows whose one action runs
 * their entry (terrain first when there is none), labs registered as pages
 * (Flow Pulse and Terrain Access under Terrain, Observatory on its own),
 * Contours as the one child page (Back returns to Terrain, then home), the
 * depth limit, and that the live panels are moved, never rebuilt.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import type { ProductId, ScanFacts } from '../src/process/ProcessPlan';
import type { CrsInfo } from '../src/io/crs';
import type { AnalysisStatusInput } from '../src/process/analysisStatus';
import type { MountedProcessStudio } from '../src/app/processStudioMount';

beforeAll(installLiveFakeDom);

const metreCrs = { source: 'epsg', linearUnit: 'metre', linearUnitToMetres: 1, verticalDatum: 'NAVD88' } as unknown as CrsInfo;
const facts = {
  kind: 'static', coverage: 'full', crs: metreCrs, pointCount: 1_000_000,
  hasRgb: false, hasIntensity: false, hasGpsTime: false, hasReturnNumber: false, hasPointSourceId: false,
  classification: 'full', classificationProvenance: 'producer', groundClassified: true, hasBuildingClass: false,
} as ScanFacts;

const tick = () => new Promise((r) => setTimeout(r, 0));

async function make(produced: ProductId[] = [], run: { tier: 'Good' | 'Preview' | 'Limited' | 'Blocked'; verdict: string } | null = null, extra: { busy?: () => boolean; runCapabilities?: () => AnalysisStatusInput['runCapabilities']; runIsForOtherScan?: () => boolean; runNoContourReason?: () => string | null; runStaleReason?: () => string | null; currentResult?: () => { dtm: unknown } | null; noShownScanReason?: () => string | null; studio?: Pick<MountedProcessStudio, 'state' | 'subscribe' | 'canRemediate' | 'remediate'> } = {}) {
  const { DesktopWorkspace } = await import('../src/ui/workspace/DesktopWorkspace');
  const { createWorkspaceRouter } = await import('../src/app/workspace/workspaceRouter');
  const { createAnalyseWorkspace } = await import('../src/app/workspace/analyseWorkspace');
  let router: ReturnType<typeof createWorkspaceRouter> | null = null;
  const ws = new DesktopWorkspace({ storage: { getItem: () => null, setItem: () => undefined }, onModeChange: () => router?.sync() });
  const listeners = new Set<() => void>();
  let state = { facts: facts as ScanFacts | null, view: undefined, produced: new Set<ProductId>(produced) };
  const studio = extra.studio ?? {
    state: () => state,
    subscribe: (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); },
    canRemediate: () => false,
    remediate: vi.fn(),
  };
  const parts = { contours: new FakeEl('div'), range: new FakeEl('div'), features: new FakeEl('div') };
  const links = new FakeEl('div');
  const panelEl = new FakeEl('section');
  const panel = {
    element: panelEl as unknown as HTMLElement,
    part: (n: keyof typeof parts) => parts[n] as unknown as HTMLElement,
    hasPart: (n: keyof typeof parts) => n === 'contours',
    restoreParts: vi.fn(),
    linksHost: () => links as unknown as HTMLElement,
    setPartsListener: vi.fn(),
    runUsability: () => run,
    runCapabilities: () => extra.runCapabilities?.(),
    runIsForOtherScan: () => extra.runIsForOtherScan?.() ?? false,
    runNoContourReason: () => extra.runNoContourReason?.() ?? null,
    runStaleReason: () => extra.runStaleReason?.() ?? null,
    syncForeignScan: vi.fn(),
    ...(extra.currentResult ? { currentResult: extra.currentResult } : {}),
    busy: () => extra.busy?.() ?? false,
  };
  const processStudio = new FakeEl('section');
  const showTerrain = vi.fn(async () => undefined);
  const runAction = vi.fn();
  const aw = createAnalyseWorkspace({
    studio,
    processStudio: processStudio as unknown as HTMLElement,
    analysePanel: () => panel,
    objectPanel: () => null,
    showTerrain,
    showObjects: vi.fn(async () => undefined),
    runAction,
    isMobile: () => false,
    ...(extra.noShownScanReason ? { noShownScanReason: extra.noShownScanReason } : {}),
  });
  router = createWorkspaceRouter(ws, { analyse: aw.pages });
  aw.attach(router);
  const host = ws.mode('analyse') as unknown as FakeEl;
  ws.mountInMode('analyse', aw.home);
  aw.place(host as unknown as HTMLElement);
  ws.setMode('analyse');
  const row = (id: string): FakeEl => (aw.home as unknown as FakeEl).find((e) => e.dataset.analysis === id)!;
  const setState = (s: typeof state) => { state = s; for (const fn of listeners) fn(); };
  return { aw, router, host, row, showTerrain, runAction, panel, panelEl, parts, links, processStudio, studio, setState };
}

describe('Analyse home', () => {
  it('holds a list rebuild until a press that began in the list has ended', async () => {
    const handlers = new Map<string, () => void>();
    const timers: (() => void)[] = [];
    const g = globalThis as unknown as { window: Record<string, unknown> };
    const saved = g.window;
    g.window = { ...saved, addEventListener: (t: string, h: () => void) => handlers.set(t, h), removeEventListener: (t: string) => handlers.delete(t), setTimeout: (f: () => void) => { timers.push(f); return 1; } };
    try {
      const t = await make();
      const before = t.row('terrain');
      const list = (t.aw.home as unknown as FakeEl).find((e) => e.classList.contains('olv-ah-list'))!;
      list.fire('pointerdown');
      t.aw.refresh();
      expect(t.row('terrain')).toBe(before);
      handlers.get('pointerup')!();
      expect(t.row('terrain')).toBe(before);
      for (const f of timers.splice(0)) f();
      expect(t.row('terrain')).not.toBe(before);
    } finally { g.window = saved; }
  });

  it('lists one row per analysis with its status and reason, and no page is open', async () => {
    const t = await make();
    expect(t.router.route()).toEqual({ mode: 'analyse', page: null });
    for (const id of ['terrain', 'flow-pulse', 'terrain-access', 'observatory', 'objects']) {
      const r = t.row(id);
      expect(r).toBeDefined();
      expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toMatch(/^(Ready|Review|Blocked|Needs .+|Runs terrain first)$/);
    }
    for (const id of ['terrain', 'observatory', 'objects']) {
      expect(t.row(id).find((e) => e.hasClass('olv-ah-reason'))?.ownText.length).toBeGreaterThan(0);
    }
    const access = t.row('terrain-access');
    expect(access.hasClass('is-needs')).toBe(true);
    expect(access.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Runs terrain first');
  });

  it('a lab row with no terrain run offers one Run, which runs its entry; no Prepare terrain', async () => {
    const t = await make();
    for (const [id, name, action] of [['flow-pulse', 'Flow Pulse', 'analyse.flowPulse'], ['terrain-access', 'Terrain Access', 'analyse.terrainAccess']]) {
      const r = t.row(id);
      expect(r.find((e) => e.hasClass('olv-ah-remedy'))).toBeUndefined();
      const run = r.find((e) => e.hasClass('olv-ah-run'))!;
      expect(run.ownText).toBe(`Run ${name}`);
      run.fire('click');
      expect(t.runAction).toHaveBeenLastCalledWith(action);
    }
    expect(t.showTerrain).not.toHaveBeenCalled();
    expect(t.router.route().page).toBeNull();
  });

  it('a lab row a Preview run caps reads Review with the run verdict, and still runs the lab', async () => {
    const t = await make(['dtm', 'contours'], { tier: 'Preview', verdict: 'Still streaming: preview only.' });
    const r = t.row('flow-pulse');
    expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
    expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe('Terrain run: Still streaming: preview only.');
    expect(r.find((e) => e.hasClass('olv-ah-remedy'))).toBeUndefined();
    r.find((e) => e.hasClass('olv-ah-run'))!.fire('click');
    expect(t.runAction).toHaveBeenLastCalledWith('analyse.flowPulse');
  });

  it('a lab row runs its palette entry; the lab then places itself on its page', async () => {
    const t = await make(['dtm', 'contours']);
    // One action per card: a lab with a Run button has a plain heading, not a second control.
    expect(t.row('flow-pulse').find((e) => e.hasClass('olv-ah-open'))).toBeUndefined();
    expect(t.row('flow-pulse').find((e) => e.hasClass('olv-ah-head'))).toBeDefined();
    t.row('flow-pulse').find((e) => e.hasClass('olv-ah-run'))!.fire('click');
    t.row('observatory').find((e) => e.hasClass('olv-ah-open'))!.fire('click');
    expect(t.runAction.mock.calls.map((c) => c[0])).toEqual(['analyse.flowPulse', 'analyse.observatory']);
    expect(t.router.route().page).toBeNull();
  });

  it('a lab blocked by something terrain cannot clear offers no control, not even its heading', async () => {
    const t = await make();
    // A scan with no points: terrain cannot build a surface for the labs.
    t.setState({ facts: { ...facts, pointCount: 0 } as ScanFacts, view: undefined, produced: new Set<ProductId>() });
    for (const id of ['flow-pulse', 'terrain-access']) {
      const r = t.row(id);
      expect(r.hasClass('is-blocked'), id).toBe(true);
      expect(r.find((e) => e.hasClass('olv-ah-run'))).toBeUndefined();
      expect(r.find((e) => e.hasClass('olv-ah-open'))).toBeUndefined();
      expect(r.find((e) => e.hasClass('olv-ah-head'))).toBeDefined();
    }
    expect(t.runAction).not.toHaveBeenCalled();
  });

  it('labs are registered pages: Flow Pulse and Terrain Access under Terrain, Observatory top level', async () => {
    const t = await make(['dtm']);
    expect(t.aw.pages['flow-pulse']).toMatchObject({ title: 'Flow Pulse', parent: 'terrain' });
    expect(t.aw.pages['terrain-access']).toMatchObject({ title: 'Terrain Access', parent: 'terrain' });
    expect(t.aw.pages.observatory.title).toBe('Observatory');
    expect(t.aw.pages.observatory.parent).toBeUndefined();
  });

  it('a lab body opens on its page, Back returns to Terrain, and close empties the page once', async () => {
    const { openLabSurface } = await import('../src/ui/labSurface');
    const t = await make(['dtm']);
    await t.aw.open('terrain');
    const body = new FakeEl('div');
    const onClose = vi.fn();
    const handle = openLabSurface('flow-pulse', 'Flow Pulse', body as unknown as HTMLElement, onClose);
    expect(t.router.route().page).toBe('flow-pulse');
    const shell = t.host.find((e) => e.dataset.page === 'flow-pulse')!;
    expect(shell.find((e) => e === body)).toBe(body);
    expect(shell.hasClass('olv-hidden')).toBe(false);
    const back = t.host.find((e) => e.hasClass('olv-ws-back'))!;
    expect(back.ownText).toBe('← Back to Terrain');
    back.fire('click');
    expect(t.router.route().page).toBe('terrain');
    // Leaving the page keeps the lab: the palette's Go to shows it as it was.
    await t.aw.open('flow-pulse');
    expect(t.runAction).not.toHaveBeenCalled();
    expect(t.router.route().page).toBe('flow-pulse');
    // With its result on the page, the row's action opens it as it is.
    const open = t.row('flow-pulse').find((e) => e.hasClass('olv-ah-run'))!;
    expect(open.ownText).toBe('Open Flow Pulse');
    t.router.back();
    open.fire('click');
    await tick();
    expect(t.runAction).not.toHaveBeenCalled();
    expect(t.router.route().page).toBe('flow-pulse');
    handle.close();
    handle.close();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(shell.hasClass('olv-hidden')).toBe(true);
    // An empty lab page is opened through its entry, which loads the lab.
    await t.aw.open('observatory');
    expect(t.runAction).toHaveBeenCalledWith('analyse.observatory');
  });

  it('a lab that finishes after its progress page was left lands without pulling the reader back', async () => {
    const { openLabSurface } = await import('../src/ui/labSurface');
    const t = await make(['dtm']);
    const preparing = () => { const b = new FakeEl('div'); b.append(new FakeEl('div')); b.children[0]!.className = 'olv-lab-preparing'; return b as unknown as HTMLElement; };
    openLabSurface('flow-pulse', 'Flow Pulse', preparing());
    expect(t.router.route().page).toBe('flow-pulse');
    // Stayed on the page: the result replaces the progress in place.
    openLabSurface('flow-pulse', 'Flow Pulse', new FakeEl('div') as unknown as HTMLElement);
    expect(t.router.route().page).toBe('flow-pulse');
    // Left for Terrain while it ran: the result lands on its page, and the reader stays.
    openLabSurface('flow-pulse', 'Flow Pulse', preparing());
    t.router.back();
    expect(t.router.route().page).toBe('terrain');
    const result = new FakeEl('div');
    openLabSurface('flow-pulse', 'Flow Pulse', result as unknown as HTMLElement);
    expect(t.router.route().page).toBe('terrain');
    expect(t.host.find((e) => e.dataset.page === 'flow-pulse')!.find((e) => e === result)).toBe(result);
  });

  it('reopening a lab replaces its body and closes the previous one', async () => {
    const { openLabSurface } = await import('../src/ui/labSurface');
    const t = await make(['dtm']);
    const first = vi.fn();
    openLabSurface('observatory', 'Observatory', new FakeEl('div') as unknown as HTMLElement, first);
    const second = new FakeEl('div');
    openLabSurface('observatory', 'Observatory', second as unknown as HTMLElement);
    expect(first).toHaveBeenCalledTimes(1);
    expect(t.router.route()).toEqual({ mode: 'analyse', page: 'observatory' });
    const shell = t.host.find((e) => e.dataset.page === 'observatory')!;
    expect(shell.find((e) => e === second)).toBe(second);
  });

  it('closing the scan closes every open lab once, which runs each lab teardown', async () => {
    const { openLabSurface } = await import('../src/ui/labSurface');
    const t = await make(['dtm']);
    const flow = vi.fn();
    const access = vi.fn();
    const flowBody = new FakeEl('div');
    openLabSurface('flow-pulse', 'Flow Pulse', flowBody as unknown as HTMLElement, flow);
    openLabSurface('terrain-access', 'Terrain Access', new FakeEl('div') as unknown as HTMLElement, access);
    t.aw.refresh();
    expect(flow).not.toHaveBeenCalled();
    expect(access).not.toHaveBeenCalled();
    t.setState({ facts: null, view: undefined, produced: new Set<ProductId>() });
    expect(flow).toHaveBeenCalledTimes(1);
    expect(access).toHaveBeenCalledTimes(1);
    expect(t.host.find((e) => e.dataset.page === 'flow-pulse')!.find((e) => e === flowBody)).toBeUndefined();
    t.aw.refresh();
    expect(flow).toHaveBeenCalledTimes(1);
    expect(access).toHaveBeenCalledTimes(1);
  });

  it('repaints when Process Studio repaints: a terrain run unblocks the labs', async () => {
    const t = await make();
    expect(t.row('flow-pulse').hasClass('is-needs')).toBe(true);
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(t.row('flow-pulse').hasClass('is-needs')).toBe(false);
    expect(t.row('flow-pulse').hasClass('is-blocked')).toBe(false);
  });

  it('Contours sit under Terrain: Back returns to Terrain, then home (max depth two)', async () => {
    const t = await make(['dtm', 'contours']);
    await t.aw.open('terrain');
    await t.aw.open('contours');
    expect(t.router.route().page).toBe('contours');
    const back = t.host.find((e) => e.hasClass('olv-ws-back'))!;
    expect(back.ownText).toBe('← Back to Terrain');
    back.fire('click');
    expect(t.router.route().page).toBe('terrain');
    expect(back.ownText).toBe('← Back to Analyse');
    back.fire('click');
    expect(t.router.route().page).toBeNull();
  });

  it('moves the live panels into the pages and never rebuilds them', async () => {
    const t = await make(['dtm', 'contours']);
    const shell = (page: string) => t.host.find((e) => e.dataset.page === page)!;
    expect(t.panelEl.parent?.parent).toBe(shell('terrain'));
    expect(t.parts.contours.parent?.parent).toBe(shell('contours'));
    // Terrain's Why? holds the Process Studio panel itself.
    expect(t.processStudio.closest('.olv-why')).not.toBeNull();
    await t.aw.open('contours');
    t.router.back();
    t.router.back();
    expect(t.panelEl.parent?.parent).toBe(shell('terrain'));
    expect(t.parts.contours.parent?.parent).toBe(shell('contours'));
  });
});

describe('Analyse home shortcuts', () => {
  it('before a run the Terrain row runs the analysis in one click', async () => {
    const t = await make();
    const run = t.row('terrain').find((e) => e.ownText === 'Run terrain analysis')!;
    run.fire('click');
    expect(t.runAction).toHaveBeenCalledWith('analyse.run');
    expect(t.row('contours')).toBeUndefined();
  });

  it('with contours produced, a Contours child row opens the Contours page in one click', async () => {
    const t = await make(['dtm', 'contours']);
    expect(t.row('terrain').find((e) => e.ownText === 'Run terrain analysis')).toBeUndefined();
    const ids = (t.aw.home as unknown as FakeEl).findAll((e) => !!e.dataset.analysis).map((e) => e.dataset.analysis);
    expect(ids.slice(0, 2)).toEqual(['terrain', 'contours']);
    t.row('contours').find((e) => e.hasClass('olv-ah-open'))!.fire('click');
    await tick();
    expect(t.router.route().page).toBe('contours');
  });

  it('a not-usable run caps the Terrain row and page header with the run verdict', async () => {
    const t = await make(['dtm', 'contours'], { tier: 'Blocked', verdict: 'Not usable for terrain products as-is.' });
    const r = t.row('terrain');
    expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Blocked');
    expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe('Not usable for terrain products as-is.');
    const header = t.host.find((e) => e.dataset.page === 'terrain')!.find((e) => e.hasClass('olv-at-verdict'))!;
    expect(header.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Blocked');
    // A verdict stricter than the run's own line stays in view after the run.
    expect(header.hidden).not.toBe(true);
    // Its sentence is the run verdict shown in full just below, so the header
    // keeps the badge and does not repeat the sentence.
    expect(header.find((e) => e.hasClass('olv-at-reason'))).toBeUndefined();
  });
});

describe('Analyse home with every open scan hidden or locked', () => {
  it('the Terrain row and page verdict read Blocked with the run\'s refusal, and Ready again once a scan is unlocked', async () => {
    let reason: string | null = 'The open scan is locked out of picking. Unlock it in Data, then run terrain analysis.';
    const t = await make([], null, { noShownScanReason: () => reason });
    const r = t.row('terrain');
    expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Blocked');
    expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe(reason);
    const header = t.host.find((e) => e.dataset.page === 'terrain')!.find((e) => e.hasClass('olv-at-verdict'))!;
    expect(header.hasClass('is-ready')).toBe(false);
    expect(header.find((e) => e.hasClass('olv-at-reason'))?.ownText).toBe(reason);
    reason = null;
    t.aw.refresh();
    expect(t.row('terrain').find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Ready');
  });
});

describe('Analyse home after a run', () => {
  it('the Terrain row reads the verdict the run was built on, not the active scan\'s', async () => {
    // The active scan carries producer class 2; the run's ground was derived.
    const reason = "Ground is not confirmed as the producer's class 2 as delivered, so the surface carries lower confidence than one built from producer ground.";
    const t = await make(['dtm', 'contours'], null, { runCapabilities: () => ({ dtm: { readiness: 'review', reason } }) });
    const r = t.row('terrain');
    expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
    expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe(reason);
  });

  it('once the run goes stale the Terrain row reads the live scan, not the run', async () => {
    // The panel marks a stale result's verdicts stale (classes cleared after a Ready run).
    let stale = false;
    const t = await make(['dtm', 'contours'], null, {
      runCapabilities: () => ({ dtm: { readiness: 'ready', reason: 'Producer ground.' }, ...(stale ? { stale: true } : {}) }),
    });
    expect(t.row('terrain').find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe('The latest run produced a DTM.');
    stale = true;
    t.setState({
      facts: { ...facts, classification: 'none', classificationProvenance: 'none', groundClassified: false } as ScanFacts,
      view: undefined, produced: new Set<ProductId>(['dtm', 'contours']),
    });
    const r = t.row('terrain');
    expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).not.toBe('The latest run produced a DTM.');
    expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).not.toBe('Ready');
  });

  it('a stale Review run is not raised to Ready by the live scan', async () => {
    // SMRF built the ground beside producer class 2, then the clip box moved.
    // The live scan reads Ready; the run that built this DTM rated it Review.
    const reason = "Ground is not confirmed as the producer's class 2 as delivered, so the surface carries lower confidence than one built from producer ground.";
    const t = await make(['dtm', 'contours'], null, {
      runCapabilities: () => ({ dtm: { readiness: 'review', reason }, contours: { readiness: 'review', reason }, stale: true }),
    });
    const r = t.row('terrain');
    expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
    expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe(reason);
    expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).not.toBe('The latest run produced a DTM.');
  });

  it('over the real Process Studio, a stale Review run keeps the Terrain row on Review and its labs and Contours on the run', async () => {
    // The Process Studio rows drop a stale run's products; its state keeps them,
    // so the home still caps the live verdict by the run that built the DTM.
    const { createProcessStudio } = await import('../src/app/processStudioMount');
    const reason = "Ground is not confirmed as the producer's class 2 as delivered, so the surface carries lower confidence than one built from producer ground.";
    let stale = false;
    const real = createProcessStudio({
      getSignals: () => ({ kind: 'static', pointCount: 1_000_000, crs: metreCrs, classification: 'full', classificationProvenance: 'producer', groundClassified: true }),
      runIsForOtherScan: () => false,
      runIsStale: () => stale,
    });
    real.refresh();
    real.markProduced(['dtm', 'contours']);
    const t = await make([], null, {
      studio: real,
      runCapabilities: () => ({ dtm: { readiness: 'review', reason }, contours: { readiness: 'review', reason }, ...(stale ? { stale: true } : {}) }),
    });
    // The clip box moved: the run is out of date.
    stale = true;
    real.refresh();
    expect([...real.state().produced].sort()).toEqual(['contours', 'dtm']);
    const r = t.row('terrain');
    expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
    expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe(reason);
    // The labs read the held run, not 'No terrain run yet'.
    const labReason = (id: string) => t.row(id).find((e) => e.hasClass('olv-ah-reason'))?.ownText;
    expect(labReason('flow-pulse')).toBe(reason);
    expect(labReason('terrain-access')).toBe(reason);
    expect(t.row('contours')).toBeDefined();
  });
});

describe('Analyse home after a switch to another scan', () => {
  it('a run on another scan neither caps this scan nor claims a DTM for it', async () => {
    // Scan a was run from a sample (Preview); scan b, never run, is now active.
    let foreign = false;
    const verdict = 'Terrain was built from a sample of the points, not every point.';
    const t = await make(['dtm', 'contours'], { tier: 'Preview', verdict }, { runIsForOtherScan: () => foreign });
    const reason = (id: string) => t.row(id).find((e) => e.hasClass('olv-ah-reason'))?.ownText;
    expect(reason('terrain')).toBe(verdict);
    foreign = true;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(reason('terrain')).not.toBe(verdict);
    expect(reason('terrain')).not.toBe('The latest run produced a DTM.');
    expect(t.row('terrain').find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Ready');
    expect(t.row('flow-pulse').find((e) => (e.ownText ?? '').includes('Terrain run:'))).toBeUndefined();
    expect(t.row('contours')).toBeUndefined();
  });

  it('a lab result from a run on another scan is not offered: the row runs the lab on this scan', async () => {
    const { openLabSurface } = await import('../src/ui/labSurface');
    let foreign = false;
    const t = await make(['dtm', 'contours'], null, { runIsForOtherScan: () => foreign });
    const shell = t.host.find((e) => e.dataset.page === 'flow-pulse')!;
    openLabSurface('flow-pulse', 'Flow Pulse', new FakeEl('div') as unknown as HTMLElement);
    const run = () => t.row('flow-pulse').find((e) => e.hasClass('olv-ah-run'))!;
    expect(run().ownText).toBe('Open Flow Pulse');
    t.router.back();
    foreign = true;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(t.row('flow-pulse').find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Runs terrain first');
    expect(run().ownText).toBe('Run Flow Pulse');
    expect(shell.hasClass('olv-hidden')).toBe(true);
    run().fire('click');
    await tick();
    expect(t.runAction).toHaveBeenLastCalledWith('analyse.flowPulse');
    // While terrain runs on this scan, the lab's progress page is live.
    const preparing = new FakeEl('div');
    preparing.append(new FakeEl('div'));
    preparing.children[0]!.className = 'olv-lab-preparing';
    openLabSurface('flow-pulse', 'Flow Pulse', preparing as unknown as HTMLElement);
    expect(shell.hasClass('olv-hidden')).toBe(false);
    expect(t.router.route().page).toBe('flow-pulse');
    // Back on the run's own scan, its result is offered again.
    openLabSurface('flow-pulse', 'Flow Pulse', new FakeEl('div') as unknown as HTMLElement);
    foreign = false;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(run().ownText).toBe('Open Flow Pulse');
  });

  it('a lab result built on an earlier run is not offered once a run on this scan replaces it', async () => {
    const { openLabSurface } = await import('../src/ui/labSurface');
    // Flow Pulse ran on scan A's surface; scan B is active and terrain then ran on B.
    const surfaceA = { id: 'a' };
    let held: { dtm: unknown } | null = { dtm: surfaceA };
    const t = await make(['dtm', 'contours'], null, { currentResult: () => held });
    const shell = t.host.find((e) => e.dataset.page === 'flow-pulse')!;
    openLabSurface('flow-pulse', 'Flow Pulse', new FakeEl('div') as unknown as HTMLElement);
    const run = () => t.row('flow-pulse').find((e) => e.hasClass('olv-ah-run'))!;
    t.router.back();
    expect(run().ownText).toBe('Open Flow Pulse');
    // A new contour interval that reuses the cached surface keeps the lab's map offered.
    held = { dtm: surfaceA };
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(run().ownText).toBe('Open Flow Pulse');
    // The run on scan B: the panel's run is on the active scan, but the map is scan A's.
    held = { dtm: { id: 'b' } };
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(run().ownText).toBe('Run Flow Pulse');
    expect(run().dataset.tip).toBe('Run Flow Pulse on the latest ground surface.');
    expect(shell.hasClass('olv-hidden')).toBe(true);
    run().fire('click');
    await tick();
    expect(t.runAction).toHaveBeenLastCalledWith('analyse.flowPulse');
    // The lab runs on B's surface and replaces A's map; that one is offered.
    openLabSurface('flow-pulse', 'Flow Pulse', new FakeEl('div') as unknown as HTMLElement);
    t.router.back();
    expect(run().ownText).toBe('Open Flow Pulse');
  });

  it('a re-run that builds a new grid hides the lab map, even with the same heights', async () => {
    const { openLabSurface } = await import('../src/ui/labSurface');
    // Terrain Access also reads the run's above-ground surface, which can
    // change while the ground grid does not: every new run asks for the lab again.
    const grid = () => ({ cols: 2, rows: 2, cellSizeM: 1, z: new Float32Array([1, 2, 3, 4]) });
    let held: { dtm: unknown } | null = { dtm: grid() };
    const t = await make(['dtm', 'contours'], null, { currentResult: () => held });
    const shell = t.host.find((e) => e.dataset.page === 'flow-pulse')!;
    openLabSurface('flow-pulse', 'Flow Pulse', new FakeEl('div') as unknown as HTMLElement);
    const run = () => t.row('flow-pulse').find((e) => e.hasClass('olv-ah-run'))!;
    t.router.back();
    expect(run().ownText).toBe('Open Flow Pulse');
    held = { dtm: grid() };
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(run().ownText).toBe('Run Flow Pulse');
    expect(shell.hasClass('olv-hidden')).toBe(true);
  });

  it('hides the Terrain page result body on the refresh that hides Contour Studio for a run on another scan', async () => {
    let foreign = false;
    const t = await make(['dtm', 'contours'], { tier: 'Good', verdict: 'Ready for terrain products.' }, { runIsForOtherScan: () => foreign });
    t.panel.syncForeignScan.mockClear();
    foreign = true;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(t.parts.contours.hasClass('olv-hidden')).toBe(true);
    expect(t.panel.syncForeignScan).toHaveBeenCalled();
  });

  it('Contours for a run on another scan: the page says to run terrain and Contour Studio stays shut', async () => {
    let foreign = false;
    const t = await make(['dtm', 'contours'], { tier: 'Good', verdict: 'Ready for terrain products.' }, { runIsForOtherScan: () => foreign });
    const launch = new FakeEl('button');
    launch.className = 'olv-contour-launcher-action';
    const click = vi.fn();
    (launch as unknown as { click: () => void }).click = click;
    t.parts.contours.append(launch);
    const link = t.links.find((e) => e.hasClass('olv-at-link'))!;
    foreign = true;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(t.parts.contours.hasClass('olv-hidden')).toBe(true);
    link.fire('click');
    await tick();
    await tick();
    expect(t.router.route().page).toBe('contours');
    expect(click).not.toHaveBeenCalled();
    // Back on the run's own scan, Make contours opens Contour Studio.
    foreign = false;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(t.parts.contours.hasClass('olv-hidden')).toBe(false);
    link.fire('click');
    await tick();
    await tick();
    expect(click).toHaveBeenCalledTimes(1);
  });
});

describe('Analyse home while the run on this scan is out of date', () => {
  it('no surface calls the DTM or contours Ready, Make contours is quiet, and Contour Studio waits on the reason', async () => {
    const { FRESHNESS_STANDING } = await import('../src/science/analysisFreshness');
    const reason = FRESHNESS_STANDING.clip;
    let stale = false;
    const ready = { readiness: 'ready' as const, reason: 'Producer ground.' };
    const t = await make(['dtm', 'contours'], { tier: 'Good', verdict: 'Ready for terrain products.' }, {
      runCapabilities: () => ({ dtm: ready, contours: ready, ...(stale ? { stale: true } : {}) }),
      runStaleReason: () => (stale ? reason : null),
    });
    const launch = new FakeEl('button');
    launch.className = 'olv-contour-launcher-action';
    const click = vi.fn();
    (launch as unknown as { click: () => void }).click = click;
    t.parts.contours.append(launch);
    const link = t.links.find((e) => e.hasClass('olv-at-link'))!;
    expect(link.hasClass('is-primary')).toBe(true);
    // The clip box moved.
    stale = true;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    const terrain = t.row('terrain');
    expect(terrain.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
    expect(terrain.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe(reason);
    expect(terrain.find((e) => e.ownText === 'Change')).toBeUndefined();
    const contours = t.row('contours');
    expect(contours.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
    expect(contours.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe(reason);
    // Make contours is not the bright step; the link names the page and its status.
    expect(link.hasClass('is-primary')).toBe(false);
    expect(link.find((e) => e.hasClass('olv-ah-name'))?.ownText).toBe('Contours');
    expect(link.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
    // The Contours page states the reason above Contour Studio and does not open it.
    const page = t.host.find((e) => e.dataset.page === 'contours')!;
    const chip = page.find((e) => e.hasClass('olv-lab-chip-text'))!;
    expect(chip.ownText).toBe(reason);
    expect(page.findAll(() => true).map((e) => e.ownText)).not.toContain('Ready');
    // The Terrain page header keeps its badge; the panel's stale notice states the reason.
    const header = t.host.find((e) => e.dataset.page === 'terrain')!.find((e) => e.hasClass('olv-at-verdict'))!;
    expect(header.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
    expect(header.find((e) => e.hasClass('olv-at-reason'))).toBeUndefined();
    link.fire('click');
    await tick();
    await tick();
    expect(t.router.route().page).toBe('contours');
    expect(click).not.toHaveBeenCalled();
    // A new run is current again: Make contours opens Contour Studio.
    stale = false;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(link.hasClass('is-primary')).toBe(true);
    expect(t.row('terrain').find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe('The latest run produced a DTM.');
    link.fire('click');
    await tick();
    await tick();
    expect(click).toHaveBeenCalledTimes(1);
  });
});

describe('Contour Studio launcher while the run on this scan is out of date', () => {
  it('shows the out-of-date reason with a disabled action in place of a ready launcher, and the launcher again once current', async () => {
    const { FRESHNESS_STANDING } = await import('../src/science/analysisFreshness');
    const { renderContourStudioLauncher } = await import('../src/ui/contourStudioLauncher');
    const { evaluateContourStudioLaunchState } = await import('../src/terrain/contourStudio/contourStudioLaunchState');
    const reason = FRESHNESS_STANDING.clip;
    let stale = false;
    const ready = { readiness: 'ready' as const, reason: 'Producer ground.' };
    const t = await make(['dtm', 'contours'], { tier: 'Good', verdict: 'Ready for terrain products.' }, {
      runCapabilities: () => ({ dtm: ready, contours: ready, ...(stale ? { stale: true } : {}) }),
      runStaleReason: () => (stale ? reason : null),
    });
    // The card the result alone gives: a full deliverable, ready to export.
    const card = (): FakeEl => renderContourStudioLauncher(evaluateContourStudioLaunchState({
      scanLoaded: true, analysisComplete: true, streaming: false, terrainSurfaceAvailable: true, groundSourceAvailable: true,
      intervalRecommended: true, verticalUnitsKnown: true, crsProjected: true, unsupportedFraction: 0, supportSufficient: true,
    }))! as unknown as FakeEl;
    const host = new FakeEl('div');
    host.className = 'olv-analyse-contour-launcher';
    host.append(card());
    t.parts.contours.append(host);
    const page = t.host.find((e) => e.dataset.page === 'contours')!;
    const shown = (e: FakeEl): boolean => {
      for (let n: FakeEl | null = e; n && n !== page.parent; n = n.parent) if (n.hasClass('olv-hidden')) return false;
      return true;
    };
    const texts = (): string[] => page.findAll(shown).map((e) => e.ownText).filter(Boolean);
    const actions = (): FakeEl[] => page.findAll((e) => shown(e) && e.hasClass('olv-contour-launcher-action'));
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(texts()).toContain('Contour deliverable available');
    expect(actions().filter((b) => !b.disabled)).toHaveLength(1);
    // The clip box moved.
    stale = true;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    const isReady = (x: string): boolean => /\bavailable\b|ready to export/i.test(x);
    expect(texts().filter(isReady)).toEqual([]);
    expect(texts()).toContain('Contours out of date');
    expect(texts()).toContain(reason);
    expect(actions()).toHaveLength(1);
    expect(actions()[0]!.disabled).toBe(true);
    // A remount of the launcher while out of date stays out of view.
    host.replaceChildren(card());
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(texts().filter(isReady)).toEqual([]);
    expect(page.findAll((e) => e.ownText === 'Contours out of date')).toHaveLength(1);
    // A new run is current again: the launcher is back and the card is gone.
    stale = false;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(texts()).toContain('Contour deliverable available');
    expect(texts()).not.toContain('Contours out of date');
    expect(actions().filter((b) => !b.disabled)).toHaveLength(1);
  });
});

describe('Contour Studio left open when the run on this scan goes out of date', () => {
  it('closes it under the out-of-date card, whose action does not say Blocked, and the launcher opens it again once current', async () => {
    const { FRESHNESS_STANDING } = await import('../src/science/analysisFreshness');
    const { STALE_CONTOUR_ACTION_TIP } = await import('../src/ui/contourStudioLauncher');
    const reason = FRESHNESS_STANDING.classification;
    let stale = false;
    const ready = { readiness: 'ready' as const, reason: 'Producer ground.' };
    const t = await make(['dtm', 'contours'], { tier: 'Good', verdict: 'Ready for terrain products.' }, {
      runCapabilities: () => ({ dtm: ready, contours: ready, ...(stale ? { stale: true } : {}) }),
      runStaleReason: () => (stale ? reason : null),
    });
    const studio = new FakeEl('div');
    studio.className = 'olv-analyse-contour-deliverable olv-hidden';
    studio.append(new FakeEl('div'));
    const launch = new FakeEl('button');
    launch.className = 'olv-contour-launcher-action';
    // The mounted launcher's onLaunch shows the Studio.
    launch.addEventListener('click', () => studio.classList.remove('olv-hidden'));
    const host = new FakeEl('div');
    host.className = 'olv-analyse-contour-launcher';
    host.append(launch);
    const products = new FakeEl('div');
    products.append(host);
    products.append(studio);
    t.parts.contours.append(products);
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    launch.fire('click');
    expect(studio.hasClass('olv-hidden')).toBe(false);
    // The classes changed after the run.
    stale = true;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(studio.hasClass('olv-hidden')).toBe(true);
    expect(host.hasClass('olv-hidden')).toBe(true);
    const card = products.find((e) => e.hasClass('olv-contour-launcher-stale'))!;
    const action = card.find((e) => e.hasClass('olv-contour-launcher-action'))!;
    expect(action.disabled).toBe(true);
    expect(action.title).toBe(STALE_CONTOUR_ACTION_TIP);
    const said = card.findAll(() => true).flatMap((e) => [e.ownText, e.title, ...Object.values(e.attrs), ...Object.values(e.dataset)]);
    expect(said.filter((x) => /Blocked/.test(x ?? ''))).toEqual([]);
    // Back to the run's classes: the card goes, the launcher returns, and the Studio stays closed until opened.
    stale = false;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(products.find((e) => e.hasClass('olv-contour-launcher-stale'))).toBeUndefined();
    expect(host.hasClass('olv-hidden')).toBe(false);
    expect(studio.hasClass('olv-hidden')).toBe(true);
    launch.fire('click');
    expect(studio.hasClass('olv-hidden')).toBe(false);
  });
});

describe('Flow Pulse and Terrain Access while the run on this scan is out of date', () => {
  it('read Review with the reason, run terrain again, and hold back a lab map built on that run until it is current', async () => {
    const { FRESHNESS_STANDING } = await import('../src/science/analysisFreshness');
    const { openLabSurface, labPageStatus } = await import('../src/ui/labSurface');
    const reason = FRESHNESS_STANDING.clip;
    let stale = false;
    const surface = { id: 'a' };
    const ready = { readiness: 'ready' as const, reason: 'Producer ground.' };
    const t = await make(['dtm', 'contours'], { tier: 'Good', verdict: 'Ready for terrain products.' }, {
      runCapabilities: () => ({ dtm: ready, contours: ready, ...(stale ? { stale: true } : {}) }),
      runStaleReason: () => (stale ? reason : null),
      currentResult: () => ({ dtm: surface }),
    });
    const shell = t.host.find((e) => e.dataset.page === 'flow-pulse')!;
    openLabSurface('flow-pulse', 'Flow Pulse', new FakeEl('div') as unknown as HTMLElement);
    t.router.back();
    const run = (id: string) => t.row(id).find((e) => e.hasClass('olv-ah-run'))!;
    expect(run('flow-pulse').ownText).toBe('Open Flow Pulse');
    expect(labPageStatus('flow-pulse')?.badge).toBe('Ready');
    // The clip box moved.
    stale = true;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    for (const [id, name] of [['flow-pulse', 'Flow Pulse'], ['terrain-access', 'Terrain Access']] as const) {
      const r = t.row(id);
      expect(r.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
      expect(r.find((e) => e.hasClass('olv-ah-reason'))?.ownText).toBe(`Terrain run: ${reason}`);
      expect(run(id).ownText).toBe(`Run ${name}`);
      expect(run(id).dataset.tip).toBe(`Run terrain analysis, then ${name}.`);
      expect(labPageStatus(id)).toEqual({ tone: 'review', badge: 'Review', reason: `Terrain run: ${reason}` });
    }
    expect(shell.hasClass('olv-hidden')).toBe(true);
    run('flow-pulse').fire('click');
    await tick();
    expect(t.runAction).toHaveBeenLastCalledWith('analyse.flowPulse');
    // The clip box put back: the map built on this run is offered again.
    stale = false;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(run('flow-pulse').ownText).toBe('Open Flow Pulse');
    expect(shell.hasClass('olv-hidden')).toBe(false);
    expect(labPageStatus('flow-pulse')?.badge).toBe('Ready');
  });
});

describe('a lab notice and a lab run after the held result goes out of date', () => {
  it('the needs-ground notice left by a re-run that made no result never reads as the lab result once the run is current', async () => {
    const { FRESHNESS_STANDING } = await import('../src/science/analysisFreshness');
    const { openLabSurface, labPageStatus } = await import('../src/ui/labSurface');
    let stale = true;
    const surface = { id: 'a' };
    const ready = { readiness: 'ready' as const, reason: 'Producer ground.' };
    const t = await make(['dtm', 'contours'], { tier: 'Good', verdict: 'Ready for terrain products.' }, {
      runCapabilities: () => ({ dtm: ready, contours: ready, ...(stale ? { stale: true } : {}) }),
      runStaleReason: () => (stale ? FRESHNESS_STANDING.clip : null),
      currentResult: () => ({ dtm: surface }),
    });
    const shell = t.host.find((e) => e.dataset.page === 'flow-pulse')!;
    // The terrain re-run gathered nothing: the lab opened on no surface, over the out-of-date run.
    const notice = new FakeEl('div');
    const needs = new FakeEl('div');
    needs.className = 'olv-lab-needs';
    notice.append(needs);
    openLabSurface('flow-pulse', 'Flow Pulse', notice as unknown as HTMLElement);
    const run = () => t.row('flow-pulse').find((e) => e.hasClass('olv-ah-run'))!;
    expect(shell.hasClass('olv-hidden')).toBe(true);
    expect(run().ownText).toBe('Run Flow Pulse');
    // The clip box put back: the run is current, and the notice is still not a result.
    stale = false;
    t.setState({ facts, view: undefined, produced: new Set<ProductId>(['dtm', 'contours']) });
    expect(run().ownText).toBe('Run Flow Pulse');
    expect(run().dataset.tip).toBe('Run Flow Pulse on the latest ground surface.');
    expect(shell.hasClass('olv-hidden')).toBe(true);
    expect(labPageStatus('flow-pulse')?.badge).toBe('Ready');
  });

  it('tells the lab runs where their surface stands, and drops one once another result is held', async () => {
    const { labRun, labSurfaceStanding, publishLabRun } = await import('../src/app/results/resultSignals');
    let stale = false;
    let surface: object = { id: 'a' };
    const t = await make(['dtm', 'contours'], { tier: 'Good', verdict: 'Ready for terrain products.' }, {
      runStaleReason: () => (stale ? 'The clip box changed since this run.' : null),
      currentResult: () => ({ dtm: surface }),
    });
    const built = surface;
    publishLabRun('flow-pulse', { outcome: { ok: true }, layerId: 'a', filename: null, surface: built });
    expect(labSurfaceStanding(built)).toBe('current');
    stale = true;
    t.aw.refresh();
    expect(labSurfaceStanding(built)).toBe('held');
    expect(labRun('flow-pulse')).not.toBeNull();
    stale = false;
    t.aw.refresh();
    expect(labSurfaceStanding(built)).toBe('current');
    // A new terrain result on this scan.
    surface = { id: 'b' };
    t.aw.refresh();
    expect(labSurfaceStanding(built)).toBe('gone');
    expect(labRun('flow-pulse')).toBeNull();
  });
});

describe('workspace router depth limit', () => {
  it('refuses a page whose parent has a parent', async () => {
    const { DesktopWorkspace } = await import('../src/ui/workspace/DesktopWorkspace');
    const { createWorkspaceRouter } = await import('../src/app/workspace/workspaceRouter');
    const ws = new DesktopWorkspace({ storage: { getItem: () => null, setItem: () => undefined } });
    const page = (parent?: string) => ({ title: 'x', element: () => null, ...(parent ? { parent } : {}) });
    expect(() => createWorkspaceRouter(ws, { analyse: { a: page(), b: page('a') } })).not.toThrow();
    expect(() => createWorkspaceRouter(ws, { analyse: { a: page(), b: page('a'), c: page('b') } })).toThrow(/top-level/);
    expect(() => createWorkspaceRouter(ws, { analyse: { b: page('missing') } })).toThrow(/top-level/);
  });
});

describe('Analyse home: lab first use', () => {
  it('each lab row carries its purpose line', async () => {
    const { LAB_PURPOSE } = await import('../src/process/labGuideCopy');
    const t = await make();
    for (const id of ['flow-pulse', 'terrain-access', 'observatory'] as const) {
      expect(t.row(id).find((e) => e.hasClass('olv-ah-hint'))?.ownText).toBe(LAB_PURPOSE[id]);
    }
    expect(t.row('terrain').find((e) => e.hasClass('olv-ah-hint'))).toBeUndefined();
  });

  it('a lab page leads with the lab: its status goes to the lab chip, not a page header', async () => {
    const { labPageStatus } = await import('../src/ui/labSurface');
    const t = await make(['dtm', 'contours'], { tier: 'Preview', verdict: 'Still streaming: preview only.' });
    for (const id of ['flow-pulse', 'terrain-access'] as const) {
      const shell = t.host.find((e) => e.dataset.page === id)!;
      expect(shell.find((e) => e.hasClass('olv-at-verdict'))!.hidden).toBe(true);
      expect(shell.find((e) => e.hasClass('olv-why'))!.hidden).toBe(true);
      expect(labPageStatus(id)).toEqual({ tone: 'review', badge: 'Review', reason: 'Terrain run: Still streaming: preview only.' });
    }
    // Other pages keep their header.
    expect(t.host.find((e) => e.dataset.page === 'observatory')!.find((e) => e.hasClass('olv-at-verdict'))!.hidden).not.toBe(true);
  });
});

describe('Analyse home: step track', () => {
  const home = (t: { aw: { home: unknown } }): FakeEl => t.aw.home as FakeEl;
  const dotOf = (row: FakeEl): FakeEl => row.find((e) => e.hasClass('olv-lt-stop-mark'))!.find((e) => e.hasClass('olv-lt-dot'))!;
  const branchIds = (t: { aw: { home: unknown } }): string[] =>
    home(t).find((e) => e.hasClass('olv-ah-branches'))!.findAll((e) => !!e.dataset.analysis).map((e) => e.dataset.analysis);

  it('before a run Terrain is the next step: the one pulsing dot and the one bright button', async () => {
    const t = await make();
    expect(home(t).find((e) => e.hasClass('olv-ah-list'))!.hasClass('olv-lt-rail')).toBe(true);
    const terrain = t.row('terrain');
    expect(terrain.hasClass('olv-lt-stop')).toBe(true);
    expect(dotOf(terrain).hasClass('is-next')).toBe(true);
    expect(dotOf(terrain).attrs['aria-hidden']).toBe('true');
    const run = terrain.find((e) => e.ownText === 'Run terrain analysis')!;
    expect(run.hasClass('olv-ah-run')).toBe(true);
    expect(run.hasClass('olv-lt-go')).toBe(true);
    expect(home(t).findAll((e) => e.hasClass('is-next'))).toHaveLength(1);
    expect(home(t).findAll((e) => e.hasClass('olv-lt-go'))).toHaveLength(1);
  });

  it('Flow Pulse and Terrain Access branch off the second stop; the other analyses stay off the track', async () => {
    const t = await make();
    const stop = home(t).find((e) => e.hasClass('olv-ah-stop'))!;
    expect(stop.hasClass('olv-lt-stop')).toBe(true);
    expect(stop.find((e) => e.hasClass('olv-ah-stop-title'))?.ownText).toBe('Use the surface');
    expect(branchIds(t)).toEqual(['flow-pulse', 'terrain-access']);
    for (const id of ['flow-pulse', 'terrain-access']) {
      const r = t.row(id);
      expect(r.hasClass('olv-ah-branch'), id).toBe(true);
      expect(r.find((e) => e.hasClass('olv-ah-glyph'))?.attrs['aria-hidden'], id).toBe('true');
      expect(r.find((e) => e.hasClass('olv-ah-run'))!.hasClass('olv-lt-go'), id).toBe(false);
    }
    for (const id of ['observatory', 'objects']) {
      expect(t.row(id).hasClass('olv-ah-branch'), id).toBe(false);
      expect(t.row(id).hasClass('olv-lt-stop'), id).toBe(false);
    }
    // The order of the rows is the order the statuses list them in.
    expect(home(t).findAll((e) => !!e.dataset.analysis).map((e) => e.dataset.analysis))
      .toEqual(['terrain', 'flow-pulse', 'terrain-access', 'observatory', 'objects']);
  });

  it('after a run Terrain folds to a fact line with Change, and nothing pulses', async () => {
    const t = await make(['dtm', 'contours']);
    const terrain = t.row('terrain');
    expect(dotOf(terrain).hasClass('is-done')).toBe(true);
    expect(terrain.find((e) => e.hasClass('olv-lt-line'))!.hasClass('is-lit')).toBe(true);
    const fact = terrain.find((e) => e.hasClass('olv-ah-reason'))!;
    expect(fact.hasClass('olv-lt-fact')).toBe(true);
    expect(fact.ownText).toBe('The latest run produced a DTM.');
    expect(home(t).findAll((e) => e.hasClass('is-next'))).toHaveLength(0);
    expect(home(t).findAll((e) => e.hasClass('olv-lt-go'))).toHaveLength(0);
    expect(terrain.find((e) => e.hasClass('olv-ah-mini'))).toBeUndefined();
    expect(branchIds(t)).toEqual(['contours', 'flow-pulse', 'terrain-access']);
    const change = terrain.find((e) => e.ownText === 'Change')!;
    expect(change.hasClass('olv-lt-quiet')).toBe(true);
    // Its name says what it changes and still starts with the word on the button.
    expect(change.attrs['aria-label']).toBe('Change the terrain run');
    change.fire('click');
    await tick();
    expect(t.router.route().page).toBe('terrain');
  });

  it('the Terrain step shows what the run does, with moving dashes only while it runs', async () => {
    let busy = false;
    const t = await make([], null, { busy: () => busy });
    const mini = (): FakeEl | undefined => t.row('terrain').find((e) => e.hasClass('olv-ah-mini'));
    expect(mini()!.attrs.role).toBe('img');
    expect(mini()!.attrs['aria-label']).toBe('Points, then ground, then surface');
    expect(mini()!.findAll((e) => e.hasClass('olv-lt-label')).map((e) => e.ownText)).toEqual(['Points', 'Ground', 'Surface']);
    expect(mini()!.findAll((e) => e.hasClass('is-running'))).toHaveLength(0);
    busy = true;
    t.aw.refresh();
    expect(mini()!.findAll((e) => e.hasClass('olv-lt-line') && e.hasClass('is-running'))).toHaveLength(2);
    // The dashes are not the only sign of the run: the name says it too.
    expect(mini()!.attrs['aria-label']).toBe('Running: points, then ground, then surface');
  });

  it('a run that is not usable marks the Terrain step with a notice dot, not a tick', async () => {
    const t = await make(['dtm', 'contours'], { tier: 'Blocked', verdict: 'Not usable for terrain products as-is.' });
    const terrain = t.row('terrain');
    expect(dotOf(terrain).hasClass('is-note')).toBe(true);
    expect(terrain.find((e) => e.hasClass('olv-ah-reason'))!.hasClass('olv-lt-fact')).toBe(false);
    expect(terrain.find((e) => e.ownText === 'Change')).toBeUndefined();
  });

  for (const tier of ['Preview', 'Limited'] as const) {
    it(`a ${tier} run holds the Terrain step at a notice: no tick, no lit line, no fact line`, async () => {
      const verdict = `${tier} surface: check it before relying on it.`;
      const t = await make(['dtm', 'contours'], { tier, verdict });
      const terrain = t.row('terrain');
      expect(terrain.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Review');
      expect(terrain.dataset.state).toBe('note');
      expect(dotOf(terrain).hasClass('is-note')).toBe(true);
      expect(dotOf(terrain).hasClass('is-done')).toBe(false);
      expect(terrain.find((e) => e.hasClass('olv-lt-line'))!.hasClass('is-lit')).toBe(false);
      // The reason stays a notice (the review row's own style), never the calm fact line.
      const reason = terrain.find((e) => e.hasClass('olv-ah-reason'))!;
      expect(reason.ownText).toBe(verdict);
      expect(reason.hasClass('olv-lt-fact')).toBe(false);
      expect(terrain.find((e) => e.ownText === 'Change')).toBeUndefined();
      // The second stop is not drawn as reached, but its rows keep the controls they had.
      const stop = home(t).find((e) => e.hasClass('olv-ah-stop'))!;
      expect(stop.hasClass('is-open')).toBe(false);
      expect(stop.findAll((e) => e.hasClass('is-here'))).toHaveLength(0);
      expect(t.row('flow-pulse').find((e) => e.hasClass('olv-ah-run'))).toBeDefined();
      expect(home(t).findAll((e) => e.hasClass('is-next'))).toHaveLength(0);
    });
  }
});

describe('Contours after a terrain run that drew no lines', () => {
  const reason = 'The relief (0.3 m) is too small for the finest contour interval offered (0.5 m), so no contours are drawn.';
  const texts = (root: FakeEl): string[] => root.findAll(() => true).map((e) => e.ownText);

  it('the Terrain page link and the Contours page give the run\'s reason, never Needs terrain', async () => {
    const t = await make(['dtm'], { tier: 'Good', verdict: 'Ready for DEM export, measurement and inspection.' }, { runNoContourReason: () => reason });
    const link = t.links.find((e) => e.hasClass('olv-at-link'))!;
    expect(link.find((e) => e.hasClass('olv-ah-badge'))?.ownText).toBe('Blocked');
    const page = t.host.find((e) => e.dataset.page === 'contours')!;
    expect(texts(page)).toContain(reason);
    for (const root of [t.links, t.host]) {
      for (const s of texts(root)) {
        expect(s).not.toMatch(/Needs terrain|Run terrain analysis first/);
      }
    }
  });

  it('a run on another scan still asks for terrain on this one', async () => {
    const t = await make(['dtm'], null, { runIsForOtherScan: () => true, runNoContourReason: () => reason });
    const page = t.host.find((e) => e.dataset.page === 'contours')!;
    expect(texts(page)).not.toContain(reason);
  });
});
