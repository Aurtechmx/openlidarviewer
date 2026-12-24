/**
 * terrainInspectionPanel.ts: the side panel of a terrain inspection. It shows
 * the cell counts, a map of the levels, the groups of flagged cells, the
 * selected group or height step, and the notes saved from an inspection.
 *
 * The panel holds no terrain logic: `terrainInspectionWiring.ts` hands it
 * finished values and answers its buttons. It is not a dialog, so the scan
 * stays usable; at phone width it covers the screen and Show scene folds it.
 */
import { el } from './dom';
import type { AttentionScale } from '../terrain/export/attentionInputs';
import { filterGroups, groupAt } from '../terrain/inspection/attentionGroups';
import { FINDING_REASON } from '../terrain/inspection/findingRecord';
import type { Inspection } from '../terrain/inspection/inspectTerrain';
import { cellAtMap, levelMap, mapLegend, MISSING, type LevelMap, type MapBand } from '../terrain/inspection/levelMap';
import { groupTitle, isolatedText, isolatedTitle, reasonLabel, residualText, stepText, stepTitle } from '../terrain/inspection/saveFinding';
import type { Section } from '../terrain/inspection/section';
import { stepThresholdProblem, type StepPreview, type StepThresholds } from '../terrain/inspection/stepPreview';

/** A row of the panel: a group, a height step or a single cell, by its place in its list. */
export interface InspectionItem {
  readonly kind: 'group' | 'step' | 'cell';
  readonly at: number;
}

export interface ShownInspection {
  readonly inspection: Inspection;
  readonly scale: AttentionScale;
}

export interface SelectedDetail {
  readonly item: InspectionItem;
  readonly title: string;
  readonly text: string;
  readonly section: Section;
  /** What the Note box holds: text typed for these cells before, or its first text. */
  readonly note: string;
  /** Says what is kept with the note beside the text typed in it. */
  readonly noteHint: string;
}

/** A note saved from an inspection. `blocked` says why its cells cannot be shown, or is null when they can. */
export interface SavedFindingRow {
  readonly id: string;
  readonly title: string;
  /** The figures of its cells. */
  readonly text: string;
  readonly blocked: string | null;
}

export interface TerrainInspectionPanelDeps {
  readonly scanName: string;
  /** What the terrain was made from, one line each. */
  readonly basis: readonly string[];
  readonly select: (item: InspectionItem) => void;
  readonly setShown: (visible: boolean) => void;
  readonly focus: () => void;
  /** Draws the profile and returns the line that says what it holds. */
  readonly drawProfile: (section: Section) => string;
  /** The text in the Note box changed. */
  readonly noteTyped: (text: string) => void;
  /** Saves the selection as a note and returns the line that says so, or why not. */
  readonly save: (note: string) => { readonly saved: boolean; readonly text: string };
  readonly showSaved: (id: string) => void;
  readonly runSensitivity: () => void;
  readonly searchSteps: (thresholds: StepThresholds) => void;
  /** Why the step search cannot run on this terrain, or null. */
  readonly stepRefusal: string | null;
  readonly inspectAgain: () => void;
  /** Open the clip box, which limits what a terrain run reads. */
  readonly smallerArea: () => void;
  readonly cancel: () => void;
  readonly onClose: () => void;
}

export interface TerrainInspectionPanel {
  readonly element: HTMLElement;
  /** Say what runs, with Cancel; null when nothing does. */
  setBusy(text: string | null): void;
  /** Say how a run ended, with the next steps that apply. */
  setNotice(text: string, offer?: { readonly again?: boolean; readonly area?: boolean }): void;
  /** Null clears the counts, the map, both lists and the selection. Otherwise `detail` is the selection that stays open. */
  setInspection(shown: ShownInspection | null, detail?: SelectedDetail | null, visible?: boolean): void;
  setSteps(preview: StepPreview): void;
  setDetail(detail: SelectedDetail | null, shown: boolean): void;
  /** The scene overlay was switched elsewhere. */
  setShown(visible: boolean): void;
  setSaved(rows: readonly SavedFindingRow[]): void;
  /** Whether the note saved last from this selection is still among the notes. */
  setNoteKept(kept: boolean): void;
  /** Text typed for cells that are gone, for copying; empty hides it. */
  setTypedText(text: string): void;
  /** Fold the panel at phone width so the scene shows. */
  showScene(): void;
  /** Leave only the bar on a phone, for another panel; the focus is not moved. */
  fold(): void;
  /** Unfold the panel and go to its title. */
  focus(): void;
}

const PAGE = 20;
const MAP_SIDE = 512;
const n = (v: number): string => v.toLocaleString('en-US');
const cells = (v: number): string => (v === 1 ? '1 cell' : `${n(v)} cells`);

function button(text: string, title: string, onClick: () => void, className = 'olv-modal-btn olv-modal-cancel olv-modal-btn-small'): HTMLButtonElement {
  const b = el('button', { className, text, title });
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function section(title: string, ...kids: HTMLElement[]): HTMLElement {
  return el('section', { className: 'olv-review-section' }, [el('h3', { text: title }), ...kids]);
}

const line = (text: string, className = 'olv-review-basis'): HTMLElement => el('p', { className, text });

function status(): HTMLElement {
  const s = el('p', { className: 'olv-review-status' });
  s.setAttribute('role', 'status');
  return s;
}

function choice(label: string, options: ReadonlyArray<readonly [string, string]>, onChange: () => void): { row: HTMLElement; select: HTMLSelectElement } {
  const select = el('select', {}, options.map(([value, text]) => { const o = el('option', { text }); o.value = value; return o; }));
  select.value = options[0]![0];
  select.addEventListener('change', onChange);
  return { row: el('label', { className: 'olv-inspection-field' }, [el('span', { text: label }), select]), select };
}

function numberField(label: string, onInput: () => void): { row: HTMLElement; input: HTMLInputElement } {
  const input = el('input', { type: 'number' });
  input.inputMode = 'decimal';
  input.step = 'any';
  input.addEventListener('input', onInput);
  return { row: el('label', { className: 'olv-inspection-field' }, [el('span', { text: label }), input]), input };
}

const rgb = (c: readonly number[]): string => `rgb(${c.join(' ')})`;
const valueOf = (input: HTMLInputElement): number => (input.value.trim() === '' ? NaN : Number(input.value));

/** A change of the panel, then the controls that can take the focus if it removes the one in use. */
type KeepFocus = (change: () => void, ...next: ReadonlyArray<HTMLElement | null | undefined>) => void;

/** A list shown one page at a time. */
function pagedList(label: string, onSelect: (at: number) => void, keepFocus: KeepFocus) {
  const list = el('ul', { className: 'olv-inspection-list', ariaLabel: label });
  const where = el('span', { className: 'olv-review-basis' });
  where.setAttribute('role', 'status');
  let rows: readonly number[] = [];
  let row: (at: number) => readonly [string, string] = () => ['', ''];
  let page = 0;
  let selected: number | null = null;
  const draw = (): void => {
    const first = page * PAGE;
    const shown = rows.slice(first, first + PAGE);
    list.replaceChildren(...shown.map((at) => {
      const [title, text] = row(at);
      const b = el('button', { className: 'olv-inspection-row', title: 'Show these cells in the scene and below' }, [el('strong', { text: title }), el('span', { text })]);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(at === selected));
      b.addEventListener('click', () => onSelect(at));
      return el('li', {}, [b]);
    }));
    where.textContent = rows.length === 0 ? 'None listed.' : `${n(first + 1)} to ${n(first + shown.length)} of ${n(rows.length)}`;
    previous.disabled = page === 0;
    next.disabled = first + PAGE >= rows.length;
  };
  const turn = (by: number): void => keepFocus(() => { page += by; draw(); }, by > 0 ? previous : next);
  const previous = button('Previous', `Previous ${PAGE} of ${label.toLowerCase()}`, () => turn(-1));
  const next = button('Next', `Next ${PAGE} of ${label.toLowerCase()}`, () => turn(1));
  return {
    nodes: [list, el('div', { className: 'olv-review-actions' }, [previous, next, where])],
    set(places: readonly number[], text: typeof row): void { rows = places; row = text; page = 0; draw(); },
    /** Mark a row, and turn to its page when the list holds it. */
    mark(at: number | null): void {
      selected = at;
      const k = at === null ? -1 : rows.indexOf(at);
      if (k >= 0) page = Math.floor(k / PAGE);
      draw();
    },
  };
}

/** What the map says of one cell. */
function cellText(i: Inspection, cell: number): string {
  if (i.mask[cell] === 0) return 'no height, or outside the analysis area.';
  const level = i.level[cell]!;
  if (level > 3) return 'level not known. Its residual was not sampled, and nothing else flags it.';
  return level === 0 ? 'level 0, no reason found.' : `level ${level}, ${FINDING_REASON[i.reason[cell]!] ?? 'reason not named'}.`;
}

export function createTerrainInspectionPanel(d: TerrainInspectionPanelDeps): TerrainInspectionPanel {
  let shown: ShownInspection | null = null;
  let steps: StepPreview | null = null;
  let detail: SelectedDetail | null = null;
  let map: LevelMap | null = null;
  let busy = false;
  /** The control that started the run, when the run took the focus from it. */
  let startedFrom: HTMLElement | null = null;

  const canHold = (e: HTMLElement): boolean => element.contains(e) && !(e as HTMLButtonElement).disabled && e.getClientRects().length > 0;
  // A control that is disabled, hidden or removed drops the focus to the page.
  const keepFocus: KeepFocus = (change, ...next) => {
    const used = document.activeElement as HTMLElement | null;
    const inside = used !== null && element.contains(used);
    change();
    if (inside && !canHold(used)) (next.find((e) => e && canHold(e)) ?? title).focus();
  };

  // Run state.
  const runStatus = status();
  const cancel = button('Cancel', 'Stop this run', () => d.cancel());
  const again = button('Inspect again', 'Inspect the terrain result on screen', () => d.inspectAgain());
  const area = button('Open the clip box', 'Keep a smaller part of the scan, then run terrain analysis on it', () => d.smallerArea());
  const actions = el('div', { className: 'olv-review-actions' }, [cancel, again, area]);

  // Counts.
  const counts = el('dl', { className: 'olv-inspection-counts' });
  const sensitivity = line('');
  sensitivity.tabIndex = -1;
  const runSensitivity = button('Include sensitivity', 'Runs the terrain model three more times, then inspects again', () => d.runSensitivity());
  const countsSection = section(
    'Cells', counts,
    line('A residual is the difference between a measured height and the height its measured neighbours predict. It tells how predictable the surface is there. It is not survey accuracy.'),
    sensitivity, el('div', { className: 'olv-review-actions' }, [runSensitivity]),
  );

  // Map.
  const canvas = el('canvas', { className: 'olv-inspection-map' });
  canvas.setAttribute('role', 'img');
  const readout = line('Select a place on the map to read its cell.');
  readout.setAttribute('role', 'status');
  const legend = el('ul', { className: 'olv-review-legend' });
  const band = choice('Map shows', [['level', 'Level'], ['reason', 'Main reason']], () => drawMap());
  const mapSection = section('Map', band.row, canvas, readout, legend);

  function drawMap(): void {
    if (!shown) return;
    const which = band.select.value as MapBand;
    map = levelMap(shown.inspection, which, MAP_SIDE);
    canvas.width = map.width;
    canvas.height = map.height;
    const reduced = map.block > 1 ? ` One pixel is ${map.block} by ${map.block} cells and shows the highest level among them.` : '';
    canvas.setAttribute('aria-label', `Terrain cells by ${which === 'level' ? 'level' : 'main reason'}, north up. The group list holds the same cells.${reduced}`);
    canvas.getContext('2d')?.putImageData(new ImageData(map.rgba, map.width, map.height), 0, 0);
    legend.replaceChildren(...mapLegend(which).map((r) => {
      const swatch = el('span', { className: 'olv-review-swatch' });
      const [a, b] = MISSING.map(rgb);
      swatch.style.background = r.color ? rgb(r.color) : `repeating-linear-gradient(45deg, ${a} 0 3px, ${b} 3px 6px)`;
      return el('li', {}, [swatch, r.label]);
    }));
  }

  canvas.addEventListener('click', (ev) => {
    if (!shown || !map) return;
    const box = canvas.getBoundingClientRect();
    const i = shown.inspection;
    const cell = cellAtMap(map, i, (ev.clientX - box.left) / box.width, (ev.clientY - box.top) / box.height);
    const col = cell % i.cols;
    const place = `Column ${col}, row ${(cell - col) / i.cols} from the south`;
    readout.textContent = `${place}: ${cellText(i, cell)}`;
    const label = i.labels[cell]!;
    if (label > 0 && !busy) d.select({ kind: 'group', at: label - 1 });
  });

  // Groups.
  const groups = pagedList('Groups of cells', (at) => d.select({ kind: 'group', at }), keepFocus);
  const level = choice('Highest level', [['1', '1 or more'], ['2', '2 or more'], ['3', '3']], () => listGroups());
  const reason = choice('Main reason', [['', 'Every reason'], ...Object.keys(FINDING_REASON).map((code) => [code, reasonLabel(Number(code))] as const)], () => listGroups());
  const groupsSection = section('Groups that need a check', el('div', { className: 'olv-inspection-fields' }, [level.row, reason.row]), ...groups.nodes);

  function listGroups(): void {
    if (!shown) return;
    const { inspection, scale } = shown;
    const places = filterGroups(inspection.table, { minPeak: Number(level.select.value) as 1 | 2 | 3, reason: reason.select.value === '' ? null : Number(reason.select.value) });
    groups.set(places, (at) => {
      const g = groupAt(inspection.table, at);
      return [groupTitle(g), `Highest level ${g.peak}. ${residualText(g, scale)}`];
    });
    groups.mark(detail?.item.kind === 'group' ? detail.item.at : null);
  }

  // Selection.
  const detailTitle = el('h3');
  detailTitle.tabIndex = -1;
  const detailText = line('', 'olv-review-note');
  const showBox = el('input', { type: 'checkbox' });
  showBox.addEventListener('change', () => d.setShown(showBox.checked));
  const profileStatus = status();
  const ends = [numberField('From column', checkEnds), numberField('From row', checkEnds), numberField('To column', checkEnds), numberField('To row', checkEnds)];
  const readSection = (): Section => ({ from: [valueOf(ends[0]!.input), valueOf(ends[1]!.input)], to: [valueOf(ends[2]!.input), valueOf(ends[3]!.input)] });
  const draw = button('Draw profile', 'Adds a profile measurement between these two cells', () => { profileStatus.textContent = d.drawProfile(readSection()); });
  const profile = el('fieldset', { className: 'olv-inspection-set' }, [
    el('legend', { text: 'Profile' }),
    line('Proposed line, in grid columns and rows from the south-west corner. Change either end before drawing.'),
    el('div', { className: 'olv-inspection-fields' }, ends.map((e) => e.row)),
    el('div', { className: 'olv-review-actions' }, [draw]),
    profileStatus,
  ]);
  const note = el('textarea', { ariaLabel: 'Note' });
  note.rows = 5;
  const noteHint = line('');
  const saveStatus = status();
  // A second press would add the same note again. Editing or removing the note allows another.
  let savedAs: string | null = null;
  let kept = false;
  const setSavedAs = (text: string | null): void => {
    savedAs = text;
    kept = text !== null;
    if (kept) save.setAttribute('aria-disabled', 'true');
    else save.removeAttribute('aria-disabled');
    saveStatus.textContent = text ?? '';
  };
  const save = button('Save as finding', 'Adds a note at the selected cell, with this view and these figures', () => {
    if (kept) return;
    const r = d.save(note.value);
    setSavedAs(r.saved ? r.text : null);
    saveStatus.textContent = r.text;
  });
  note.addEventListener('input', () => { setSavedAs(null); d.noteTyped(note.value); });
  const detailSection = el('section', { className: 'olv-review-section' }, [
    detailTitle, detailText,
    el('label', { className: 'olv-review-dialog-check' }, [showBox, 'Show in the scene']),
    el('div', { className: 'olv-review-actions' }, [button('Focus', 'Move the view to these cells', () => d.focus())]),
    profile,
    el('label', { className: 'olv-inspection-field' }, [el('span', { text: 'Note' }), note]),
    noteHint,
    el('div', { className: 'olv-review-actions' }, [save]),
    saveStatus,
  ]);

  function checkEnds(): void {
    profileStatus.textContent = '';
  }

  // Typed text whose cells are gone.
  const typed = el('textarea', { ariaLabel: 'Typed text that is not saved' });
  typed.rows = 4;
  typed.readOnly = true;
  const typedSection = section('Typed text that is not saved', line('The cells it was typed for were taken out of the scene. Copy it to use it in a new note.'), el('div', { className: 'olv-inspection-field' }, [typed]));

  // Saved notes.
  let showButtons: ReadonlyArray<{ readonly id: string; readonly button: HTMLButtonElement; readonly row: HTMLElement }> = [];
  const savedList = el('ul', { className: 'olv-inspection-list' });
  const savedSection = section('Saved from an inspection', savedList);

  // Height steps.
  const stepList = pagedList('Height steps', (at) => d.select({ kind: 'step', at }), keepFocus);
  const cellList = pagedList('Single cells', (at) => d.select({ kind: 'cell', at }), keepFocus);
  const floor = numberField('Height floor (m)', checkSteps);
  const ratio = numberField('Ratio to the change beside it', checkSteps);
  const stepsStatus = status();
  const search = button('Search', 'Search measured cells with these two values', () => d.searchSteps({ floorM: valueOf(floor.input), ratio: valueOf(ratio.input) }));
  const stepsFound = el('div', {}, [el('h4', { text: 'Height steps' }), ...stepList.nodes, el('h4', { text: 'Single high or low cells' }), ...cellList.nodes]);
  const stepsSection = el('details', { className: 'olv-inspection-steps' }, [
    el('summary', { text: 'Height steps (preview)' }),
    line('Lists sudden height changes between measured cells, and single cells far above or below their eight neighbours. A terrace, a wall or a kerb gives the same result as an error in the data. It has not been checked on survey data, and it changes no height.'),
    el('div', { className: 'olv-inspection-fields' }, [floor.row, ratio.row]),
    el('div', { className: 'olv-review-actions' }, [search]),
    stepsStatus, stepsFound,
  ]);

  function checkSteps(): void {
    const problem = d.stepRefusal ?? stepThresholdProblem({ floorM: valueOf(floor.input), ratio: valueOf(ratio.input) });
    search.disabled = busy || problem !== null;
    stepsStatus.textContent = problem ?? (steps ? stepsLine(steps) : '');
  }
  const stepsLine = (p: StepPreview): string =>
    `With a floor of ${p.thresholds.floorM} m and a ratio of ${p.thresholds.ratio}: ${n(p.edges)} cell ${p.edges === 1 ? 'edge' : 'edges'} in ${n(p.runs.length)} ${p.runs.length === 1 ? 'step' : 'steps'}, and ${cells(p.cells.length)} standing alone.`;

  // Frame of the panel.
  const fold = button('Show scene', 'Fold the panel to see the scene', () => setFolded(!element.classList.contains('is-folded')), 'olv-modal-btn olv-modal-cancel olv-modal-btn-small olv-inspection-fold');
  function setFolded(folded: boolean): void {
    element.classList.toggle('is-folded', folded);
    fold.textContent = folded ? 'Show panel' : 'Show scene';
    fold.setAttribute('aria-expanded', String(!folded));
  }
  const title = el('h2', { text: 'Inspect terrain' });
  title.tabIndex = -1;
  const results = el('div', { className: 'olv-inspection-results' }, [groupsSection, detailSection, mapSection, countsSection, stepsSection]);
  const element = el('aside', { className: 'olv-review-panel olv-inspection-panel', ariaLabel: 'Inspect terrain' }, [
    el('div', { className: 'olv-inspection-head' }, [title, fold, button('Close', 'Close the inspection', () => d.onClose())]),
    el('div', { className: 'olv-review-body' }, [
      el('div', { className: 'olv-review-head' }, [
        el('div', { className: 'olv-review-meta' }, [el('strong', { text: d.scanName })]),
        ...d.basis.map((text) => el('div', { className: 'olv-review-meta', text })),
        el('div', { className: 'olv-review-meta', text: 'Levels say where the surface most needs a check. Level 0 means no reason was found, not that the surface is verified.' }),
      ]),
      runStatus, actions, typedSection, results, savedSection,
    ]),
  ]);
  element.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape') return;
    ev.stopPropagation();
    d.onClose();
  });
  setFolded(false);

  const setActions = (o: { cancel?: boolean; again?: boolean; area?: boolean }): void => {
    cancel.hidden = !o.cancel;
    again.hidden = !o.again;
    area.hidden = !o.area;
    actions.hidden = !o.cancel && !o.again && !o.area;
  };

  function showDetail(next: SelectedDetail | null, visible: boolean): void {
    detail = next;
    detailSection.hidden = next === null;
    groups.mark(next?.item.kind === 'group' ? next.item.at : null);
    stepList.mark(next?.item.kind === 'step' ? next.item.at : null);
    cellList.mark(next?.item.kind === 'cell' ? next.item.at : null);
    if (!next) return;
    detailTitle.textContent = next.title;
    detailText.textContent = next.text;
    showBox.checked = visible;
    // Setting the same text would move the caret of someone typing.
    if (note.value !== next.note) note.value = next.note;
    noteHint.textContent = next.noteHint;
    [...next.section.from, ...next.section.to].forEach((v, k) => { ends[k]!.input.value = String(v); });
    profileStatus.textContent = '';
    setSavedAs(null);
  }

  const view: TerrainInspectionPanel = {
    element,
    setBusy(text) {
      const used = document.activeElement as HTMLElement | null;
      if (!busy) startedFrom = null;
      busy = text !== null;
      runStatus.textContent = text ?? '';
      keepFocus(() => {
        setActions({ cancel: busy });
        runSensitivity.disabled = busy;
        checkSteps();
      }, cancel);
      if (used !== document.activeElement) startedFrom ??= used;
    },
    setNotice(text, offer = {}) {
      busy = false;
      runStatus.textContent = text;
      keepFocus(() => {
        setActions(offer);
        runSensitivity.disabled = false;
        checkSteps();
      }, startedFrom, again);
      startedFrom = null;
    },
    setInspection(next, open = null, visible = false) {
      shown = next;
      if (!next) steps = null;
      keepFocus(() => {
        results.hidden = next === null;
        stepsFound.hidden = steps === null;
        showDetail(open, visible);
        runSensitivity.hidden = next?.inspection.sensitivityIncluded ?? false;
      }, sensitivity);
      if (!next) return;
      const c = next.inspection.counts;
      const rows: ReadonlyArray<readonly [string, string]> = [
        ['Measured', cells(c.measured)],
        ['Interpolated', cells(c.interpolated)],
        ['No height', cells(c.missing)],
        ['Residual sampled', c.stride > 1 ? `${cells(c.sampled)}, one measured cell in ${n(c.stride)}` : cells(c.sampled)],
        ['Residual found', cells(c.reconstructed)],
        ['Not sampled', cells(c.unsampled)],
        ['Level 0', cells(c.levels[0])],
        ['Level 1', cells(c.levels[1])],
        ['Level 2', cells(c.levels[2])],
        ['Level 3', cells(c.levels[3])],
        ['Level not known', cells(c.unresolved)],
      ];
      counts.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', { text: k }), el('dd', { text: v })]));
      const has = next.inspection.sensitivityIncluded;
      sensitivity.textContent = has ? 'Sensitivity is included: how far the height moves across the recorded terrain settings.' : 'Sensitivity is not included, so no cell is flagged for it.';
      drawMap();
      listGroups();
      checkSteps();
    },
    setSteps(preview) {
      steps = preview;
      const all = (list: readonly unknown[]): number[] => list.map((_, k) => k);
      keepFocus(() => {
        stepsFound.hidden = false;
        stepList.set(all(preview.runs), (at) => [stepTitle(preview.runs[at]!), stepText(preview.runs[at]!)]);
        cellList.set(all(preview.cells), (at) => [isolatedTitle(preview.cells[at]!), isolatedText(preview.cells[at]!, shown?.inspection.cols ?? 1)]);
        checkSteps();
      }, search);
    },
    setDetail(next, visible) {
      keepFocus(() => showDetail(next, visible));
      if (next) detailTitle.focus();
    },
    setShown(visible) { showBox.checked = visible; },
    setSaved(rows) {
      const was = showButtons.findIndex((s) => s.button === document.activeElement);
      const id = showButtons[was]?.id;
      const next = rows.map((r) => {
        const show = button('Show cells', `Select the cells of ${r.title}`, () => d.showSaved(r.id));
        show.disabled = r.blocked !== null;
        return { id: r.id, button: show, row: el('li', { className: 'olv-inspection-saved' }, [el('strong', { text: r.title }), line(r.text), ...(r.blocked === null ? [] : [line(r.blocked)]), show]) };
      });
      keepFocus(() => {
        showButtons = next;
        savedSection.hidden = rows.length === 0;
        savedList.replaceChildren(...next.map((s) => s.row));
      }, next.find((s) => s.id === id)?.button, next[Math.min(was, next.length - 1)]?.button);
    },
    setNoteKept(is) {
      if (savedAs === null || is === kept) return;
      const text = savedAs;
      setSavedAs(is ? text : null);
      if (is) return;
      savedAs = text;
      saveStatus.textContent = 'That note was removed. Save as finding adds it again.';
    },
    setTypedText(text) {
      typedSection.hidden = text === '';
      typed.value = text;
    },
    showScene() { keepFocus(() => setFolded(true), fold); },
    fold: () => setFolded(true),
    focus() { setFolded(false); title.focus(); },
  };
  view.setInspection(null);
  view.setSaved([]);
  view.setTypedText('');
  setActions({});
  return view;
}
