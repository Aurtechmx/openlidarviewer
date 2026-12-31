/**
 * BatchConverter.ts — the splash-screen batch format converter.
 *
 * A self-contained modal overlay: add many files, choose one output format and
 * a CRS action, convert all in one click, then download each result or all of
 * them as a single .zip. No project or 3D view required — it decodes, converts
 * and writes entirely client-side.
 *
 * UX shape (Gestalt: one grouped region per decision, top → bottom):
 *   Files  →  Output format  →  Coordinate system  →  Information loss  →  Convert  →  Results
 * A single primary action ("Convert"); validation gates it with a plain-language
 * reason; each file is isolated so one failure never sinks the batch. The LAS
 * formats can be written as LAZ, compressed in a worker after each file.
 */

import { pickerAccept } from './pickerAccept';
import { announcePolite, el, optIn, optInRow } from './dom';
import { buildTrack, trackDot } from './litTrack';
import { converterSteps, fileStateAfter, FILE_STATE_WORD, type BatchFileState, type ConverterBlock } from './batchTrack';
import { withoutFolders } from './DropZone';
import { keepFocus } from './keepFocus';
import { wireDialogA11y, focusableIn, type DialogA11yHandle } from './Modal';
import { downloadBytes } from '../io/download';
import { formatByteSize as formatBytes } from '../io/formatByteSize';
import { decodeFull } from '../convert/decodeFull';
import { epsgFieldProblem, geocentricReprojectProblem, parseEpsgField, unresolvedReprojectProblem } from '../convert/epsg';
import { SPECTRAL_LOSS_BATCH_HINT, SPECTRAL_LOSS_OPT_IN } from '../convert/spectralLoss';
import { runBatch, summariseBatch, guardedBatchInput, type BatchInput, type BatchItemResult, type BatchLossRun } from '../convert/convertRunner';
import { HEADER_CHECK_BYTES, headerLosses, unreadLosses, type LossList } from '../convert/lossPreflight';
import { isMaterial } from '../convert/lossDetails';
import { lossReportFile, lossReportJson } from '../convert/lossReport';
import { APPROVALS_CLEARED, lossFileList, LossPreflight, LOSS_SECTION_TITLE, type LossFileList } from './lossPreflight';
import { conversionNotes } from './conversionNotes';
import { memoryCeilingBytes } from '../io/loadPlan';
import { createLas14Check, formatAfterLas14Block } from './las14Check';
import { buildZip, assessZipDownload } from '../convert/zipStore';
import { loadLazWriter } from '../lazyChunks';
import {
  CONVERT_FORMATS,
  LEGACY_ACQUISITION_LOSS_HINT,
  LEGACY_ACQUISITION_LOSS_OPT_IN,
  LEGACY_CLASS_REINTERPRETATION_HINT,
  LEGACY_CLASS_REINTERPRETATION_OPT_IN,
  LEGACY_CLASS_WRAP_OPT_IN,
  LEGACY_OVERLAP_DROP_HINT,
  LEGACY_OVERLAP_DROP_OPT_IN,
  LEGACY_RETURN_CLAMP_HINT,
  LEGACY_RETURN_CLAMP_OPT_IN,
  Y_UP_TO_Z_UP_HINT,
  Y_UP_TO_Z_UP_OPT_IN,
  type ConvertFormat,
  type CrsMode,
  type ConvertOptions,
} from '../convert/types';

const ACCEPT = '.las,.laz,.xyz,.asc,.txt,.csv,.xyzi,.xyzrgb,.xyzirgb,.xyzrgbi,.pts,.ptx,.ply,.pcd,.e57';

/** The LAZ opt-in's label and hint (lazWrite.ts). */
export const BATCH_LAZ_OPT_IN = 'Write LAZ (.laz)';
export const BATCH_LAZ_HINT = 'Each LAS output is written as a .laz with LASzip compression: the same point records, header fields and CRS records as the LAS.';

const DROP_TEXT = 'Drop point-cloud files here, or click to choose';
/** Shown in the file field during a run, and announced when a change to the queue is refused. */
export const QUEUE_LOCKED_REASON = 'The file list is locked until the conversion ends or you cancel it.';
/** The points one source file covers in a batch, for the saved loss list. */
const WHOLE_FILE_SCOPE = 'Every point of the source file';
/** Shown in the file field until the next change, and announced, when a drop brings a folder. */
export const FOLDER_REFUSED = 'A folder cannot be added. Add the scan files inside it.';

/**
 * The hard per-file byte ceiling for a batch read. The converter decodes one
 * file at a time, but a single over-ceiling file still crashes the tab the
 * moment `arrayBuffer()` materialises it, so each file is gated by the same
 * device memory ceiling the loader uses. `navigator.deviceMemory` is optional
 * (absent on Safari/Firefox); `memoryCeilingBytes` falls back to its default.
 */
function singleFileCeilingBytes(): number {
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return memoryCeilingBytes(typeof mem === 'number' && mem > 0 ? mem : undefined, false);
}

export class BatchConverter {
  readonly element: HTMLElement;
  private readonly _dialog: HTMLElement;
  private _a11y: DialogA11yHandle | null = null;
  private readonly _fileList: HTMLElement;
  private readonly _crsExtra: HTMLElement;
  private readonly _convertBtn: HTMLButtonElement;
  private readonly _hint: HTMLElement;
  private readonly _results: HTMLElement;
  private readonly _formatRow: HTMLElement;
  /**
   * Visible footnote for a format pill that is shown but disabled (LAS 1.4
   * when it cannot carry the CRS). The pill's `title` is hover-only, so this
   * line restates the reason in the flow for touch users.
   */
  private readonly _formatNote: HTMLElement;
  /** The LAZ opt-in, shown for the LAS formats only. */
  private readonly _lazRow: HTMLElement;
  /**
   * The LAS 1.2 opt-in that writes classes above 31 wrapped. Unticked, a file
   * carrying such classes is refused and its result row says why.
   */
  private readonly _wrapRow: HTMLElement;
  private readonly _crsRow: HTMLElement;

  private readonly _files: BatchInput[] = [];
  // LAS 1.4 is the default: modern consumers all read it, and its extended
  // point formats keep the full 8-bit classification (1.2 has 5 bits, so a
  // class above 31 wraps and is refused unless opted in). LAS 1.2 stays
  // selectable for legacy-tool compatibility.
  private _format: ConvertFormat = 'las14';
  /**
   * Why LAS 1.4 cannot be written for the EPSG code an assign or reproject
   * would write, or null. A kept CRS is known only once a file is decoded, so
   * Keep is judged per file and its row says why.
   */
  private _las14Block: string | null = null;
  /** True while LAS 1.2 stands in for the LAS 1.4 default; a pill click clears it. */
  private _formatAutoSwitched = false;
  private readonly _las14 = createLas14Check((block) => this._applyLas14(block));
  private _allowClassWrap = false;
  /** Write each LAS output as LAZ (`lazWrite.ts`). */
  private _writeLaz = false;
  private _allowReturnClamp = false;
  private readonly _returnRow: HTMLElement;
  private _allowAcquisitionLoss = false;
  private readonly _acquisitionRow: HTMLElement;
  private _allowReinterpretation = false;
  private readonly _reinterpretationRow: HTMLElement;
  private _allowOverlapDrop = false;
  private _allowSpectralLoss = false;
  private readonly _overlapRow: HTMLElement;
  /** Rotate local Y-up models to Z-up; offered in Keep mode only, off by default. */
  private _rotateYUp = false;
  private readonly _axisRow: HTMLElement;
  private _crsMode: CrsMode = 'keep';
  private _targetEpsg = '';
  private _sourceEpsg = '';
  private _busy = false;
  private _closedDuringRun = false;
  private _produced: { filename: string; bytes: Uint8Array }[] = [];
  // Aborts the in-flight batch (worker decode + the between-files loop) when the
  // modal is dismissed, so closing mid-convert doesn't leave a decode running.
  private _abort?: AbortController;

  private readonly _loss: LossPreflight;
  /** The first bytes of each queued file, null while unread or when it has none to give. */
  private readonly _heads = new WeakMap<BatchInput, ArrayBuffer>();
  /** The loss list each queued file gave when it was read, and the request it was read for. */
  private readonly _checked = new WeakMap<BatchInput, { readonly request: string; readonly list: LossList; readonly problem?: string }>();
  /** Grows with every change to the queue, so a tick given for other files does not carry over. */
  private _queueRevision = 0;
  /** The request the ticked loss boxes were given for. */
  private _approvedFor: string | null = null;
  /** The boxes that allow a loss. */
  private readonly _lossBoxes: HTMLInputElement[] = [];

  /** The step track under the title, redrawn with the dialog state. */
  private readonly _trackHost: HTMLElement = el('div', { className: 'olv-bc-track' });
  /** Where each queued file stands in the last run; empty before one. */
  private _fileStates: BatchFileState[] = [];
  /** The state each file's dot was last drawn for. */
  private _filePainted: BatchFileState[] = [];
  /** The step states and run flag the track was last drawn for. */
  private _trackShown = '';
  /** Each file row and its dot slot, in queue order. */
  private _fileRows: HTMLElement[] = [];
  private _fileMarks: HTMLElement[] = [];
  /** The controls a run locks: each row's remove button, and the file field with its text. */
  private _fileRemoves: HTMLElement[] = [];
  private readonly _dropField: HTMLElement = el('label', { className: 'olv-bc-drop' });
  private readonly _fileInput = el('input', { className: 'olv-file-input olv-visually-hidden', type: 'file' });
  private readonly _dropText: HTMLElement = el('span', { className: 'olv-bc-drop-text', text: DROP_TEXT });

  constructor(host: HTMLElement) {
    this.element = el('div', { className: 'olv-bc-overlay olv-bc-hidden' });
    this.element.addEventListener('click', (e) => {
      if (e.target === this.element) this.close(); // click backdrop to dismiss
    });
    this._wireDrop();

    this._dialog = el('div', { className: 'olv-bc-dialog' });
    const titleEl = el('h2', { className: 'olv-bc-title', text: 'Batch convert' });
    titleEl.id = 'olv-bc-title';
    const head = el('div', { className: 'olv-bc-head' });
    head.append(
      titleEl,
      (() => {
        const x = el('button', { className: 'olv-bc-close', text: '✕', tip: 'Close batch convert.' });
        x.addEventListener('click', () => this.close());
        return x;
      })(),
    );
    this._dialog.setAttribute('role', 'dialog');
    this._dialog.setAttribute('aria-modal', 'true');
    this._dialog.setAttribute('aria-labelledby', titleEl.id);

    this._fileList = el('div', { className: 'olv-bc-files' });
    this._formatRow = el('div', { className: 'olv-bc-pills' });
    this._formatNote = el('p', { className: 'olv-bc-format-note olv-bc-hidden' });
    // The Export panel's checkbox row, reused as is; shown for LAS 1.2 only.
    this._wrapRow = el('div', { className: 'olv-export-fullres' });
    const wrapLabel = el('label', { className: 'olv-export-fullres-label' });
    const wrapBox = el('input', { className: 'olv-export-fullres-box', type: 'checkbox' }) as HTMLInputElement;
    wrapBox.addEventListener('change', () => { this._allowClassWrap = wrapBox.checked; });
    this._lossBoxes.push(wrapBox);
    wrapLabel.append(wrapBox, el('span', { text: LEGACY_CLASS_WRAP_OPT_IN }));
    this._wrapRow.append(wrapLabel, el('span', {
      className: 'olv-export-fullres-hint',
      text: 'LAS 1.2 keeps 5 bits of class, so 33 is written as 1 and 64 as 0. Unticked, a file with such classes is refused.',
    }));
    this._lazRow = optInRow(BATCH_LAZ_OPT_IN, BATCH_LAZ_HINT, (on) => { this._writeLaz = on; this._refresh(); });
    // A box that allows a loss, kept so a changed request can untick it.
    const allowLoss = (label: string, hint: string, onChange: (on: boolean) => void): HTMLElement => {
      const { row, box } = optIn(label, hint, onChange);
      this._lossBoxes.push(box);
      return row;
    };
    this._returnRow = allowLoss(LEGACY_RETURN_CLAMP_OPT_IN, LEGACY_RETURN_CLAMP_HINT, (on) => { this._allowReturnClamp = on; });
    this._acquisitionRow = allowLoss(LEGACY_ACQUISITION_LOSS_OPT_IN, LEGACY_ACQUISITION_LOSS_HINT, (on) => { this._allowAcquisitionLoss = on; });
    this._reinterpretationRow = allowLoss(LEGACY_CLASS_REINTERPRETATION_OPT_IN, LEGACY_CLASS_REINTERPRETATION_HINT, (on) => { this._allowReinterpretation = on; });
    this._overlapRow = allowLoss(LEGACY_OVERLAP_DROP_OPT_IN, LEGACY_OVERLAP_DROP_HINT, (on) => { this._allowOverlapDrop = on; });
    const spectralRow = allowLoss(SPECTRAL_LOSS_OPT_IN, SPECTRAL_LOSS_BATCH_HINT, (on) => { this._allowSpectralLoss = on; });
    this._loss = new LossPreflight({
      onChange: () => this._refresh(),
      onCheck: () => void this._check(),
      checkLabel: 'Check files for losses',
      checkTip: 'Read every queued file and count what this output changes. Nothing is written.',
    });
    this._axisRow = optInRow(Y_UP_TO_Z_UP_OPT_IN, Y_UP_TO_Z_UP_HINT, (on) => { this._rotateYUp = on; this._refresh(); });
    this._crsRow = el('div', { className: 'olv-bc-pills' });
    this._crsExtra = el('div', { className: 'olv-bc-crs-extra' });
    this._hint = el('p', { className: 'olv-bc-hint' });
    this._convertBtn = el('button', {
      className: 'olv-bc-convert',
      type: 'button',
      tip: 'Convert the queued files, or stop a run in progress without losing the queue.',
    }) as HTMLButtonElement;
    // The dialog's one bright button (99y6e-lit-shell.css).
    this._convertBtn.classList.add('olv-lt-go', 'is-plain');
    // While a batch runs the same button is its stop control — clicking it aborts
    // rather than starting a second run, so a long conversion can be abandoned
    // without dismissing the modal and losing the queued files.
    this._convertBtn.addEventListener('click', () => {
      if (this._abort) this._abort.abort();
      else void this._convert();
    });
    this._results = el('div', { className: 'olv-bc-results' });

    this._dialog.append(
      head,
      this._trackHost,
      this._section('Files', this._buildFilesSection()),
      this._section('Output format', (() => {
        const wrap = el('div');
        wrap.append(this._formatRow, this._formatNote, this._lazRow, this._wrapRow, this._returnRow, this._acquisitionRow, this._reinterpretationRow, this._overlapRow, spectralRow);
        return wrap;
      })()),
      this._section('Coordinate system', (() => {
        const wrap = el('div');
        wrap.append(this._crsRow, this._crsExtra, this._axisRow);
        return wrap;
      })()),
      this._section(LOSS_SECTION_TITLE, this._loss.element),
      (() => {
        const actions = el('div', { className: 'olv-bc-actions' });
        actions.append(this._convertBtn, this._hint);
        return actions;
      })(),
      this._results,
    );
    this.element.append(this._dialog);
    host.append(this.element);

    this._renderFormatPills();
    this._renderCrsPills();
    this._renderCrsExtra();
    this._renderFileList();
    this._refresh();
  }

  /** Settles when the latest LAS 1.4 availability check has been applied. */
  whenLas14Checked(): Promise<void> {
    return this._las14.settled();
  }

  open(): void {
    if (!this.element.classList.contains('olv-bc-hidden')) return;
    this.element.classList.remove('olv-bc-hidden');
    this._a11y = wireDialogA11y(this._dialog, { onEscape: () => this.close() });
    // Move focus into the dialog: the first field, else the dialog itself.
    const initial = focusableIn(this._dialog)[0] ?? this._dialog;
    initial.focus();
  }

  close(): void {
    if (this.element.classList.contains('olv-bc-hidden')) return;
    // Cancel any batch still running so a dismissed modal doesn't keep decoding.
    this._closedDuringRun = this._busy;
    this._abort?.abort();
    this.element.classList.add('olv-bc-hidden');
    // Release the converted output. A finished batch can hold hundreds of
    // megabytes of encoded files, and dropping both the array and the result
    // rows lets the per-file download closures that captured those bytes be
    // collected too. The queued source list is kept, so reopening can re-run.
    this._produced = [];
    this._results.replaceChildren();
    // Restores focus to whatever triggered the dialog (Tab-trap teardown).
    this._a11y?.teardown();
    this._a11y = null;
  }

  // ── sections ────────────────────────────────────────────────────────────
  private _section(title: string, body: HTMLElement): HTMLElement {
    const s = el('section', { className: 'olv-bc-section' });
    s.append(el('div', { className: 'olv-bc-section-label', text: title }), body);
    return s;
  }

  private _buildFilesSection(): HTMLElement {
    const wrap = el('div');
    // Out of sight but in the tab order, so the keyboard reaches the picker.
    const input = this._fileInput;
    input.multiple = true;
    input.accept = pickerAccept(ACCEPT);
    // A click on the field arrives here too; stopping it keeps the picker closed.
    input.addEventListener('click', (e) => { if (this._refuseWhileRunning()) e.preventDefault(); });
    input.addEventListener('change', () => {
      if (input.files) this._addFiles(input.files);
      input.value = '';
    });
    this._dropField.append(
      input,
      this._dropText,
      el('span', { className: 'olv-bc-drop-sub', text: 'LAS, LAZ, XYZ, ASC and more · everything stays on your device' }),
    );
    wrap.append(this._dropField, this._fileList);
    return wrap;
  }

  /**
   * Files dropped anywhere on the open dialog or its backdrop join the queue.
   * The page body is the viewer's own drop target (DropZone.ts), so the events
   * stop here; otherwise the viewer would open the same files behind the dialog.
   */
  private _wireDrop(): void {
    const highlight = (on: boolean): void => { this._dropField.classList.toggle('is-drag', on); };
    this.element.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      highlight(!this._busy);
    });
    this.element.addEventListener('dragleave', (e) => { if (e.relatedTarget === null) highlight(false); });
    this.element.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      highlight(false);
      const dropped = Array.from(e.dataTransfer?.files ?? []);
      if (dropped.length === 0 || this._refuseWhileRunning()) return;
      const { files, folders } = withoutFolders(dropped, e.dataTransfer?.items);
      this._addFiles(files);
      if (folders === 0) return;
      this._dropText.textContent = FOLDER_REFUSED;
      announcePolite(FOLDER_REFUSED);
    });
  }

  /** True while a run holds the queue; the refused change is announced with its reason. */
  private _refuseWhileRunning(): boolean {
    if (this._busy) announcePolite(QUEUE_LOCKED_REASON);
    return this._busy;
  }

  /** Lock or free the queue's controls. The remove buttons stay focusable, so pressing one gives the reason. */
  private _syncQueueLock(): void {
    this._dropText.textContent = this._busy ? QUEUE_LOCKED_REASON : DROP_TEXT;
    this._dropField.classList.toggle('is-locked', this._busy);
    this._fileInput.setAttribute('aria-disabled', String(this._busy));
    for (const remove of this._fileRemoves) remove.setAttribute('aria-disabled', String(this._busy));
  }

  private _addFiles(files: FileList | readonly File[]): void {
    if (files.length === 0 || this._refuseWhileRunning()) return;
    for (const f of Array.from(files)) {
      // Store a File reference + a LAZY byte reader, never the bytes. A File is a
      // cheap handle to the on-disk blob; its ArrayBuffer is materialised only
      // when this file's turn comes in `runBatch`, then released — so adding ten
      // multi-GB files no longer loads them all into memory at once. An
      // unreadable file now surfaces a per-file error at convert time instead of
      // silently vanishing here.
      const input = guardedBatchInput(f, singleFileCeilingBytes());
      this._files.push(input);
      void this._readHead(input);
    }
    this._queueChanged();
  }

  /** The queue gained or lost a file: every file waits again, and the list and the track follow. */
  private _queueChanged(): void {
    this._queueRevision++;
    this._fileStates = [];
    this._renderFileList();
    this._refresh();
  }

  // ── information loss ────────────────────────────────────────────────────

  /** Read the header of a queued file for its loss list; the points are not read. */
  private async _readHead(input: BatchInput): Promise<void> {
    const head = await input.head?.(HEADER_CHECK_BYTES).catch(() => null);
    // The file may have left the queue while its header was read.
    if (!head || !this._files.includes(input)) return;
    this._heads.set(input, head);
    this._showLosses();
  }

  /** The settings a loss list depends on. */
  private _requestKey(): string {
    const keep = this._crsMode === 'keep';
    return JSON.stringify([
      this._format, this._crsMode, keep ? null : parseEpsg(this._targetEpsg), this._crsMode === 'reproject' ? parseEpsg(this._sourceEpsg) : null, keep && this._rotateYUp,
    ]);
  }

  /** The list of one file for the request as it stands: what reading it gave, else what its header says. */
  private _lossListOf(input: BatchInput, request: string): LossFileList {
    const checked = this._checked.get(input);
    if (checked?.request === request) return { name: input.name, ...checked.list, ...(checked.problem ? { problem: checked.problem } : {}) };
    const target = { format: this._format, crsMode: this._crsMode };
    const head = this._heads.get(input);
    return { name: input.name, ...(head ? headerLosses(head, target, input.sizeBytes) : unreadLosses(target)) };
  }

  private _showLosses(): void {
    const request = this._requestKey();
    this._loss.show(this._files.map((f) => this._lossListOf(f, request)));
  }

  /**
   * Untick the boxes that allow a loss when anything they were ticked for has
   * changed: the queue, the output settings, strict mode, or a list that
   * reading the files gave.
   */
  private _syncApprovals(): void {
    const request = this._requestKey();
    const read = this._files.map((f) => this._checked.get(f)).map((c) => (c?.request === request ? c.list.details : null));
    const key = JSON.stringify([this._queueRevision, request, this._writesLaz(), this._loss.strict, read]);
    const before = this._approvedFor;
    this._approvedFor = key;
    if (before === null || before === key) return;
    const ticked = this._lossBoxes.filter((b) => b.checked);
    if (ticked.length === 0) return;
    for (const box of ticked) box.checked = false;
    this._allowClassWrap = this._allowReturnClamp = this._allowAcquisitionLoss = false;
    this._allowReinterpretation = this._allowOverlapDrop = this._allowSpectralLoss = false;
    this._loss.say(APPROVALS_CLEARED);
  }

  /** Keep the list a run read for `input`, for the request it ran with. */
  private _keepList(input: BatchInput, request: string, r: BatchItemResult): void {
    const problem = r.report.log.findLast((l) => l.level === 'error')?.message;
    if (r.report.losses) {
      this._checked.set(input, { request, list: { details: r.report.losses, basis: 'full', points: r.sourcePoints ?? null, sha256: r.sha256 } });
    } else if (problem !== undefined) {
      this._checked.set(input, { request, list: { details: [], basis: 'full', points: null }, problem });
    }
  }

  /** Read every queued file and list what it would lose. Nothing is written. */
  private async _check(): Promise<void> {
    if (this._busy || !this._validate().ok) return;
    const queue = [...this._files];
    const request = this._requestKey();
    this._loss.say('');
    const run = await this._run(queue, 'checking', { strict: this._loss.strict, assessOnly: true });
    if (!run) return;
    run.results.forEach((r, i) => this._keepList(queue[i], request, r));
    this._refresh();
    if (run.fatal !== null) {
      this._loss.say(`The check stopped: ${run.fatal}`);
      return;
    }
    const lossy = run.results.filter((r) => r.report.losses?.some((d) => isMaterial(d) || d.certainty === 'pending')).length;
    const unread = run.results.filter((r) => !r.report.losses).length;
    const n = run.results.length;
    const checked = `Checked ${n} ${n === 1 ? 'file' : 'files'}.`;
    this._loss.say([
      n < queue.length ? `Stopped: ${n} of ${queue.length} files checked.` : checked,
      `${lossy === 0 ? 'None' : lossy} with a change that cannot be undone or settled.`,
      unread > 0 ? `${unread} could not be checked.` : '',
    ].filter(Boolean).join(' '));
  }

  /**
   * Draw file `i`'s dot for its state. The row carries the state as
   * `data-state`, and a hidden word beside the dot says it to a screen reader.
   */
  private _paintFileState(i: number): void {
    const mark = this._fileMarks[i];
    if (!mark) return;
    const state = this._fileStates[i] ?? 'waiting';
    // A progress report that leaves the file where it was redraws nothing.
    if (this._filePainted[i] === state) return;
    this._filePainted[i] = state;
    const row = this._fileRows[i];
    const unfinished = state === 'failed' || state === 'withheld' ? 'note' : 'later';
    const dot = trackDot(state === 'done' ? 'done' : unfinished);
    // The file being converted has a steady ring: the pulse belongs to the track's own dot.
    if (state === 'running') dot.classList.add('is-here');
    const word = FILE_STATE_WORD[state];
    mark.replaceChildren(dot, ...(word ? [el('span', { className: 'olv-visually-hidden', text: word })] : []));
    if (row) row.dataset.state = state;
  }

  /** Every queued file waits again. */
  private _resetFileStates(): void {
    this._fileStates = this._files.map(() => 'waiting');
    this._fileMarks.forEach((_, i) => this._paintFileState(i));
  }

  /** The run is over: a file it was still converting was not converted, so it waits again. */
  private _settleFileStates(): void {
    this._fileStates.forEach((state, i) => {
      if (state !== 'running') return;
      this._fileStates[i] = 'waiting';
      this._paintFileState(i);
    });
  }

  private _renderFileList(): void {
    this._fileList.replaceChildren();
    this._fileRows = [];
    this._fileMarks = [];
    this._fileRemoves = [];
    this._filePainted = [];
    if (this._files.length === 0) return;
    this._files.forEach((f, i) => {
      const row = el('div', { className: 'olv-bc-file-row' });
      const remove = el('button', { className: 'olv-bc-file-del', text: '✕', tip: `Remove ${f.name} from this batch.` });
      remove.addEventListener('click', () => {
        if (this._refuseWhileRunning()) return;
        this._files.splice(i, 1);
        this._queueChanged();
      });
      const mark = el('span', { className: 'olv-bc-file-mark' });
      this._fileRows.push(row);
      this._fileMarks.push(mark);
      this._fileRemoves.push(remove);
      row.append(
        mark,
        el('span', { className: 'olv-bc-file-name', text: f.name, title: f.name }),
        el('span', { className: 'olv-bc-file-size', text: formatBytes(f.sizeBytes) }),
        remove,
      );
      this._fileList.append(row);
      this._paintFileState(i);
    });
  }

  // ── format + CRS controls ────────────────────────────────────────────────
  private _renderFormatPills(): void {
    keepFocus(this._formatRow, () => this._drawFormatPills());
  }

  private _drawFormatPills(): void {
    this._formatRow.replaceChildren();
    (Object.keys(CONVERT_FORMATS) as ConvertFormat[]).forEach((fmt) => {
      const spec = CONVERT_FORMATS[fmt];
      const pill = el('button', {
        className: `olv-bc-pill${this._format === fmt ? ' is-active' : ''}`,
        text: spec.label,
        type: 'button',
      }) as HTMLButtonElement;
      if (fmt === 'las14' && this._las14Block != null) {
        pill.disabled = true;
        pill.classList.add('is-disabled');
        pill.title = this._las14Block;
      } else {
        pill.addEventListener('click', () => {
          this._format = fmt;
          this._formatAutoSwitched = false;
          this._renderFormatPills();
          this._refresh();
        });
      }
      this._formatRow.append(pill);
    });
    // Restate the gate reason visibly when a format is greyed out.
    const note = this._las14Block != null ? `${this._las14Block} LAS 1.2 is selected.` : '';
    this._formatNote.textContent = note;
    this._formatNote.classList.toggle('olv-bc-hidden', note === '');
    // `olv-hidden`, not `olv-bc-hidden`: the reused row's own display rule
    // comes later in the stylesheet and would win over the latter.
    this._lazRow.classList.toggle('olv-hidden', !this._writesLas());
    this._wrapRow.classList.toggle('olv-hidden', this._format !== 'las');
    this._returnRow.classList.toggle('olv-hidden', this._format !== 'las');
    this._acquisitionRow.classList.toggle('olv-hidden', this._format !== 'las');
    this._reinterpretationRow.classList.toggle('olv-hidden', this._format !== 'las');
    this._overlapRow.classList.toggle('olv-hidden', this._format !== 'las');
  }

  /** Whether the chosen format is one of the binary LAS writers. */
  private _writesLas(): boolean {
    return this._format === 'las' || this._format === 'las14';
  }

  /** Whether the run writes LAZ: the opt-in is ticked and the format is LAS. */
  private _writesLaz(): boolean {
    return this._writeLaz && this._writesLas();
  }

  /**
   * Check whether LAS 1.4 can carry the EPSG code an assign or reproject
   * writes, and move to LAS 1.2 with the reason when it cannot. The check runs
   * the writer's own CRS plan; a user's own pill choice is never undone.
   */
  private _syncLas14(): void {
    const targetEpsg = parseEpsg(this._targetEpsg);
    const keep = this._crsMode === 'keep' || targetEpsg == null;
    this._las14.run(keep ? null : { mode: this._crsMode, sourceEpsg: null, sourceWkt: null, targetEpsg });
  }

  private _applyLas14(block: string | null): void {
    this._las14Block = block;
    ({ format: this._format, autoSwitched: this._formatAutoSwitched } = formatAfterLas14Block(this._format, block, this._formatAutoSwitched));
    this._renderFormatPills();
    this._refresh();
  }

  private _renderCrsPills(): void {
    keepFocus(this._crsRow, () => this._drawCrsPills());
  }

  private _drawCrsPills(): void {
    this._crsRow.replaceChildren();
    const modes: { mode: CrsMode; label: string; title: string }[] = [
      { mode: 'keep', label: 'Keep', title: 'Leave coordinates and any CRS tag as they are' },
      { mode: 'assign', label: 'Assign EPSG', title: 'Tag a CRS without moving points (fix a mislabelled file)' },
      { mode: 'reproject', label: 'Reproject', title: 'Transform horizontal X/Y coordinates to a target CRS; Z and its vertical reference are unchanged' },
    ];
    modes.forEach(({ mode, label, title }) => {
      const pill = el('button', {
        className: `olv-bc-pill${this._crsMode === mode ? ' is-active' : ''}`,
        text: label,
        title,
        type: 'button',
      });
      pill.addEventListener('click', () => {
        this._crsMode = mode;
        this._renderCrsPills();
        this._renderCrsExtra();
        this._syncLas14();
        this._refresh();
      });
      this._crsRow.append(pill);
    });
  }

  private _renderCrsExtra(): void {
    this._crsExtra.replaceChildren();
    // Assign and reproject write a CRS, so their coordinates are never rotated.
    this._axisRow.classList.toggle('olv-hidden', this._crsMode !== 'keep');
    if (this._crsMode === 'keep') return;
    if (this._crsMode === 'reproject') {
      this._crsExtra.append(
        this._epsgField('Source EPSG (optional: uses the file’s CRS if present)', this._sourceEpsg, (v) => { this._sourceEpsg = v; this._refresh(); }),
      );
    }
    this._crsExtra.append(
      this._epsgField('Target EPSG (e.g. 32611)', this._targetEpsg, (v) => { this._targetEpsg = v; this._syncLas14(); this._refresh(); }),
    );
  }

  private _epsgField(label: string, value: string, onInput: (v: string) => void): HTMLElement {
    const wrap = el('label', { className: 'olv-bc-field' });
    const input = el('input', { className: 'olv-bc-input', type: 'text' }) as HTMLInputElement;
    input.inputMode = 'numeric';
    input.placeholder = 'EPSG code';
    input.value = value;
    input.addEventListener('input', () => onInput(input.value.trim()));
    wrap.append(el('span', { className: 'olv-bc-field-label', text: label }), input);
    return wrap;
  }

  // ── validation + convert ─────────────────────────────────────────────────
  private _validate(): { ok: boolean; reason: string; at?: ConverterBlock } {
    if (this._files.length === 0) return { ok: false, reason: 'Add at least one file to convert.', at: 'files' };
    const target = parseEpsg(this._targetEpsg);
    const epsgProblem =
      (this._crsMode !== 'keep' ? epsgFieldProblem(this._targetEpsg, 'target') : null) ??
      (this._crsMode === 'reproject' ? epsgFieldProblem(this._sourceEpsg, 'source') : null) ??
      (this._crsMode === 'reproject' ? geocentricReprojectProblem(this._sourceEpsg, this._targetEpsg) : null) ??
      // The target only: a file's own CRS is used before the typed source. Equal typed codes need no transform.
      // With no source typed, a file already in the target CRS is stopped too; Keep, which the reason names, writes it.
      (this._crsMode === 'reproject' && parseEpsg(this._sourceEpsg) !== target ? unresolvedReprojectProblem(null, target) : null);
    if (epsgProblem) return { ok: false, reason: epsgProblem, at: 'crs' };
    if (this._crsMode === 'assign' && target == null) {
      return { ok: false, reason: 'Enter the EPSG code to assign.', at: 'crs' };
    }
    if (this._crsMode === 'reproject' && target == null) {
      return { ok: false, reason: 'Enter the target EPSG to reproject to.', at: 'crs' };
    }
    // Files convert one at a time (bounded memory), but a very large total is
    // still worth surfacing so the user isn't surprised by a long run.
    const totalBytes = this._files.reduce((sum, f) => sum + f.sizeBytes, 0);
    const n = this._files.length;
    return {
      ok: true,
      reason: `${n} file${n > 1 ? 's' : ''} (${formatBytes(totalBytes)}) ready · ${CONVERT_FORMATS[this._format].label}${this._writesLaz() ? ' as LAZ' : ''} output`,
    };
  }

  /**
   * Draw the step track; while a run is on, moving dashes lead into Convert.
   * It is rebuilt only when what it shows has changed, so typing in a field
   * does not restart the pulse.
   */
  private _drawTrack(blockedAt: ConverterBlock | undefined): void {
    const steps = converterSteps({ files: this._files.length, blockedAt });
    const key = `${steps.map((s) => s.state).join(',')}|${this._busy}`;
    if (key === this._trackShown) return;
    this._trackShown = key;
    this._trackHost.replaceChildren(buildTrack(steps, { label: 'Batch convert', small: true, runningInto: this._busy ? steps.length - 1 : undefined }));
  }

  private _refresh(): void {
    const n = this._files.length;
    this._syncQueueLock();
    if (!this._busy) this._syncApprovals();
    this._showLosses();
    this._loss.setState({ busy: this._busy, blocked: this._validate().ok ? null : this._validate().reason });
    if (this._busy) {
      this._drawTrack(undefined);
      // Running: the button stays enabled as the stop control. Its label is the
      // live progress text set by the run's onProgress; leave it untouched here.
      this._convertBtn.disabled = false;
      this._convertBtn.classList.add('olv-bc-convert--running');
      this._hint.textContent = '';
      return;
    }
    this._convertBtn.classList.remove('olv-bc-convert--running');
    this._convertBtn.textContent = `Convert ${n || ''} file${n === 1 ? '' : 's'}`.replace('  ', ' ');
    const v = this._validate();
    this._drawTrack(v.ok ? undefined : v.at);
    this._convertBtn.disabled = !v.ok;
    this._hint.textContent = v.reason;
    this._hint.className = `olv-bc-hint${v.ok ? '' : ' is-blocked'}`;
  }

  private _options(): ConvertOptions {
    return {
      format: this._format,
      crsMode: this._crsMode,
      targetEpsg: parseEpsg(this._targetEpsg),
      sourceEpsg: parseEpsg(this._sourceEpsg),
      allowLegacyClassWrap: this._allowClassWrap,
      allowLegacyReturnClamp: this._allowReturnClamp,
      allowLegacyAcquisitionLoss: this._allowAcquisitionLoss,
      allowLegacyClassReinterpretation: this._allowReinterpretation,
      allowLegacyOverlapDrop: this._allowOverlapDrop,
      allowSpectralLoss: this._allowSpectralLoss,
      // Explicit only; a file with a CRS or a Z-up format refuses the rotation.
      axisHandling: this._rotateYUp && this._crsMode === 'keep' ? 'y-up-to-z-up' : 'preserve',
    };
  }

  /**
   * Run the queue with the settings as they stand, holding the dialog until it
   * ends. Null when the dialog was closed meanwhile: a late finish must not
   * fill what close() released. The dialog is free again when this returns, and
   * the caller draws the outcome.
   */
  private async _run(queue: readonly BatchInput[], verb: string, losses: BatchLossRun): Promise<{ results: BatchItemResult[]; fatal: string | null; aborted: boolean } | null> {
    this._busy = true;
    this._closedDuringRun = false;
    this._resetFileStates();
    this._refresh();
    this._abort = new AbortController();
    const signal = this._abort.signal;
    let results: BatchItemResult[] = [];
    let fatal: string | null = null;
    try {
      results = await runBatch(
        queue,
        this._options(),
        decodeFull,
        (p) => {
          // The label doubles as the stop affordance while the batch runs.
          this._convertBtn.textContent = `Cancel · ${verb} ${p.index + 1}/${p.total}…`;
          this._fileStates[p.index] = fileStateAfter(p.phase);
          this._paintFileState(p.index);
        },
        signal,
        this._writesLaz() ? async (file) => (await loadLazWriter()).lazConvertedFile(file) : undefined,
        losses,
      );
    } catch (err) {
      fatal = err instanceof Error ? err.message : String(err);
      // No output came back, so no row may say Converted.
      this._resetFileStates();
    } finally {
      this._abort = undefined;
    }
    this._busy = false;
    this._settleFileStates();
    if (!this._closedDuringRun) return { results, fatal, aborted: signal.aborted };
    this._closedDuringRun = false;
    this._results.replaceChildren();
    this._refresh();
    return null;
  }

  private async _convert(): Promise<void> {
    if (this._busy || !this._validate().ok) return;
    this._produced = [];
    this._results.replaceChildren();
    const queue = [...this._files];
    const request = this._requestKey();
    // What the block shows for each file is what its conversion is held to.
    const baselines = queue.map((f): LossList | null => {
      const list = this._lossListOf(f, request);
      return list.problem === undefined ? list : null;
    });
    const losses: BatchLossRun = { strict: this._loss.strict, baselines };
    const options: ConvertOptions = { ...this._options(), lossPolicy: { strict: losses.strict } };
    const compression = this._writesLaz() ? 'laz' : 'none';
    const save = this._loss.save;
    const run = await this._run(queue, 'converting', losses);
    if (!run) return;
    const { results } = run;
    this._produced = results.flatMap((r) => {
      const out: { filename: string; bytes: Uint8Array }[] = [];
      if (r.file) out.push({ filename: r.file.filename, bytes: r.file.bytes });
      if (r.sidecar) out.push({ filename: r.sidecar.filename, bytes: r.sidecar.bytes });
      return out;
    });
    const companion = save && results.length > 0
      ? lossReportJson(results.map((r) => lossReportFile({
        report: r.report, options, compression, sha256: r.sha256 ?? null, scope: WHOLE_FILE_SCOPE, sourcePoints: r.sourcePoints ?? null, file: r.file,
      })), new Date())
      : null;
    if (companion) this._produced.push(companion);
    // A withheld file is reviewed from the list its reading gave.
    results.forEach((r, i) => { if (r.report.withheld) this._keepList(queue[i], request, r); });
    const unconverted = queue.length - results.length;
    let stopped: HTMLElement | null = null;
    if (run.fatal !== null) stopped = el('p', { className: 'olv-bc-row-error', text: `Conversion stopped: ${run.fatal}` });
    else if (run.aborted && unconverted > 0) stopped = el('p', { className: 'olv-bc-stopped', text: `Stopped: ${unconverted} of ${queue.length} files not converted` });
    this._renderResults(results, stopped, companion);
    this._refresh();
  }

  private _renderResults(results: BatchItemResult[], stopped: HTMLElement | null = null, companion: ReturnType<typeof lossReportJson> | null = null): void {
    this._results.replaceChildren();
    if (stopped) this._results.append(stopped);
    if (results.length === 0) return;

    const sum = summariseBatch(results);
    const header = el('div', { className: 'olv-bc-results-head' });
    const withheld = results.filter((r) => r.report.withheld).length;
    const failed = sum.failed - withheld;
    const withheldNote = withheld ? `, ${withheld} withheld` : '';
    const failedNote = failed ? `, ${failed} failed` : '';
    header.append(
      el('span', {
        className: 'olv-bc-results-summary',
        text: `${sum.ok} converted${withheldNote}${failedNote} · ${sum.points.toLocaleString('en-US')} points`,
      }),
    );
    if (this._produced.length > 1) {
      // The .zip is assembled whole in memory with classic 32-bit ZIP fields, so
      // a very large batch can't be zipped (it would overflow or exhaust memory).
      // In that case steer to the per-file Download buttons below instead.
      const z = assessZipDownload(this._produced.map((p) => ({ name: p.filename, bytes: p.bytes })));
      if (z.ok) {
        const all = el('button', {
          className: 'olv-bc-dlall', text: `Download all (.zip)`, type: 'button',
          title: 'Download every converted file in one zip archive.',
        });
        all.addEventListener('click', () => this._downloadZip());
        header.append(all);
      } else {
        header.append(
          el('span', {
            className: 'olv-bc-dlall-note',
            text: `Too large for one .zip (${z.reason}): download files individually below.`,
          }),
        );
      }
    }
    this._results.append(header);

    for (const r of results) {
      const ok = r.report.ok;
      const refused = r.report.withheld ? 'withheld' : 'failed';
      const row = el('div', { className: `olv-bc-row ${ok ? 'is-ok' : 'is-error'}` });
      const top = el('div', { className: 'olv-bc-row-top' });
      top.append(
        el('span', { className: 'olv-bc-row-icon', text: ok ? '●' : '▲' }),
        el('span', { className: 'olv-bc-row-name', text: r.source, title: r.source }),
        el('span', { className: 'olv-bc-row-meta', text: ok ? `${r.report.pointCount.toLocaleString('en-US')} pts · ${r.report.crsNote}` : refused }),
      );
      if (ok && r.file) {
        const dl = el('button', {
          className: 'olv-bc-row-dl', text: 'Download', type: 'button',
          title: 'Download this converted file on its own.',
        });
        dl.addEventListener('click', () => downloadBytes(r.file!.filename, r.file!.bytes, r.file!.mime));
        top.append(dl);
      }
      row.append(top);
      // Surface warnings/errors inline, near their source.
      const notes = conversionNotes(r.report);
      if (notes) row.append(notes);
      if (r.report.losses && r.report.losses.length > 0) {
        const list = lossFileList({ name: 'Information loss', details: r.report.losses, basis: 'full', points: r.sourcePoints ?? null }, false);
        list.classList.add('olv-loss-results');
        row.append(list);
      }
      this._results.append(row);
    }
    if (companion) {
      const row = el('div', { className: 'olv-bc-row is-ok' });
      const top = el('div', { className: 'olv-bc-row-top' });
      const dl = el('button', { className: 'olv-bc-row-dl', text: 'Download', type: 'button', title: 'Download the list of changes for every file of this run.' });
      dl.addEventListener('click', () => downloadBytes(companion.filename, companion.bytes, companion.mime));
      top.append(el('span', { className: 'olv-bc-row-icon', text: '●' }), el('span', { className: 'olv-bc-row-name', text: companion.filename }), dl);
      row.append(top);
      this._results.append(row);
    }
  }

  private _downloadZip(): void {
    const zip = buildZip(this._produced.map((p) => ({ name: p.filename, bytes: p.bytes })));
    downloadBytes('openlidarviewer-converted.zip', zip, 'application/zip');
  }
}

// ── small local helpers ─────────────────────────────────────────────────────
const parseEpsg = parseEpsgField;


