/**
 * repeatAnalysisDialog.ts: choose a recipe, an area receipt and, when the
 * recipe compares checkpoints, their file; see what a run reads and checks; run
 * it; then decide whether its terrain goes on the Analyse panel.
 *
 * The dialog holds no result. Every file and every setting it shows comes back
 * from its caller, so a value on screen is the value a run uses.
 */
import { el, focusIfLost, politeStatus } from './dom';
import { openModal, type ModalHandle } from './Modal';
import { checkpointColumns, checkpointReadingSelects, columnNotes, field, type CheckpointColumns } from './checkpointDialog';
import type { RunStepState } from '../process/analysisRunRecord';
import type { RecipeOp } from '../process/analysisRecipe';
import type { CheckpointUsage, ReferenceUncertaintyMeaning } from '../validation/checkpointAccuracy';
import type { CheckpointMapping, CheckpointTable } from '../validation/checkpointCsv';

export type RepeatFile = 'recipe' | 'receipt' | 'checkpoints';

/** How the checkpoint file is read, as the dialog's controls state it. */
export interface RepeatSettings {
  readonly mapping: CheckpointMapping;
  readonly defaultUsage: CheckpointUsage | null;
  readonly uncertaintyMeaning: ReferenceUncertaintyMeaning;
}

/** What the chosen files come to. */
export interface RepeatPlanView {
  readonly facts: ReadonlyArray<readonly [label: string, value: string]>;
  readonly steps: ReadonlyArray<{ readonly op: RecipeOp; readonly text: string }>;
  /** Why the run cannot start, or null. */
  readonly refusal: string | null;
}

/** How a run ended. */
export interface RepeatRunView {
  readonly message: string;
  readonly finished: boolean;
  readonly steps: ReadonlyArray<{ readonly op: RecipeOp; readonly state: RunStepState }>;
  readonly checks: ReadonlyArray<{ readonly name: string; readonly stated: string; readonly repeated: string; readonly same: boolean }>;
  /** What the checks of the scan's identity cover. */
  readonly scope: string;
  readonly comparison: { readonly heading: string; readonly lines: readonly string[] } | null;
  readonly notes: readonly string[];
}

export interface RepeatDialogDeps {
  readonly scanLabel: string;
  readonly saveExample: () => void;
  /**
   * Take a chosen file and drop any held run. Resolves null when it is used, why
   * it is not, or undefined when a later choice replaced it.
   */
  readonly choose: (kind: RepeatFile, file: File) => Promise<string | null | undefined>;
  /** The checkpoint file as read, or null when none is loaded. */
  readonly checkpointTable: () => CheckpointTable | null;
  readonly plan: (settings: RepeatSettings) => RepeatPlanView;
  readonly run: (settings: RepeatSettings, on: { readonly line: (text: string) => void; readonly step: (op: RecipeOp, state: RunStepState) => void }) => Promise<RepeatRunView>;
  readonly cancel: () => void;
  /** Drop the held run and its terrain. */
  readonly drop: () => void;
  /** Put the repeated terrain on the Analyse panel. */
  readonly accept: () => Promise<{ readonly done: boolean; readonly message: string }>;
  readonly saveRecord: () => void;
  /** Open the review package choices. */
  readonly review: () => void;
  /** Call back once the scan the dialog was opened for is closed or replaced, or its coordinate system changes. Returns how to stop. */
  readonly onScanChange: (changed: () => void) => () => void;
}

const FILES: ReadonlyArray<{ readonly kind: RepeatFile; readonly label: string; readonly pick: string; readonly accept: string }> = [
  { kind: 'recipe', label: 'Recipe (.olvrecipe.json)', pick: 'Choose a recipe', accept: '.json,application/json' },
  { kind: 'receipt', label: 'Area receipt (.json)', pick: 'Choose an area receipt', accept: '.json,application/json' },
  { kind: 'checkpoints', label: 'Checkpoint file (CSV)', pick: 'Choose a checkpoint file', accept: '.csv,.txt,.tsv,text/csv,text/plain' },
];

const STEP_STATE: Record<RunStepState, string> = {
  done: 'Done', waiting: 'Waiting for you', refused: 'Refused', failed: 'Failed', cancelled: 'Cancelled', stale: 'Dropped', 'not-run': 'Not run',
};
const REOPEN = 'Close this dialog and open it again on the open scan.';
const RUN_FIRST = 'Run the repeat first.';
const PICK = 'Choose a file from this device';
const RUN = 'Read the points of the receipt again, build its terrain and compare both with the receipt';
const CANCEL = 'Stop. The terrain on the Analyse panel stays as it is.';
const USE = 'Put the repeated terrain on the Analyse panel in place of the result there';
const REVIEW = 'Close this dialog and choose what a review package includes. Nothing is saved until you press Download in its preview.';
const SAVE = 'Save the inputs, checks and outcome of this run as JSON. It holds the map position of the grid, and no file name, outline or checkpoint.';

function cells(tag: 'th' | 'td', scope: 'col' | 'row' | null, texts: readonly string[]): HTMLElement[] {
  return texts.map((text) => {
    const c = el(tag, { text });
    if (scope) c.setAttribute('scope', scope);
    return c;
  });
}

/** The table of checks, those that differ first. */
function checksTable(checks: RepeatRunView['checks']): HTMLElement {
  const differ = checks.filter((c) => !c.same);
  const rows = [...differ, ...checks.filter((c) => c.same)];
  return el('div', { className: 'olv-repeat-scroll' }, [
    el('table', { className: 'olv-repeat-checks' }, [
      el('caption', { text: `Receipt against repeat: ${checks.length - differ.length} of ${checks.length} checks are the same` }),
      el('thead', {}, [el('tr', {}, cells('th', 'col', ['Check', 'Receipt', 'Repeat', 'Result']))]),
      el('tbody', {}, rows.map((c) => el('tr', { className: c.same ? '' : 'olv-repeat-differs' }, [
        ...cells('th', 'row', [c.name]), ...cells('td', null, [c.stated, c.repeated, c.same ? 'Same' : 'Differs']),
      ]))),
    ]),
  ]);
}

export function openRepeatAnalysisDialog(d: RepeatDialogDeps): ModalHandle {
  const status = politeStatus(el('p', { className: 'olv-boundary-status', ariaLabel: 'Repeat status', text: 'Choose a recipe and an area receipt.' }));
  const factsBox = el('dl', { className: 'olv-boundary-facts olv-repeat-facts' });
  const stepsBox = el('ol', { className: 'olv-repeat-steps', ariaLabel: 'Steps' });
  const columnBox = el('fieldset', { className: 'olv-repeat-columns' });
  const columnNote = el('div', { className: 'olv-review-dialog-note', ariaLabel: 'Column check' });
  const resultBox = el('section', { className: 'olv-boundary-summary', ariaLabel: 'Result' });
  const button = (text: string, title: string, main = false): HTMLButtonElement => el('button', { className: `olv-modal-btn ${main ? 'olv-modal-cta' : 'olv-modal-cancel'}`, text, title });
  const example = button('Save an example recipe', 'Save a recipe with every step, to edit as text');
  const run = button('Run repeat', RUN, true);
  const cancel = button('Cancel run', CANCEL);
  const close = button('Close', 'Close this dialog. A run in progress is cancelled and a repeat that was not used is dropped.');
  const use = button('Use this terrain', USE, true);
  const review = button('Preview a review package', REVIEW);
  const save = button('Save the run record', SAVE);
  const { usageDefault, meaning } = checkpointReadingSelects();

  let columns: CheckpointColumns | null = null;
  let running = false;
  let accepting = false;
  let accepted = false;
  let ended: RepeatRunView | null = null;
  let gone = false;
  let closed = false;
  let states = new Map<RecipeOp, RunStepState>();
  /** Raised when what a run would use changes; a run's answer whose number is not current is dropped. */
  let generation = 0;

  const settings = (): RepeatSettings => ({
    mapping: columns?.mapping() ?? {},
    defaultUsage: usageDefault.value === '' ? null : (usageDefault.value as CheckpointUsage),
    uncertaintyMeaning: meaning.value as ReferenceUncertaintyMeaning,
  });
  const set = (b: HTMLButtonElement, why: string | null, title: string): void => {
    b.disabled = why !== null;
    b.title = why ?? title;
  };

  const pickers = FILES.map(({ kind, label, pick, accept }) => {
    const input = el('input', { type: 'file', ariaLabel: label });
    input.accept = accept;
    input.hidden = true;
    const choose = button(pick, PICK);
    const name = el('span', { className: 'olv-boundary-file-name' });
    choose.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const f = input.files?.[0];
      // Emptied at once: choosing the same file again, edited or not, raises no event while it is still held.
      input.value = '';
      if (!f || running || accepting || gone) return;
      dropRun();
      name.textContent = f.name;
      status.textContent = 'Reading the file.';
      if (kind === 'checkpoints') showColumns(null);
      void d.choose(kind, f).then((problem) => {
        if (closed || gone || problem === undefined) return;
        if (problem !== null) name.textContent = '';
        if (kind === 'checkpoints') showColumns(d.checkpointTable());
        paint();
        const { refusal } = d.plan(settings());
        status.textContent = problem !== null ? `${f.name} was not used. ${problem}`
          : refusal ?? 'Ready to run. Nothing has been read from the scan yet.';
      });
    });
    return { kind, pick: choose, row: el('div', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), el('div', { className: 'olv-boundary-file' }, [input, choose, name])]) };
  });

  /** State what the chosen columns make of the lines of the checkpoint file. */
  const noteColumns = (): void => {
    const table = columns && d.checkpointTable();
    columnNote.textContent = table ? columnNotes(table, columns!.mapping()) : '';
  };
  /** Lay out the column choices of the loaded checkpoint file. */
  const showColumns = (table: CheckpointTable | null): void => {
    columns = table && checkpointColumns(table.header, changed);
    columnBox.hidden = columns === null;
    columnBox.replaceChildren(...(columns
      ? [el('legend', { text: 'How the checkpoint file is read' }), ...columns.fields, columnNote, field('Usage when the file has none', usageDefault), field('Reference uncertainty states', meaning)]
      : []));
    noteColumns();
  };

  /** Forget a finished run: its inputs are not the ones on screen. */
  const dropRun = (): void => {
    generation++;
    d.drop();
    ended = null;
    accepted = false;
    states = new Map();
    resultBox.replaceChildren();
  };
  function changed(): void {
    dropRun();
    noteColumns();
    paint();
    status.textContent = d.plan(settings()).refusal ?? 'Ready to run. Nothing has been read from the scan yet.';
  }
  usageDefault.addEventListener('change', changed);
  meaning.addEventListener('change', changed);

  const paintSteps = (view: RepeatPlanView): void => {
    stepsBox.replaceChildren(...view.steps.map(({ op, text }) => {
      const state = states.get(op);
      return el('li', {}, [el('span', { text }), ...(state ? [el('span', { className: `olv-repeat-state olv-repeat-${state}`, text: STEP_STATE[state] })] : [])]);
    }));
    stepsBox.hidden = view.steps.length === 0;
  };
  const paint = (): void => {
    const m = settings().mapping;
    const view = d.plan(settings());
    const accept = accepting ? 'The terrain is being put on the Analyse panel.' : null;
    const busy = running ? 'The repeat is running.' : accept;
    usageDefault.disabled = busy !== null || m.usage !== undefined;
    meaning.disabled = busy !== null || m.sigma === undefined;
    columnBox.disabled = busy !== null;
    const compares = view.steps.some((s) => s.op === 'compare-checkpoints');
    for (const p of pickers) {
      p.row.hidden = p.kind === 'checkpoints' && !compares;
      set(p.pick, gone ? REOPEN : busy && `${busy} Cancel it to choose another file.`, PICK);
    }
    columnBox.hidden = !compares || columns === null;
    factsBox.replaceChildren(...view.facts.flatMap(([label, value]) => [el('dt', { text: label }), el('dd', { text: value })]));
    factsBox.hidden = view.facts.length === 0;
    paintSteps(view);
    set(run, gone ? REOPEN : busy ?? view.refusal, RUN);
    set(cancel, busy ? null : 'Nothing is running.', CANCEL);
    const reviews = view.steps.some((s) => s.op === 'preview-review');
    review.hidden = !reviews;
    const unfinished = ended?.finished ? null : RUN_FIRST;
    const useWhy = busy ?? (accepted ? 'This terrain is on the Analyse panel.' : unfinished);
    const reviewWhy = busy ?? (accepted ? null : 'Use the terrain first. A review package is made from the result on the Analyse panel.');
    set(use, gone ? REOPEN : useWhy, USE);
    set(review, gone ? REOPEN : reviewWhy, REVIEW);
    set(save, busy ?? (ended ? null : RUN_FIRST), SAVE);
  };

  const showResult = (r: RepeatRunView): void => {
    const list = (texts: readonly string[], className: string): HTMLElement => el('ul', { className }, texts.map((text) => el('li', { text })));
    resultBox.replaceChildren(
      el('h3', { text: r.finished ? 'Repeated' : 'Not repeated' }),
      el('p', { className: 'olv-review-dialog-note', text: r.scope }),
      // Above the table, so the outcome stays in view when the focus moves here.
      el('div', { className: 'olv-repeat-actions' }, r.finished ? [use, review, save] : [save]),
      ...(r.checks.length > 0 ? [checksTable(r.checks)] : []),
      ...(r.comparison ? [el('h3', { text: r.comparison.heading }), list(r.comparison.lines, 'olv-ground-summary')] : []),
      ...(r.notes.length > 0 ? [list(r.notes, 'olv-ground-summary')] : []),
    );
  };

  run.addEventListener('click', () => {
    if (run.disabled) return;
    dropRun();
    const gen = generation;
    running = true;
    status.textContent = 'Starting the repeat.';
    paint();
    cancel.focus();
    void d.run(settings(), {
      line: (text) => { if (gen === generation && running) status.textContent = text; },
      step: (op, state) => {
        if (gen !== generation) return;
        states.set(op, state);
        paintSteps(d.plan(settings()));
      },
    }).then((r) => {
      if (gen !== generation) return;
      const hadFocus = document.activeElement === cancel;
      running = false;
      ended = r;
      states = new Map(r.steps.map((s) => [s.op, s.state]));
      showResult(r);
      paint();
      status.textContent = r.message;
      const next = r.finished ? use : run;
      if (hadFocus) next.focus(); else focusIfLost(next);
    });
  });
  cancel.addEventListener('click', () => {
    if (cancel.disabled) return;
    status.textContent = 'Cancelling.';
    d.cancel();
  });
  use.addEventListener('click', () => {
    if (use.disabled) return;
    const gen = generation;
    accepting = true;
    status.textContent = 'Putting the repeated terrain on the Analyse panel.';
    paint();
    cancel.focus();
    void d.accept().then(({ done, message }) => {
      if (gen !== generation) return;
      const hadFocus = document.activeElement === cancel;
      accepting = false;
      accepted = done;
      paint();
      status.textContent = message;
      const afterUse = review.hidden ? save : review;
      const next = done ? afterUse : use;
      if (hadFocus) next.focus(); else focusIfLost(next);
    });
  });
  save.addEventListener('click', () => { if (!save.disabled) d.saveRecord(); });
  example.addEventListener('click', () => d.saveExample());

  const body = el('div', { className: 'olv-review-dialog olv-boundary-dialog olv-repeat-dialog' }, [
    el('p', {
      className: 'olv-review-dialog-note',
      text: `Repeats the terrain of an area receipt on ${d.scanLabel}: the same points, settings and grid, with each check listed. A match shows that this build gives the receipt's result again. It does not show that the terrain is accurate. Nothing on the Analyse panel changes until you use the repeated terrain.`,
    }),
    ...pickers.map((p) => p.row),
    el('div', {}, [example]),
    status,
    resultBox,
    stepsBox,
    columnBox,
    factsBox,
  ]);
  const handle = openModal({
    title: 'Repeat analysis',
    body,
    footer: el('div', { className: 'olv-modal-actions' }, [close, cancel, run]),
    onClose: () => {
      closed = true;
      generation++;
      d.drop();
      unwatch();
    },
  });
  handle.element.classList.add('olv-repeat-modal');
  // The page opens any file dropped on it as a scan, so a drop on this dialog stops here.
  const card = body.closest('.olv-modal') as HTMLElement;
  for (const type of ['dragover', 'drop'] as const) {
    card.addEventListener(type, (e) => {
      e.preventDefault();
      e.stopPropagation();
      document.body.classList.remove('olv-dragging');
      if (type === 'drop') status.textContent = 'Files are chosen with the buttons here, one for each part.';
    });
  }
  const unwatch = d.onScanChange(() => {
    if (gone) return;
    gone = true;
    const lost = [run, cancel, use, review, save, ...pickers.map((p) => p.pick)].includes(document.activeElement as HTMLButtonElement);
    dropRun();
    running = accepting = false;
    paint();
    status.textContent = `The scan was closed or replaced, or its coordinate system changed, so the repeat was dropped. ${REOPEN}`;
    unwatch();
    if (lost) close.focus(); else focusIfLost(close);
  });
  review.addEventListener('click', () => {
    if (review.disabled) return;
    handle.close();
    d.review();
  });
  close.addEventListener('click', () => handle.close());
  showColumns(null);
  paint();
  return handle;
}
