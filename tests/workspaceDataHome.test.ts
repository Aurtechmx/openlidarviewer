/**
 * workspaceDataHome.test.ts
 *
 * The Data home: the layer list plus compact Classes and Source rows, the
 * Classes page that shows the live class legend, Layer Health kept in the
 * Inspector (a row only while the right rail is collapsed), the empty state,
 * and the removed mode switch on file open.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

beforeAll(installLiveFakeDom);

const CLASSES = [
  { code: 2, name: 'Ground', share: 61.2, color: [150, 100, 50] as const },
  { code: 5, name: 'High Vegetation', share: 30, color: [0, 120, 0] as const },
  { code: 6, name: 'Building', share: 0.04, color: [200, 0, 0] as const },
  { code: 9, name: 'Water', share: 4.5, color: [0, 0, 220] as const },
  { code: 7, name: 'Noise', share: 3, color: [9, 9, 9] as const },
  { code: 1, name: 'Unclassified', share: 1.26, color: [5, 5, 5] as const },
];
const store = { data: new Map<string, string>(), getItem(k: string) { return this.data.get(k) ?? null; }, setItem(k: string, v: string) { this.data.set(k, v); } };

function deps(over: Partial<Record<string, unknown>> = {}) {
  return {
    hasScan: () => true,
    classRows: () => CLASSES,
    storage: store,
    sourceSummary: () => 'LAZ, NAD83 / UTM zone 15N',
    inspectorCollapsed: () => false,
    openClasses: vi.fn(),
    openSource: vi.fn(),
    openLayerHealth: vi.fn(),
    openFile: vi.fn(),
    ...over,
  };
}

async function home(over: Partial<Record<string, unknown>> = {}) {
  const { createDataHome } = await import('../src/app/workspace/dataHome');
  const d = deps(over);
  const h = createDataHome(d as never);
  const root = h.element as unknown as FakeEl;
  const rows = root.findAll((e) => e.hasClass('olv-data-row') || e.hasClass('olv-data-class-toggle'));
  const byLabel = (l: string): FakeEl => rows.filter((r) => r.textContent.startsWith(l)).find((r) => !r.hidden) ?? rows.find((r) => r.textContent.startsWith(l))!;
  const empty = root.find((e) => e.hasClass('olv-data-empty'))!;
  return { h, d, root, byLabel, empty };
}

describe('Data home rows', () => {
  beforeEach(() => store.data.clear());

  it('shows the class count and the source summary', async () => {
    const t = await home();
    expect(t.byLabel('Classes').textContent).toContain('6 detected');
    expect(t.byLabel('Source and metadata').textContent).toContain('LAZ, NAD83 / UTM zone 15N');
    expect(t.byLabel('Classes').hidden).toBe(false);
    expect(t.empty.hidden).toBe(true);
  });

  it('rows navigate and nothing else', async () => {
    const t = await home();
    t.root.find((e) => e.hasClass('olv-data-class-open'))!.fire('click');
    t.byLabel('Source and metadata').fire('click');
    expect(t.d.openClasses).toHaveBeenCalledTimes(1);
    expect(t.d.openSource).toHaveBeenCalledTimes(1);
    expect(t.d.openFile).not.toHaveBeenCalled();
  });

  it('shows the Layer Health row only while the right rail is collapsed', async () => {
    let collapsed = false;
    const t = await home({ inspectorCollapsed: () => collapsed });
    expect(t.byLabel('Layer Health').hidden).toBe(true);
    collapsed = true;
    t.h.refresh();
    expect(t.byLabel('Layer Health').hidden).toBe(false);
    t.byLabel('Layer Health').fire('click');
    expect(t.d.openLayerHealth).toHaveBeenCalledTimes(1);
  });

  it('with no scan shows only the open prompt, wired to the open action', async () => {
    const t = await home({ hasScan: () => false });
    expect(t.empty.hidden).toBe(false);
    expect(t.empty.textContent).toContain('Open a scan to begin.');
    expect(t.root.find((e) => e.hasClass('olv-data-class-section'))!.hidden).toBe(true);
    for (const l of ['Source and metadata', 'Layer Health']) expect(t.byLabel(l).hidden).toBe(true);
    t.empty.find((e) => e.tagName === 'button')!.fire('click');
    expect(t.d.openFile).toHaveBeenCalledTimes(1);
  });
});

describe('Data home class list', () => {
  beforeEach(() => store.data.clear());
  const items = (root: FakeEl): FakeEl[] => root.findAll((e) => e.hasClass('olv-data-class-item'));

  it('opens the list by default for a classified scan, one item per class', async () => {
    const t = await home();
    const toggle = t.root.find((e) => e.hasClass('olv-data-class-toggle'))!;
    const body = t.root.find((e) => e.hasClass('olv-data-class-body'))!;
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe('olv-data-class-list');
    expect(body.hidden).toBe(false);
    expect(items(t.root)).toHaveLength(6);
    expect(items(t.root)[0].textContent).toContain('Ground');
    expect(items(t.root)[0].textContent).toContain('61%');
    expect(items(t.root)[2].textContent).toContain('<0.1%');
    // The compact row is replaced while the list is available.
    expect(t.root.find((e) => e.hasClass('olv-data-row') && e.textContent.startsWith('Classes'))!.hidden).toBe(true);
  });

  it('collapses on click, remembers the choice, and a new home starts collapsed', async () => {
    const t = await home();
    const toggle = t.root.find((e) => e.hasClass('olv-data-class-toggle'))!;
    toggle.fire('click');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(t.root.find((e) => e.hasClass('olv-data-class-body'))!.hidden).toBe(true);
    t.h.refresh();
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    const again = await home();
    expect(again.root.find((e) => e.hasClass('olv-data-class-toggle'))!.getAttribute('aria-expanded')).toBe('false');
    toggle.fire('click');
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('still works when storage throws', async () => {
    const bad = { getItem() { throw new Error('x'); }, setItem() { throw new Error('x'); } };
    const t = await home({ storage: bad });
    const toggle = t.root.find((e) => e.hasClass('olv-data-class-toggle'))!;
    toggle.fire('click');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
  });

  it('Open Classes navigates; list items are not controls', async () => {
    const t = await home();
    t.root.find((e) => e.hasClass('olv-data-class-open'))!.fire('click');
    expect(t.d.openClasses).toHaveBeenCalledTimes(1);
    expect(items(t.root).every((i) => i.tagName !== 'button' && i.listenerCount('click') === 0)).toBe(true);
  });

  it('names the list, makes the capped list reachable, and states the sample basis', async () => {
    let sampled = false;
    const t = await home({ classesSampled: () => sampled });
    const list = t.root.find((e) => e.hasClass('olv-data-class-list'))!;
    const note = t.root.find((e) => e.hasClass('olv-data-class-basis'))!;
    expect(list.getAttribute('aria-label')).toBe('Classes');
    expect((list as unknown as { tabIndex: number }).tabIndex).toBe(0);
    expect(note.hidden).toBe(true);
    sampled = true;
    t.h.refresh();
    expect(note.hidden).toBe(false);
    expect(note.textContent).toContain('loaded display sample');
  });

  it('caps the list height in the stylesheet', () => {
    const css = readFileSync(join(__dirname, '..', 'src/styles/73-desktop-workspace.css'), 'utf8');
    const rule = css.match(/\.olv-data-class-list \{[^}]*\}/)![0];
    expect(rule).toMatch(/max-height:/);
    expect(rule).toMatch(/overflow-y:\s*auto/);
  });

  it('is hidden with no scan', async () => {
    const t = await home({ hasScan: () => false });
    expect(t.root.find((e) => e.hasClass('olv-data-class-section'))!.hidden).toBe(true);
    expect(items(t.root)).toHaveLength(0);
  });

  it('keeps the compact None detected row when there is no classification', async () => {
    const t = await home({ classRows: () => [] });
    expect(t.root.find((e) => e.hasClass('olv-data-class-section'))!.hidden).toBe(true);
    const row = t.root.find((e) => e.hasClass('olv-data-row') && e.textContent.startsWith('Classes'))!;
    expect(row.hidden).toBe(false);
    expect(row.textContent).toContain('None detected');
    row.fire('click');
    expect(t.d.openClasses).toHaveBeenCalledTimes(1);
  });

  it('says derived classes are derived, in the value, its name and a caption', async () => {
    const t = await home({ classesProvenance: () => 'derived' });
    const toggle = t.root.find((e) => e.hasClass('olv-data-class-toggle'))!;
    expect(toggle.textContent).toContain('6 derived');
    expect(toggle.textContent).not.toContain('detected');
    expect(toggle.getAttribute('aria-label')).toBe('Classes, 6 derived');
    const note = t.root.find((e) => e.hasClass('olv-data-class-prov'))!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe("Derived by Auto-classify, not the producer's classes.");
  });

  it('says a fill kept the file\'s own classes, and names a clear', async () => {
    const filled = await home({ classesProvenance: () => 'filled' });
    expect(filled.root.find((e) => e.hasClass('olv-data-class-toggle'))!.textContent).toContain('6 · gaps derived');
    expect(filled.root.find((e) => e.hasClass('olv-data-class-prov'))!.textContent).toBe("Unclassified points filled by Auto-classify. The other classes are the file's own.");
    const cleared = await home({ classesProvenance: () => 'cleared', classRows: () => [CLASSES[5]] });
    expect(cleared.root.find((e) => e.hasClass('olv-data-class-toggle'))!.textContent).toContain('Cleared');
    expect(cleared.root.find((e) => e.hasClass('olv-data-class-prov'))!.textContent).toBe('Classes cleared for this session.');
    const source = await home({ classesProvenance: () => 'source' });
    expect(source.root.find((e) => e.hasClass('olv-data-class-prov'))!.hidden).toBe(true);
  });

  it('names classes of unknown origin, and never as the file producer\'s', async () => {
    const t = await home({ classesProvenance: () => 'unknown' });
    expect(t.root.find((e) => e.hasClass('olv-data-class-toggle'))!.textContent).toContain('6 · origin unknown');
    const note = t.root.find((e) => e.hasClass('olv-data-class-prov'))!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toMatch(/^Origin unknown: these classes were changed in OpenLiDARViewer, and how is not recorded\./);
  });

  it('states hand edits on the file\'s own, cleared, derived and unknown-origin classes, in the value, its name and a caption', async () => {
    const toggle = (t: Awaited<ReturnType<typeof home>>) => t.root.find((e) => e.hasClass('olv-data-class-toggle'))!;
    const note = (t: Awaited<ReturnType<typeof home>>) => t.root.find((e) => e.hasClass('olv-data-class-prov'))!;
    const source = await home({ classesProvenance: () => 'source', classesHandEdited: () => true });
    expect(toggle(source).textContent).toContain('6 detected, edited');
    expect(toggle(source).getAttribute('aria-label')).toBe('Classes, 6 detected, edited');
    expect(note(source).hidden).toBe(false);
    expect(note(source).textContent).toBe("The file's own classes with hand edits made in the viewer.");
    const cleared = await home({ classesProvenance: () => 'cleared', classesHandEdited: () => true, classRows: () => [CLASSES[5], CLASSES[0]] });
    expect(toggle(cleared).textContent).toContain('Cleared, edited');
    expect(note(cleared).textContent).toBe('Classes cleared for this session, then edited by hand.');
    const derived = await home({ classesProvenance: () => 'derived', classesHandEdited: () => true });
    expect(toggle(derived).textContent).toContain('6 derived, edited');
    expect(note(derived).textContent).toBe("Derived by Auto-classify, then edited by hand. Not the producer's classes.");
    // Unedited classes keep their own words.
    const plain = await home({ classesProvenance: () => 'source', classesHandEdited: () => false });
    expect(toggle(plain).textContent).toContain('6 detected');
    expect(toggle(plain).textContent).not.toContain('edited');
    expect(note(plain).hidden).toBe(true);
    const unknown = await home({ classesProvenance: () => 'unknown', classesHandEdited: () => true });
    expect(toggle(unknown).textContent).toContain('6 · origin unknown, edited');
    expect(note(unknown).textContent).toBe("Origin unknown: these classes were changed in OpenLiDARViewer, and how is not recorded. They also hold hand edits made in the viewer. Not read as the producer's.");
    const unknownPlain = await home({ classesProvenance: () => 'unknown', classesHandEdited: () => false });
    expect(toggle(unknownPlain).textContent).not.toContain('edited');
    const filled = await home({ classesProvenance: () => 'filledEdited', classesHandEdited: () => true });
    expect(toggle(filled).textContent).toContain('6 · gaps derived, edited');
  });

  it('says the kept classes hold hand edits after a fill that kept them', async () => {
    const t = await home({ classesProvenance: () => 'filledEdited' });
    expect(t.root.find((e) => e.hasClass('olv-data-class-toggle'))!.textContent).toContain('6 · gaps derived, edited');
    const note = t.root.find((e) => e.hasClass('olv-data-class-prov'))!;
    expect(note.hidden).toBe(false);
    expect(note.textContent).toBe("Unclassified points filled by Auto-classify. The other classes are the file's own with hand edits made in the viewer.");
  });

  it('offers Auto-classify on a scan with no classes, and runs it', async () => {
    const run = vi.fn();
    const t = await home({ classRows: () => [], classifyOffer: () => ({ kind: 'auto', label: 'Auto-classify scan', run }) });
    const row = t.root.find((e) => e.hasClass('olv-data-row') && e.textContent.startsWith('Classes'))!;
    expect(row.textContent).toContain('None · can be derived');
    expect(row.getAttribute('aria-label')).toBe('Classes, None · can be derived');
    const btn = t.root.find((e) => e.hasClass('olv-data-class-derive'))!;
    expect(btn.hidden).toBe(false);
    expect(btn.textContent).toBe('Auto-classify scan');
    btn.fire('click');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('offers Auto-classify beside classes 0 and 1 only, never Fill on the Data tab', async () => {
    const only01 = await home({ classRows: () => [CLASSES[5]], classifyOffer: () => ({ kind: 'auto', label: 'Auto-classify scan', run: vi.fn() }) });
    expect(only01.root.find((e) => e.hasClass('olv-data-class-derive'))!.hidden).toBe(false);
    const fill = await home({ classifyOffer: () => ({ kind: 'fill', label: 'Fill unclassified points', run: vi.fn() }) });
    expect(fill.root.find((e) => e.hasClass('olv-data-class-derive'))!.hidden).toBe(true);
    const none = await home({ classRows: () => [], classifyOffer: () => null });
    expect(none.root.find((e) => e.hasClass('olv-data-class-derive'))!.hidden).toBe(true);
    expect(none.root.find((e) => e.hasClass('olv-data-row') && e.textContent.startsWith('Classes'))!.textContent).toContain('None detected');
  });

  it('sets class names as text, never markup', async () => {
    const t = await home({ classRows: () => [{ code: 99, name: '<img src=x onerror=1>', share: 5, color: [1, 2, 3] }] });
    const item = items(t.root)[0];
    expect(item.textContent).toContain('<img src=x onerror=1>');
    expect(item.children.every((c) => c.children.length === 0)).toBe(true);
  });
});

describe('Data home reading layout', () => {
  beforeEach(() => store.data.clear());
  const cls = (root: FakeEl, c: string): FakeEl => root.find((e) => e.hasClass(c))!;

  it('heads the tab with the file name and its facts on one line', async () => {
    const t = await home({ sourceName: () => 'survey_north.copc.laz' });
    const head = cls(t.root, 'olv-data-head');
    expect(head.hidden).toBe(false);
    expect(cls(head, 'olv-data-head-name').textContent).toBe('survey_north.copc.laz');
    const fact = cls(head, 'olv-data-head-fact');
    expect(fact.hasClass('olv-lt-fact')).toBe(true);
    expect(fact.textContent).toBe('LAZ, NAD83 / UTM zone 15N');
    // The row still says it for assistive tech; the head carries it for the eye.
    expect(t.root.hasClass('has-head')).toBe(true);
    expect(t.byLabel('Source and metadata').getAttribute('aria-label')).toBe('Source and metadata, LAZ, NAD83 / UTM zone 15N');
  });

  it('shows no head without a file name or without a scan', async () => {
    const unnamed = await home();
    expect(cls(unnamed.root, 'olv-data-head').hidden).toBe(true);
    expect(unnamed.root.hasClass('has-head')).toBe(false);
    const closed = await home({ hasScan: () => false, sourceName: () => 'a.laz' });
    expect(cls(closed.root, 'olv-data-head').hidden).toBe(true);
  });

  it('sets the file name as text, never markup', async () => {
    const t = await home({ sourceName: () => '<b>x</b>.laz' });
    const name = cls(t.root, 'olv-data-head-name');
    expect(name.textContent).toBe('<b>x</b>.laz');
    expect(name.children).toHaveLength(0);
  });

  it('draws the class shares as one bar, a part per class, as decoration', async () => {
    const t = await home();
    const bar = cls(t.root, 'olv-lt-sharebar');
    expect(bar.getAttribute('aria-hidden')).toBe('true');
    const parts = bar.findAll((e) => e.hasClass('olv-lt-sharebar-part'));
    expect(parts).toHaveLength(6);
    expect((parts[0].style as unknown as { flexGrow: string }).flexGrow).toBe('61.2');
    expect((parts[0].style as unknown as { background: string }).background).toBe('rgb(150, 100, 50)');
    // The list beside it still carries every name and figure.
    expect(t.root.findAll((e) => e.hasClass('olv-data-class-item'))).toHaveLength(6);
    expect(cls(t.root, 'olv-data-class-body').children.indexOf(bar)).toBeLessThan(cls(t.root, 'olv-data-class-body').children.indexOf(cls(t.root, 'olv-data-class-list')));
  });

  it('writes the counts as fact lines and keeps the tab free of a bright button or a track', async () => {
    const t = await home({ classifyOffer: () => ({ kind: 'auto', label: 'Auto-classify scan', run: vi.fn() }) });
    expect(t.root.findAll((e) => e.hasClass('olv-data-row-value')).every((v) => v.hasClass('olv-lt-fact'))).toBe(true);
    for (const c of ['olv-lt-go', 'olv-lt-beam', 'olv-lt-track', 'olv-lt-dot']) expect(t.root.find((e) => e.hasClass(c))).toBeUndefined();
  });

  it('keeps the class block directly before the created layers', async () => {
    const after = new FakeEl('div');
    const t = await home({ afterClasses: after });
    const kids = t.root.children;
    expect(kids.indexOf(after)).toBe(kids.indexOf(cls(t.root, 'olv-data-class-section')) + 1);
  });
});

describe('Classes page', () => {
  async function make() {
    const { DesktopWorkspace } = await import('../src/ui/workspace/DesktopWorkspace');
    const { createWorkspaceRouter } = await import('../src/app/workspace/workspaceRouter');
    let router: ReturnType<typeof createWorkspaceRouter> | null = null;
    const ws = new DesktopWorkspace({ onModeChange: () => router?.sync() });
    const n = (): FakeEl => new FakeEl('section');
    const layers = n(); const dataHome = n(); const legend = n();
    const legendToggle = new FakeEl('input');
    legend.append(legendToggle);
    ws.layoutDesktop({
      dataLayers: layers, dataHome, classLegend: legend, annotation: n(), clip: n(), analyseHome: n(), export: n(),
    } as never);
    router = createWorkspaceRouter(ws, {
      data: { classes: { title: 'Classes', element: () => legend as unknown as HTMLElement } },
    });
    router.sync();
    const host = ws.mode('data') as unknown as FakeEl;
    return { ws, router, host, layers, dataHome, legend, legendToggle };
  }

  it('Data holds the layer list, the rows and the legend, and no Layer Health', async () => {
    const t = await make();
    expect(t.host.children.filter((c) => !c.hasClass('olv-ws-task'))).toEqual([t.layers, t.dataHome, t.legend]);
  });

  it('home hides the legend; the Classes page shows only the live legend', async () => {
    const t = await make();
    t.ws.setMode('data');
    expect(t.legend.hasClass('olv-ws-off')).toBe(true);
    expect(t.layers.hasClass('olv-ws-off')).toBe(false);
    t.router.navigate({ mode: 'data', page: 'classes' });
    expect(t.router.route()).toEqual({ mode: 'data', page: 'classes' });
    expect(t.legend.hasClass('olv-ws-off')).toBe(false);
    expect(t.layers.hasClass('olv-ws-off')).toBe(true);
    expect(t.dataHome.hasClass('olv-ws-off')).toBe(true);
    // Same node with its controls, moved never recreated.
    expect(t.legend.children).toContain(t.legendToggle);
    const header = t.host.find((e) => e.hasClass('olv-ws-task'))!;
    expect(header.textContent).toContain('Classes');
    t.router.back();
    expect(t.router.route()).toEqual({ mode: 'data', page: null });
    expect(t.legend.hasClass('olv-ws-off')).toBe(true);
  });
});

describe('Layer Health placement and mode switches', () => {
  const src = (p: string): string => readFileSync(join(__dirname, '..', p), 'utf8');

  it('the Inspector hands the workspace only the layer list', () => {
    const inspector = src('src/ui/Inspector.ts');
    expect(inspector).toMatch(/workspaceDataElements\(\): \{ layers: HTMLElement \}/);
    // The health slot stays in the Inspector body, right under the layer list's old place.
    expect(inspector).toMatch(/this\._layersSection,\s*\n\s*this\._layerHealthSlot,/);
  });

  it('opening a file does not switch the rail mode', () => {
    const main = src('src/main.ts');
    const body = main.slice(main.indexOf('function handleFile('), main.indexOf('function handleFile(') + 200);
    expect(body).not.toMatch(/showWorkspaceMode/);
  });
});

describe('Created layers on the Data home', () => {
  // Terrain overlays matter most on a scan with no classes, so the list must
  // sit under the Classes block in both cases, never inside the Classes panel.
  it('sits directly under the Classes block for a scan with no classes, and with classes', async () => {
    for (const rows of [[], CLASSES]) {
      const extra = new FakeEl('section');
      extra.className = 'olv-overlay-switches';
      const t = await home({ classRows: () => rows, afterClasses: extra });
      const kids = t.root.children;
      const i = kids.indexOf(extra);
      expect(i).toBeGreaterThan(0);
      expect(kids[i - 1].hasClass('olv-data-class-section')).toBe(true);
      expect(extra.hidden).toBeFalsy();
      expect(t.byLabel('Classes').textContent).toContain(rows.length ? '6 detected' : 'None detected');
    }
  });
});

describe('Data home class list on a streamed scan', () => {
  it('writes no text again when a refresh shows nothing new', async () => {
    // A rewritten text is a new node, and the click of a press on the old one is not sent in every browser.
    for (const over of [{}, { classRows: () => [] }, { classRows: () => [], classifyOffer: () => ({ kind: 'auto', label: 'Auto-classify scan', run: () => undefined }) }]) {
      const t = await home({ sourceName: () => 'a.laz', ...over });
      const written: string[] = [];
      for (const e of t.root.findAll(() => true)) {
        let text = e.textContent;
        Object.defineProperty(e, 'textContent', { configurable: true, get: () => text, set: (v: string) => { written.push(v); text = v; } });
      }
      t.h.refresh();
      expect(written).toEqual([]);
    }
  });

  it('keeps the same rows when a refresh shows nothing new, and rebuilds when a share moves', async () => {
    let rows = CLASSES.map((c) => ({ ...c }));
    const t = await home({ classRows: () => rows });
    const items = () => t.root.findAll((e) => e.hasClass('olv-data-class-item'));
    const first = items()[0];
    t.h.refresh();
    t.h.refresh();
    expect(items()[0]).toBe(first);
    rows = rows.map((r, i) => (i === 0 ? { ...r, share: 50 } : r));
    t.h.refresh();
    expect(items()[0]).not.toBe(first);
    expect(items()[0].textContent).toContain('50');
  });
});
