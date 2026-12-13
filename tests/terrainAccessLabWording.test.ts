/**
 * terrainAccessLabWording.test.ts — what the Terrain Access Lab tells the
 * reader at each step: the headline when the search finds no route, the
 * switch to Set goal after the start, the export result on screen, grades in
 * degrees, the legend under the map, and the form's labels and tips.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import type { DtmGrid } from '../src/terrain/ground/cellConfidence';

beforeAll(() => {
  installLiveFakeDom();
  const doc = (globalThis as unknown as { document: { createElement: (t: string) => unknown; createElementNS?: unknown } }).document;
  doc.createElementNS = (_ns: string, tag: string) => doc.createElement(tag);
  const append = FakeEl.prototype.append;
  FakeEl.prototype.append = function (this: FakeEl, ...kids: (FakeEl | string)[]): void {
    append.call(this, ...kids.map((k) => {
      if (typeof k !== 'string') return k;
      const t = new FakeEl('#text');
      t.textContent = k;
      return t;
    }));
  };
});

const lab = await import('../src/ui/fieldSimulation/terrainAccessLab');
const { describeProfileProblem } = await import('../src/ui/fieldSimulation/terrainAccessProfileForm');

function flatDtm(cols: number, rows: number): DtmGrid {
  const n = cols * rows;
  return {
    z: new Float32Array(n), coverage: new Uint8Array(n).fill(2), confidence: new Float32Array(n).fill(100),
    counts: new Uint32Array(n).fill(1), interpDistanceCells: new Float32Array(n),
    cols, rows, cellSizeM: 1, originH1: 0, originH2: 0,
    crs: 'EPSG:32610', horizontalEpsg: 32610, verticalDatum: null, verticalEpsg: null,
    verticalUnitToMetres: 1, coverageMode: 'full', sourcePointCount: n,
    analyzedPointCount: n, withheldExcluded: true, meanConfidence: 100, warnings: [],
  } as DtmGrid;
}

const byClass = (root: FakeEl, cls: string): FakeEl => {
  const hit = root.find((e) => e.hasClass(cls));
  if (!hit) throw new Error(`no .${cls}`);
  return hit;
};
const key = (k: string) => ({ key: k, preventDefault: () => {} });
const modeButton = (root: FakeEl, value: string): FakeEl =>
  root.find((e) => e.hasClass('olv-ta-segmented-btn') && e.dataset.value === value)!;

function mount(over: { isStale?: () => boolean } = {}) {
  const handle = lab.mountTerrainAccessInteractive({
    dtm: flatDtm(4, 3),
    scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true },
    layerId: 'layer-a',
    filename: 'site',
    verticalScaleResolved: true,
    ...over,
  });
  return { handle, root: handle.element as unknown as FakeEl };
}

async function applyProfile(root: FakeEl): Promise<void> {
  const values = ['test', '30', '30', '1', '0', '0'];
  root.findAll((e) => e.hasClass('olv-ta-field-input'))
    .forEach((input, i) => { (input as unknown as { value: string }).value = values[i] ?? ''; });
  byClass(root, 'olv-ta-form-submit').fire('click');
  // The map is built off the click: wait for the waiting line to go.
  for (let i = 0; i < 100 && root.find((e) => e.hasClass('olv-flow-busy')); i++) await new Promise((r) => setTimeout(r, 0));
}

const runOf = (root: FakeEl) => byClass(root, 'olv-ta-run') as unknown as { onclick: () => Promise<void> };

describe('a search that finds no route', () => {
  const headline = (code: string): string => {
    const card = lab.renderTerrainAccessRunCard({ ok: false, code, reason: 'No eligible path.' } as never) as unknown as FakeEl;
    return byClass(card, 'olv-story-headline').textContent;
  };

  it('says No route found for NO_ROUTE, START_BLOCKED and END_BLOCKED', () => {
    for (const code of ['NO_ROUTE', 'START_BLOCKED', 'END_BLOCKED']) expect(headline(code)).toBe('No route found');
  });

  it('keeps Terrain Access did not run for refusals where the search never started', () => {
    for (const code of ['NO_DTM', 'INSUFFICIENT_EVIDENCE', 'STALE_INPUT', 'RUN_FAILED']) {
      expect(headline(code)).toBe('Terrain Access did not run');
    }
  });

  it('names the controls to try next on a no-route card', () => {
    const card = lab.renderTerrainAccessRunCard({ ok: false, code: 'NO_ROUTE', reason: 'No eligible path.' } as never) as unknown as FakeEl;
    expect(card.textContent).toContain('Move the start or goal, use Inspect a cell to see what blocks it, or edit the profile.');
    const refused = lab.renderTerrainAccessRunCard({ ok: false, code: 'NO_DTM', reason: 'No terrain.' } as never) as unknown as FakeEl;
    expect(refused.textContent).not.toContain('Inspect a cell');
  });

  it('the status chip follows the same rule', () => {
    const input = { dtm: flatDtm(2, 2), scale: { isGeographic: false, latitudeDeg: null, unitToMetres: 1, resolved: true }, verticalScaleResolved: true } as never;
    expect(lab.terrainAccessChipFacts(input, { ok: false, code: 'NO_ROUTE', reason: 'x' } as never).summary).toBe('No route found · reason below');
    expect(lab.terrainAccessChipFacts(input, { ok: false, code: 'TOO_LARGE', reason: 'x' } as never).summary)
      .toBe('Terrain Access did not run · reason below');
  });
});

describe('placing the start', () => {
  it('switches the map to Set goal when no goal is set yet', async () => {
    const { handle, root } = mount();
    await applyProfile(root);
    const canvas = byClass(root, 'olv-ta-grid-canvas');
    canvas.fire('keydown', key('Enter'));
    expect(modeButton(root, 'goal').getAttribute('aria-pressed')).toBe('true');
    expect(byClass(root, 'olv-lab-next').textContent).toBe('Now click a cell for the goal (or use the arrow keys and Enter).');
    canvas.fire('keydown', key('ArrowRight'));
    canvas.fire('keydown', key('Enter'));
    expect((byClass(root, 'olv-ta-run') as unknown as { disabled: boolean }).disabled).toBe(false);
    handle.dispose();
  });

  it('the step line follows a mode chosen by hand', async () => {
    const { handle, root } = mount();
    await applyProfile(root);
    byClass(root, 'olv-ta-grid-canvas').fire('keydown', key('Enter'));
    modeButton(root, 'start').fire('click');
    expect(byClass(root, 'olv-lab-next').textContent).toBe('Choose Set goal, then click a cell on the map (or use the arrow keys and Enter).');
    handle.dispose();
  });

  it('moving the start after the goal is set keeps Set start', async () => {
    const { handle, root } = mount();
    await applyProfile(root);
    const canvas = byClass(root, 'olv-ta-grid-canvas');
    canvas.fire('keydown', key('Enter'));
    canvas.fire('keydown', key('ArrowRight'));
    canvas.fire('keydown', key('Enter'));
    modeButton(root, 'start').fire('click');
    canvas.fire('keydown', key('ArrowDown'));
    canvas.fire('keydown', key('Enter'));
    expect(modeButton(root, 'start').getAttribute('aria-pressed')).toBe('true');
    handle.dispose();
  });
});

describe('a found route', () => {
  async function found(over: { isStale?: () => boolean } = {}) {
    const m = mount(over);
    await applyProfile(m.root);
    const canvas = byClass(m.root, 'olv-ta-grid-canvas');
    canvas.fire('keydown', key('Enter'));
    canvas.fire('keydown', key('ArrowRight'));
    canvas.fire('keydown', key('ArrowDown'));
    canvas.fire('keydown', key('Enter'));
    await runOf(m.root).onclick();
    return m;
  }

  it('shows grades in degrees first and the tangent second', async () => {
    const { handle, root } = await found();
    const card = byClass(root, 'olv-ta-run-card').textContent;
    expect(card).toContain('Max longitudinal grade 0.0° (tangent 0.000)');
    expect(card).toContain('Max cross slope 0.0° (tangent 0.000)');
    expect(card).toContain('P95 longitudinal grade 0.0° (tangent 0.000)');
    handle.dispose();
  });

  it('says to check the route on site in the step line', async () => {
    const { handle, root } = await found();
    expect(byClass(root, 'olv-lab-next').textContent)
      .toBe('Route found. Check it on site before use. Move the start or goal to compare, or use Export package (ZIP) to share it.');
    handle.dispose();
  });

  it('shows an export refusal on screen, not only to screen readers', async () => {
    let stale = false;
    const { handle, root } = await found({ isStale: () => stale });
    stale = true;
    byClass(root, 'olv-ta-export').fire('click');
    await vi.waitFor(() => expect(byClass(root, 'olv-lab-next').textContent).toMatch(/^Export refused\. The result is stale/), { timeout: 5000 });
    const line = byClass(root, 'olv-lab-next').textContent;
    expect(byClass(root, 'olv-ta-live').textContent).toBe(line);
    handle.dispose();
  });

  it('puts the map legend under the map, outside Details', async () => {
    const { handle, root } = await found();
    const legend = byClass(root, 'olv-ta-legend');
    expect(legend.closest('.olv-lab-details')).toBeNull();
    handle.dispose();
  });
});

describe('the profile form', () => {
  it('uses plain names for the two evidence settings and keeps the old term beside them', () => {
    const { handle, root } = mount();
    const text = byClass(root, 'olv-ta-advanced').textContent;
    expect(text).toContain('Low-confidence cells (weak-evidence policy)');
    expect(text).toContain('Cells at edges or gaps (evidence-gap policy)');
    expect(text).toContain('Block low-confidence cells');
    expect(text).toContain('Allow, at higher cost');
    expect(text).toContain('Allow, and report how many');
    expect(text).toContain('Block edge and gap cells');
    handle.dispose();
  });

  it('problem messages name the same settings', () => {
    expect(describeProfileProblem({ field: 'unknownPolicy', reason: 'is required' }))
      .toBe('Low-confidence cells (weak-evidence policy) is required');
    expect(describeProfileProblem({ field: 'evidenceGapPolicy', reason: 'is required' }))
      .toBe('Cells at edges or gaps (evidence-gap policy) is required');
  });

  it('the Apply profile tip says what the button does', () => {
    const { handle, root } = mount();
    expect(byClass(root, 'olv-ta-form-submit').dataset.tip).toBe('Build the map for this profile. You choose the start and goal next.');
    handle.dispose();
  });

  it('the confidence hint says what happens to cells below the minimum', () => {
    expect(lab.TERRAIN_CONFIDENCE_HINT).toContain('Cells below this are blocked or allowed at higher cost, as set under Advanced.');
    expect(lab.TERRAIN_CONFIDENCE_HINT).toContain('return density where measured, distance to data and local roughness where interpolated');
  });

  it('the name hint reads as a hint, not a value to copy', () => {
    const { handle, root } = mount();
    const hints = root.findAll((e) => e.hasClass('olv-ta-field-hint')).map((h) => h.textContent);
    expect(hints[0]).toBe('A label for your records, such as "Site ATV, March"');
    expect(hints[1]).toBe('degrees, uphill or downhill along the direction of travel');
    expect(hints[2]).toBe('degrees, side to side');
    expect(byClass(root, 'olv-ta-form-intro').textContent)
      .toBe('Enter the limits for your vehicle or walker, or start from an example below. You can change them after you see the map.');
    handle.dispose();
  });

  it('the form stage says what to enter once, with no step line repeating the intro', () => {
    const { handle, root } = mount();
    expect(root.findAll((e) => e.hasClass('olv-ta-form-intro'))).toHaveLength(1);
    expect(root.findAll((e) => e.hasClass('olv-lab-next') && !e.hidden && e.textContent !== '')).toHaveLength(0);
    handle.dispose();
  });
});

describe('the units blocker', () => {
  it('names where to set the coordinate system and that terrain must run again', async () => {
    const { labReadiness } = await import('../src/process/labGuideCopy');
    const units = labReadiness('terrain-access', true, false).find((i) => i.label === 'Units known')!;
    expect(units.note).toBe('Missing: grades and distances need known units. Set the coordinate system in the Inspector, then run terrain again.');
  });
});

describe('step track, profile fact line and screening notice', () => {
  const trackStates = (root: FakeEl): string[] =>
    byClass(root, 'olv-lt-stages').findAll((e) => e.hasClass('olv-lt-step')).map((e) => e.dataset.state);

  it('leads with the stage track and moves it with the work', async () => {
    const { handle, root } = mount();
    expect(root.children[0].hasClass('olv-lt-stages')).toBe(true);
    expect(trackStates(root)).toEqual(['done', 'next', 'later', 'later', 'later']);
    await applyProfile(root);
    expect(trackStates(root)).toEqual(['done', 'done', 'next', 'later', 'later']);
    const canvas = byClass(root, 'olv-ta-grid-canvas');
    canvas.fire('keydown', key('Enter'));
    canvas.fire('keydown', key('ArrowRight'));
    canvas.fire('keydown', key('Enter'));
    expect(trackStates(root)).toEqual(['done', 'done', 'done', 'next', 'later']);
    handle.dispose();
  });

  it('starts the track at the ground surface when there is none', () => {
    const handle = lab.mountTerrainAccessInteractive(null);
    expect(trackStates(handle.element as unknown as FakeEl)).toEqual(['next', 'later', 'later', 'later', 'later']);
    handle.dispose();
  });

  it('folds the applied profile to one fact line with the way back beside it', async () => {
    const { handle, root } = mount();
    await applyProfile(root);
    const fold = byClass(root, 'olv-ta-profile');
    const fact = byClass(fold, 'olv-ta-profile-fact');
    expect(fact.hasClass('olv-lt-fact')).toBe(true);
    // The profile's name, then the limits in the run card's own words.
    expect(fact.textContent).toMatch(/^test · grade 30\.0°, cross slope 30\.0°, step 1 m, vehicle width \d+(\.\d+)? m, minimum confidence \d+$/);
    const edit = byClass(fold, 'olv-ta-retry');
    expect(edit.textContent).toBe('Edit the profile');
    expect(edit.hasClass('olv-lt-quiet')).toBe(true);
    // One way back, and it returns to the form.
    expect(root.findAll((e) => e.hasClass('olv-ta-retry'))).toHaveLength(1);
    edit.fire('click');
    expect(root.find((e) => e.hasClass('olv-ta-form-submit'))).toBeDefined();
    expect(root.find((e) => e.hasClass('olv-ta-profile'))).toBeUndefined();
    handle.dispose();
  });

  it('has one go pill, Find route, with the export quiet and the click mode as chips', async () => {
    const { handle, root } = mount();
    // On the form the go pill is Apply profile.
    expect(root.findAll((e) => e.hasClass('olv-lt-go')).map((e) => e.textContent)).toEqual(['Apply profile']);
    await applyProfile(root);
    expect(root.findAll((e) => e.hasClass('olv-lt-go'))).toHaveLength(1);
    const run = byClass(root, 'olv-ta-run');
    expect(run.hasClass('olv-lt-go')).toBe(true);
    expect(run.textContent).toBe('Find route');
    expect(byClass(run, 'olv-lt-go-mark').getAttribute('aria-hidden')).toBe('true');
    expect(byClass(root, 'olv-ta-export').hasClass('olv-lt-quiet')).toBe(true);
    const modes = byClass(root, 'olv-ta-segmented').children;
    expect(modes.map((m) => m.textContent)).toEqual(['Set start', 'Set goal', 'Inspect a cell']);
    expect(modes.every((m) => m.hasClass('olv-lt-chip'))).toBe(true);
    handle.dispose();
  });

  it('keeps the screening caveat in view under the actions, word for word', async () => {
    const { handle, root } = mount();
    await applyProfile(root);
    const note = byClass(root, 'olv-ta-screening');
    expect(note.textContent).toBe(lab.TERRAIN_ACCESS_SCREENING);
    expect(note.hasClass('olv-lt-note')).toBe(true);
    expect(note.closest('.olv-lab-details')).toBeNull();
    expect(byClass(note.parent!, 'olv-lt-dot').hasClass('is-note')).toBe(true);
    const body = byClass(root, 'olv-ta-body').children;
    expect(body.indexOf(note.parent!)).toBe(body.findIndex((c) => c.hasClass('olv-lab-actions')) + 1);
    handle.dispose();
  });
});
