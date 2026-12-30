/**
 * contourStudioWorkspace.test.ts
 *
 * Controller store behavior + the workspace shell render (spec §5.3/§6/§7),
 * using the node-environment recording DOM stub. Verifies purpose selection
 * dispatches + re-renders, the evidence ladder is tied to the launch state, and
 * a blocked launch disables exports.
 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { createContourStudioController } from '../src/terrain/contourStudio/contourStudioController';
import { renderContourStudioWorkspace } from '../src/ui/contourStudioWorkspace';
import type { ContourStudioLaunchState } from '../src/terrain/contourStudio/contourStudioLaunchState';
import { PURPOSE_META } from '../src/terrain/contourStudio/contourStudioPurpose';

class FakeEl {
  readonly tagName: string;
  className = '';
  textContent = '';
  title = '';
  type = '';
  disabled = false;
  readonly children: FakeEl[] = [];
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Array<() => void>>();
  readonly classList = { contains: (c: string): boolean => this.className.split(/\s+/).includes(c) };
  constructor(tag: string) { this.tagName = tag.toUpperCase(); }
  append(...kids: FakeEl[]): void { for (const k of kids) this.children.push(k); }
  replaceChildren(): void { this.children.length = 0; }
  setAttribute(n: string, v: string): void { this.attrs.set(n, v); }
  getAttribute(n: string): string | null { return this.attrs.get(n) ?? null; }
  addEventListener(t: string, fn: () => void): void {
    const a = this.listeners.get(t) ?? []; a.push(fn); this.listeners.set(t, a);
  }
  click(): void { if (!this.disabled) for (const fn of this.listeners.get('click') ?? []) fn(); }
  fire(type: string): void { for (const fn of this.listeners.get(type) ?? []) fn(); }
  byClass(c: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl): void => { if (n.classList.contains(c)) out.push(n); n.children.forEach(walk); };
    walk(this); return out;
  }
  allText(): string { return this.children.reduce((t, c) => t + ' ' + c.allText(), this.textContent); }
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
});

const AVAILABLE: ContourStudioLaunchState = {
  status: 'available', title: 't', message: 'm', visible: true, actionEnabled: true, actionLabel: 'Create Contour Deliverable',
};
const UNAVAILABLE: ContourStudioLaunchState = {
  status: 'unavailable', title: 't', message: 'm', reasons: ['no surface'], visible: true, actionEnabled: false,
};

describe('createContourStudioController', () => {
  it('dispatches through the reducer and notifies subscribers', () => {
    const c = createContourStudioController();
    const seen = vi.fn();
    c.subscribe(seen);
    c.dispatch({ type: 'set-purpose', purpose: 'engineering-plan' });
    expect(c.getState().purpose).toBe('engineering-plan');
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('unsubscribe stops notifications', () => {
    const c = createContourStudioController();
    const seen = vi.fn();
    const off = c.subscribe(seen);
    off();
    c.dispatch({ type: 'set-purpose', purpose: 'survey-review' });
    expect(seen).not.toHaveBeenCalled();
  });
});

describe('renderContourStudioWorkspace', () => {
  it('offers the purpose as one choice with its description; choosing one dispatches set-purpose', () => {
    const c = createContourStudioController();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE }) as unknown as FakeEl;
    const select = root.byClass('olv-cs-purpose-select')[0] as FakeEl & { value: string };
    expect(select.tagName).toBe('SELECT');
    expect(select.children.map((o) => o.textContent)).toEqual(['Engineering Plan', 'Survey Review', 'Terrain Research', 'Presentation Map', 'Custom']);
    expect(select.value).toBe(c.getState().purpose);
    // The chosen purpose's description is written under it, not only on hover.
    expect(root.byClass('olv-cs-purpose-hint')[0].textContent).toBe(PURPOSE_META[c.getState().purpose].summary);
    select.value = 'survey-review';
    select.fire('change');
    expect(c.getState().purpose).toBe('survey-review');
    // Repainted: the new picker shows the choice and its description.
    const again = root.byClass('olv-cs-purpose-select')[0] as FakeEl & { value: string };
    expect(again.value).toBe('survey-review');
    expect(root.byClass('olv-cs-purpose-hint')[0].textContent).toBe(PURPOSE_META['survey-review'].summary);
  });

  it('renders the generalization toggle; clicking Terrain-aware dispatches set-setting', () => {
    const c = createContourStudioController();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE }) as unknown as FakeEl;
    const modes = root.byClass('olv-cs-genmode-card');
    expect(modes).toHaveLength(2);
    expect(c.getState().surface.generalizeMode).toBe('uniform'); // default is opt-in uniform
    // Order is Uniform, Terrain-aware.
    modes[1].click();
    expect(c.getState().surface.generalizeMode).toBe('terrain-aware');
    // After re-render exactly one mode card is active, in the folded settings.
    expect(root.byClass('is-active')).toHaveLength(1);
    expect(root.byClass('olv-cs-details')[0].byClass('olv-cs-genmode-card')).toHaveLength(2);
    // The settings summary no longer repeats it.
    expect(root.byClass('olv-cs-summary')[0].allText()).not.toContain('Generalization');
  });

  it('evidence ladder claim reflects the launch state', () => {
    const c = createContourStudioController();
    const avail = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE }) as unknown as FakeEl;
    expect(avail.allText()).toContain('Supported');
    const c2 = createContourStudioController();
    const blocked = renderContourStudioWorkspace({ controller: c2, launch: UNAVAILABLE }) as unknown as FakeEl;
    expect(blocked.allText()).toContain('Blocked');
  });

  it('keeps all 8 products: GeoJSON, DXF and Complete in view, the rest folded under a line naming them', () => {
    const c = createContourStudioController();
    const onExport = vi.fn();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, onExport }) as unknown as FakeEl;
    // Map sheet (PDF) + GeoJSON, DXF, Complete (ZIP) + folded PNG, SVG, DEM (ZIP), Terrain report (PDF).
    expect(root.byClass('olv-cs-export-btn')).toHaveLength(8);
    expect(root.byClass('olv-cs-export-quick')[0].children.map((b) => b.textContent)).toEqual(['GeoJSON', 'DXF', 'Complete (ZIP)']);
    const fold = root.byClass('olv-cs-more')[0] as FakeEl & { open: boolean };
    expect(fold.tagName).toBe('DETAILS');
    expect(fold.open).toBe(false);
    expect(fold.children[0].textContent).toBe('More: PNG, SVG, DEM (ZIP), report');
    expect(fold.byClass('olv-cs-export-btn').map((b) => b.textContent)).toEqual(['PNG', 'SVG', 'DEM (ZIP)', 'Terrain report (PDF)']);
    expect(fold.byClass('olv-cs-export-group-label').map((g) => g.textContent)).toEqual(['Image', 'Package', 'Report']);
    // The export language sits with the files that follow it.
    expect(fold.byClass('olv-export-lang')).toHaveLength(1);
    // Opened once, the fold stays open across a purpose change.
    fold.open = true;
    fold.fire('toggle');
    c.dispatch({ type: 'set-purpose', purpose: 'survey-review' });
    expect((root.byClass('olv-cs-more')[0] as FakeEl & { open: boolean }).open).toBe(true);
  });

  it('gives each folded button a tooltip that says what it writes', () => {
    const c = createContourStudioController();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, onExport: vi.fn() }) as unknown as FakeEl;
    const fold = root.byClass('olv-cs-more')[0];
    const tips = Object.fromEntries(fold.byClass('olv-cs-export-btn').map((b) => [b.textContent, b.title]));
    expect(tips).toEqual({
      PNG: 'Export the contour sheet as a PNG image, in the sheet style last chosen.',
      SVG: 'Export the contour sheet as an SVG drawing, in the sheet style last chosen.',
      'DEM (ZIP)': 'Export the DEM package as one ZIP: elevation grids of the bare ground (DTM), the top surface (DSM) and canopy height (CHM), with their metadata sheet.',
      'Terrain report (PDF)': 'Export the terrain report as a PDF: assessment, coverage, hold-out checks and warnings.',
    });
    for (const tip of Object.values(tips)) {
      expect(tip).not.toContain('contour lines as');
      expect(tip).not.toContain('group');
    }
  });

  it('offers the export language with the export products', () => {
    const c = createContourStudioController();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, onExport: vi.fn() }) as unknown as FakeEl;
    expect(root.byClass('olv-export-lang')).toHaveLength(1);
  });

  it('an available launch fires onExport for a chosen product', () => {
    const c = createContourStudioController();
    const onExport = vi.fn();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, onExport }) as unknown as FakeEl;
    root.byClass('olv-cs-export-btn')[0].click();
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it('a blocked launch disables every export product and marks the claim Blocked', () => {
    const c = createContourStudioController();
    const onExport = vi.fn();
    const root = renderContourStudioWorkspace({ controller: c, launch: UNAVAILABLE, onExport }) as unknown as FakeEl;
    const btns = root.byClass('olv-cs-export-btn');
    expect(btns).toHaveLength(8);
    expect(btns.every((b) => b.disabled)).toBe(true);
    btns[0].click();
    expect(onExport).not.toHaveBeenCalled();
    const claim = root.byClass('olv-cs-ladder-claim');
    expect(claim).toHaveLength(1);
    expect(claim[0].allText()).toContain('Blocked');
    expect(root.byClass('is-blocked').length).toBeGreaterThan(0);
  });

  it('renders the review bar rows when a review summary is provided', () => {
    const c = createContourStudioController();
    const review = {
      rows: [
        { key: 'grid' as const, label: 'Grid', value: '0.25 m · recommended', rationale: ['because spacing'], confidence: 'high' as const },
        { key: 'evidence' as const, label: 'Evidence', value: 'Supported', rationale: [], confidence: 'high' as const },
      ],
    };
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, review }) as unknown as FakeEl;
    expect(root.byClass('olv-cs-review')).toHaveLength(1);
    expect(root.allText()).toContain('0.25 m · recommended');
  });

  it('reads top to bottom: purpose, Export with the claim under it, review, then the folded details', () => {
    const c = createContourStudioController();
    const review = { rows: [{ key: 'grid' as const, label: 'Grid', value: '0.5 m', rationale: [], confidence: 'high' as const }] };
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, review }) as unknown as FakeEl;
    const body = root.byClass('olv-cs-body')[0];
    expect(body.children.map((n) => n.className.split(' ')[0])).toEqual(['olv-cs-purposes', 'olv-cs-export', 'olv-cs-review', 'olv-cs-details']);
    // The map sheet leads as the one main button, and the claim is read before anything else is offered.
    const exp = root.byClass('olv-cs-export')[0];
    expect(exp.children.map((n) => n.className.split(' ').find((k) => k !== 'olv-cs-export-btn' && k !== 'is-primary') ?? n.className))
      .toEqual(expect.arrayContaining(['olv-cs-section-head', 'olv-cs-export-main', 'olv-cs-ladder-claim', 'olv-cs-export-sub', 'olv-cs-more']));
    const kinds = exp.children.map((n) => n.className);
    expect(kinds.findIndex((k) => k.includes('olv-cs-export-main'))).toBeLessThan(kinds.findIndex((k) => k.includes('olv-cs-ladder-claim')));
    expect(kinds.findIndex((k) => k.includes('olv-cs-ladder-claim'))).toBeLessThan(kinds.findIndex((k) => k.includes('olv-cs-export-quick')));
    expect(kinds.findIndex((k) => k.includes('olv-cs-export-quick'))).toBeLessThan(kinds.findIndex((k) => k.includes('olv-cs-more')));
    expect(root.byClass('olv-cs-export-main')[0].textContent).toBe('Contour map sheet (PDF)');
  });

  it('the review leaves out the Evidence row; the Claim line states the claim', () => {
    const c = createContourStudioController();
    const review = {
      rows: [
        { key: 'grid' as const, label: 'Grid', value: '0.5 m', rationale: [], confidence: 'high' as const },
        { key: 'evidence' as const, label: 'Evidence', value: 'Exploratory', rationale: [], confidence: 'low' as const },
      ],
    };
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, review }) as unknown as FakeEl;
    const dts = root.byClass('olv-cs-review-label').map((d) => d.textContent);
    expect(dts).toEqual(['Grid']);
    expect(root.byClass('olv-cs-ladder-claim')).toHaveLength(1);
  });

  it('folds the settings summary and the evidence checks, closed by default', () => {
    const c = createContourStudioController();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE }) as unknown as FakeEl;
    const details = root.byClass('olv-cs-details')[0] as FakeEl & { open?: boolean };
    expect(details.tagName).toBe('DETAILS');
    expect(details.open).toBe(false);
    expect(details.byClass('olv-cs-details-summary')[0].textContent).toBe('Settings and evidence checks');
    expect(details.byClass('olv-cs-summary')).toHaveLength(1);
    expect(details.byClass('olv-cs-ladder-row')).toHaveLength(6);
    // The claim is not folded away with them.
    expect(details.byClass('olv-cs-ladder-claim')).toHaveLength(0);
  });

  it('keeps the details open across a purpose change once opened', () => {
    const c = createContourStudioController();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE }) as unknown as FakeEl;
    const first = root.byClass('olv-cs-details')[0] as FakeEl & { open?: boolean };
    first.open = true;
    first.fire('toggle');
    c.dispatch({ type: 'set-purpose', purpose: 'survey-review' });
    const again = root.byClass('olv-cs-details')[0] as FakeEl & { open?: boolean };
    expect(again).not.toBe(first);
    expect(again.open).toBe(true);
  });

  it('folds the caveats the label or a shown note already says under All caveats, and keeps them in the claim', () => {
    const NSG = 'Suitability: not survey-grade unless validated against ground-truth control.';
    const BELOW = 'The product has not reached its required evidence level.';
    const METRIC = 'Metric contour support is not claimed (unknown vertical unit or geographic CRS).';
    const claim = { label: 'Exploratory', state: 'warn', rationale: [NSG, BELOW, METRIC], supported: false, restates: { label: [BELOW], note: [NSG] } } as const;
    const note = new FakeEl('p');
    note.className = 'olv-analyse-dem-note';
    note.textContent = 'Contour and DEM exports are previews, not survey-grade. Only a sample of the scan was analysed.';
    const c = createContourStudioController();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, claim, claimNote: note as unknown as HTMLElement }) as unknown as FakeEl;
    const line = () => root.byClass('olv-cs-ladder-claim')[0];
    const visibleWhy = () => line().children.filter((k) => k.className === 'olv-cs-ladder-claim-why').map((k) => k.textContent);
    // In view: the label, the scan's own caveat and the note; the restated two fold.
    expect(visibleWhy()).toEqual([METRIC]);
    const folded = line().byClass('olv-cs-claim-folded')[0] as FakeEl & { hidden: boolean; id: string };
    expect(folded.hidden).toBe(true);
    expect(folded.children.map((k) => k.textContent)).toEqual([NSG, BELOW]);
    const more = line().byClass('olv-cs-claim-more')[0];
    expect(more.textContent).toBe('All caveats');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(more.getAttribute('aria-controls')).toBe(folded.id);
    // On the label's row: right after the value.
    expect(line().children.indexOf(more)).toBe(2);
    for (const why of claim.rationale) expect(line().allText()).toContain(why);
    more.click();
    expect(folded.hidden).toBe(false);
    expect(more.getAttribute('aria-expanded')).toBe('true');
    // Open stays open across a purpose change.
    c.dispatch({ type: 'set-purpose', purpose: 'survey-review' });
    expect((line().byClass('olv-cs-claim-folded')[0] as FakeEl & { hidden: boolean }).hidden).toBe(false);
  });

  it('keeps the suitability caveat in view when no preview note is shown', () => {
    const NSG = 'Suitability: not survey-grade unless validated against ground-truth control.';
    const BELOW = 'The product has not reached its required evidence level.';
    const claim = { label: 'Exploratory', state: 'warn', rationale: [NSG, BELOW], supported: false, restates: { label: [BELOW], note: [NSG] } } as const;
    const note = new FakeEl('p');
    note.className = 'olv-analyse-dem-note';
    const root = renderContourStudioWorkspace({ controller: createContourStudioController(), launch: AVAILABLE, claim, claimNote: note as unknown as HTMLElement }) as unknown as FakeEl;
    const line = root.byClass('olv-cs-ladder-claim')[0];
    expect(line.children.filter((k) => k.className === 'olv-cs-ladder-claim-why').map((k) => k.textContent)).toEqual([NSG]);
    expect(line.byClass('olv-cs-claim-folded')[0].children.map((k) => k.textContent)).toEqual([BELOW]);
  });

  it('folds nothing for a claim without restated caveats', () => {
    const claim = { label: 'Blocked', state: 'blocked', rationale: ['No terrain surface.'], supported: false } as const;
    const root = renderContourStudioWorkspace({ controller: createContourStudioController(), launch: UNAVAILABLE, claim }) as unknown as FakeEl;
    expect(root.byClass('olv-cs-claim-more')).toHaveLength(0);
    expect(root.byClass('olv-cs-ladder-claim')[0].allText()).toContain('No terrain surface.');
  });

  it('shows the host note inside the Claim line, after a repaint too', () => {
    const c = createContourStudioController();
    const note = new FakeEl('p');
    note.className = 'olv-analyse-dem-note';
    note.textContent = 'DEM exports are previews. Only a sample of the scan was analysed. The README states this too.';
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, claimNote: note as unknown as HTMLElement }) as unknown as FakeEl;
    expect(root.byClass('olv-cs-ladder-claim')[0].children).toContain(note);
    c.dispatch({ type: 'set-purpose', purpose: 'engineering-plan' });
    expect(root.byClass('olv-cs-ladder-claim')[0].children).toContain(note);
  });

  it('without a permit claim, the Claim line gives the launch reasons', () => {
    const c = createContourStudioController();
    const launch = { ...AVAILABLE, status: 'exploratory', reasons: ['Vertical units are unknown.'] } as unknown as ContourStudioLaunchState;
    const review = { rows: [{ key: 'evidence' as const, label: 'Evidence', value: 'Exploratory', rationale: ['Vertical units are unknown.'], confidence: 'low' as const }] };
    const root = renderContourStudioWorkspace({ controller: c, launch, review }) as unknown as FakeEl;
    expect(root.byClass('olv-cs-ladder-claim')[0].allText()).toContain('Vertical units are unknown.');
  });

  it('places the DEM options in the Package group, under DEM (ZIP)', () => {
    const c = createContourStudioController();
    const opts = new FakeEl('div');
    opts.className = 'olv-analyse-dem-sensitivity';
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE, onExport: vi.fn(), demOptions: opts as unknown as HTMLElement }) as unknown as FakeEl;
    const groups = root.byClass('olv-cs-export-group');
    const holder = groups.filter((g) => g.children.includes(opts));
    expect(holder).toHaveLength(1);
    expect(holder[0].byClass('olv-cs-export-group-label')[0].textContent).toBe('Package');
    expect(holder[0].allText()).toContain('DEM (ZIP)');
  });

  it('the settings summary reflects the current purpose', () => {
    const c = createContourStudioController();
    const root = renderContourStudioWorkspace({ controller: c, launch: AVAILABLE }) as unknown as FakeEl;
    c.dispatch({ type: 'set-purpose', purpose: 'survey-review' });
    // Exploratory files are still written, with their label.
    expect(root.allText()).toContain('exported with its label, not suited to this purpose');
  });
});
