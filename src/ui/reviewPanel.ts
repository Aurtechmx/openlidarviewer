/**
 * reviewPanel.ts: the review screen for a review package.
 *
 * A side panel, not a dialog, so the scan stays usable while it is open. It
 * shows the package's files before any scan is opened: the report, the
 * picture of the view, each finding with its note, figure and attachments,
 * and the comparison. A scan whose SHA-256 the package records is checked
 * against it before its findings are placed; the panel says when a scan cannot
 * be checked. The author's preview uses the same panel.
 *
 * The panel never changes the package.
 */
import { el } from './dom';
import { singleLine } from '../export/safeText';
import { readFromArchiveText } from '../io/archiveSource';
import type { ReviewAnalysisEntry, ReviewFinding, ReviewManifest, ReviewSource } from '../review/packageManifest';
import type { AnalysisRecord } from '../review/analysisRecords';
import { ANALYSIS_KIND_LABEL, analysisRecordLines } from '../review/analysisText';
import { packageContentLines, SHARING_CAUTION, uncheckedCopyText, type SessionHoldings } from '../review/packageContents';
import type { ComparisonSummary } from '../review/packageComparison';

export type SourceStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'checking'; readonly fraction: number }
  /** The scan is loading: its hash matches, or the package records none to check. */
  | { readonly kind: 'opening' }
  | { readonly kind: 'same' }
  | { readonly kind: 'different' }
  | { readonly kind: 'unchecked'; readonly reason: string }
  | { readonly kind: 'failed'; readonly message: string };

export type RestoreState = 'none' | 'restoring' | 'restored' | 'failed';

/** One analysis record of the package: read, or refused with the reason. */
export type PanelAnalysisRecord = { readonly entry: ReviewAnalysisEntry } & (
  | { readonly record: AnalysisRecord; readonly problem: null }
  | { readonly record: null; readonly problem: string }
);

/** What a receipt states and a check of it did not compare: how many parts, and one line each. */
interface NotChecked {
  readonly summary: string;
  readonly lines: readonly string[];
}

/** `notes` are what the checks do not say, such as a margin other than the one read here. */
interface ReplayFacts { readonly notChecked: NotChecked; readonly notes?: readonly string[] }

/** How one check of the terrain replay stands. */
export type ReplayStatus =
  | { readonly kind: 'idle' }
  | { readonly kind: 'running' }
  | { readonly kind: 'cancelled' }
  /** Nothing was compared, for the reason given. */
  | { readonly kind: 'stopped'; readonly message: string }
  | ({ readonly kind: 'same' } & ReplayFacts)
  /** One line for each field that differs. */
  | ({ readonly kind: 'different'; readonly fields: readonly string[] } & ReplayFacts);

export type ReplayCheckName = 'terrain' | 'scan';

export interface ReviewPanelOptions {
  readonly manifest: ReviewManifest;
  readonly fileName: string;
  readonly mode: 'preview' | 'review';
  /** Files whose bytes do not match their recorded SHA-256, or cannot be read. */
  readonly failedFiles: ReadonlyArray<{ readonly path: string; readonly message: string }>;
  /** What the author's choices left out, with reasons (preview only). */
  readonly notes?: readonly string[];
  /** What the packaged session holds beyond what every session does, for the preview. */
  readonly sessionHolds?: SessionHoldings;
  readonly comparison: ComparisonSummary | null;
  /** The package's analysis records, in package order. */
  readonly analysis?: readonly PanelAnalysisRecord[];
  /** Computes the packaged terrain again, or repeats its receipt on the open scan. */
  readonly replay?: { readonly run: (check: ReplayCheckName) => void; readonly cancel: () => void };
  /** A copy without analysis records and replay inputs, for an OLV that reads format 1 only (preview only). */
  readonly formatOne?: { readonly omitted: readonly string[]; readonly download: () => void };
  /** For each scan that was an unsaved copy held only in memory, by source id: how the recipient can get it, shown while its file is not in the package. */
  readonly unsavedCopies?: ReadonlyMap<string, string>;
  /** An object URL for a verified image in the package, or null. */
  readonly imageUrl: (path: string) => Promise<string | null>;
  readonly openArtifact: (path: string) => void;
  readonly openIncludedScan: (sourceId: string) => void;
  readonly checkMyCopy: (sourceId: string, file: File) => void;
  readonly restoreFindings: () => void;
  readonly openSavedView: (viewId: string, findingId: string | null) => void;
  readonly download?: () => void;
  readonly onClose: () => void;
}

export interface ReviewPanel {
  readonly element: HTMLElement;
  setSource(sourceId: string, status: SourceStatus): void;
  setRestore(state: RestoreState, note?: string): void;
  setReplay(check: ReplayCheckName, status: ReplayStatus): void;
  dispose(): void;
}

const fmt = (n: number, d = 2): string => n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d });

function createdLine(m: ReviewManifest): string {
  const when = new Date(m.createdAt);
  const date = Number.isNaN(when.getTime()) ? m.createdAt : when.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  return `Made ${date} with ${m.generator.app} ${m.generator.version} (${m.generator.commit.slice(0, 9)}).`;
}

function basisLine(s: ReviewSource): string {
  if (s.remote) {
    const check = s.remote.headFingerprint
      ? `OLV checks it by the fingerprint of its head and root page${s.remote.etag ? ' and its ETag' : ''}, not a whole-file SHA-256.`
      : 'The package records no fingerprint of its data, so nothing in the package can confirm that it is the same data.';
    return `Remote scan at ${s.remote.address}${s.remote.addressPartial ? ', shown without the query string or sign-in it was opened with' : ''}. ${check}`;
  }
  if (s.sha256) return `Whole-file SHA-256 recorded: ${s.sha256.slice(0, 12)}…`;
  return `No whole-file SHA-256 recorded (${s.sha256Note ?? 'not computed'}), so a copy cannot be confirmed by hash.`;
}

/** Where the scan comes from when the package does not hold it, for the author or the recipient, and whether it is checked. */
function sourcedLine(s: ReviewSource, preview: boolean): string {
  if (s.remote?.addressPartial) return preview ? 'The recipient needs the full URL from you, because the package leaves out its query string or sign-in.' : 'The address shown may not open it: ask the sender for the full URL.';
  if (s.remote) return preview ? 'The recipient opens it from its address.' : 'Open it from its address.';
  if (s.sha256) return preview ? 'The recipient opens their own copy, which is checked against the package.' : 'Open your copy to check it against the package.';
  return preview ? uncheckedCopyText() : 'Open your copy. It cannot be checked against the package and opens as it is.';
}

function statusLine(s: ReviewSource, st: SourceStatus, preview: boolean, unsavedCopy?: string): string {
  if (preview || st.kind === 'idle') return s.path ? 'Included in the package.' : `Not included. ${unsavedCopy ?? sourcedLine(s, preview)}`;
  switch (st.kind) {
    case 'checking':
      return `Checking the file… ${Math.floor(st.fraction * 100)}%`;
    case 'opening':
      return s.sha256 ? 'Same file: the SHA-256 matches the package. Opening…' : 'Opening without a hash check…';
    case 'same':
      return 'Same file: the SHA-256 matches the package. Opened.';
    case 'different':
      return 'Different file: the SHA-256 does not match the package. It was not opened, and its findings are not placed on it.';
    case 'unchecked':
      return `Opened without a hash check: ${st.reason}`;
    case 'failed':
      return st.message;
  }
}

function measurementText(f: ReviewFinding): string | null {
  const m = f.measurement;
  if (!m) return null;
  if (m.value === null) return `${m.label}: withheld`;
  const band = m.sigma !== undefined ? ` ± ${fmt(m.sigma, 3)} ${m.unit} (1σ)` : '';
  return `${m.label}: ${fmt(m.value, 3)} ${m.unit}${band}`;
}

const REPLAY_TEXT: Readonly<Record<ReplayCheckName, Readonly<Record<Exclude<ReplayStatus['kind'], 'stopped'>, string>>>> = {
  terrain: {
    idle: 'Terrain: not computed again.',
    running: 'Terrain: computing it from the included points…',
    cancelled: 'Terrain: cancelled. Nothing was compared.',
    same: 'Terrain: computed again from the included points. The cells with support and every height are the same as in the receipt.',
    different: 'Terrain: computed again from the included points. It differs from the receipt.',
  },
  scan: {
    idle: 'Scan: not checked.',
    running: 'Scan: repeating the receipt on the open scan…',
    cancelled: 'Scan: not checked. The check was cancelled.',
    same: 'Scan: checked. The scan that was open gave the points and the terrain of the receipt.',
    different: 'Scan: checked. The scan that was open differs from the receipt.',
  },
};

function replayText(check: ReplayCheckName, st: ReplayStatus): string {
  if (st.kind === 'same' || st.kind === 'different') return [REPLAY_TEXT[check][st.kind], st.notChecked.summary, ...(st.notes ?? [])].join(' ');
  if (st.kind !== 'stopped') return REPLAY_TEXT[check][st.kind];
  return `${check === 'terrain' ? 'Terrain: not computed again.' : 'Scan: not checked.'} ${st.message}`;
}

function section(title: string, ...kids: (Node | null)[]): HTMLElement {
  return el('section', { className: 'olv-review-section' }, [el('h3', { text: title }), ...kids.filter((k): k is Node => k !== null)]);
}

function button(text: string, title: string, onClick: () => void, cls = 'olv-modal-btn olv-modal-cancel olv-modal-btn-small'): HTMLButtonElement {
  const b = el('button', { className: cls, text, title });
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

export function createReviewPanel(o: ReviewPanelOptions): ReviewPanel {
  const m = o.manifest;
  const status = new Map<string, SourceStatus>(m.sources.map((s) => [s.id, { kind: 'idle' }]));
  let restore: RestoreState = 'none';
  const urls: string[] = [];
  const sourceName = new Map(m.sources.map((s) => [s.id, s.name]));
  const viewOf = new Map(m.views.map((v) => [v.id, v]));
  const failed = new Set(o.failedFiles.map((f) => f.path));

  const image = (path: string, alt: string): HTMLElement => {
    const img = el('img', { className: 'olv-review-image' });
    img.alt = alt;
    img.hidden = true;
    void o.imageUrl(path).then((url) => {
      if (!url) return;
      urls.push(url);
      img.src = url;
      img.hidden = false;
    });
    return img;
  };

  // Header and project details.
  const header = el('div', { className: 'olv-review-head' }, [
    el('h2', { text: m.title }),
    el('div', { className: 'olv-review-meta', text: o.mode === 'preview' ? `Preview of ${o.fileName}. ${createdLine(m)}` : `${o.fileName}. ${createdLine(m)}` }),
    ...Object.entries(m.project).map(([k, v]) => el('div', { className: 'olv-review-meta' }, [el('strong', { text: `${k}: ` }), v])),
  ]);

  // Integrity of the package's files.
  // An included scan is hashed when it is opened, not here.
  const checked = m.artifacts.filter((a) => a.type !== 'source').length;
  const later = m.artifacts.length > checked ? ' An included scan is checked when you open it.' : '';
  const files = checked === 1 ? 'The 1 file matches' : `All ${checked} files match`;
  const integrity = section(
    'Files',
    el('p', { text: o.failedFiles.length === 0 ? `${files} the SHA-256 recorded when the package was made.${later}` : `${checked - o.failedFiles.length} of ${checked} files match their recorded SHA-256. These do not, and are not shown:${later}` }),
    o.failedFiles.length === 0 ? null : el('ul', {}, o.failedFiles.map((f) => el('li', { text: `${f.path}: ${f.message}` }))),
    o.notes && o.notes.length > 0 ? el('div', {}, [el('p', { text: 'Left out of the package:' }), el('ul', {}, o.notes.map((n) => el('li', { text: n })))]) : null,
  );

  /** The name of a packaged file as shown, without characters that change how it reads. */
  const fileName = (p: string): string => singleLine(m.artifacts.find((x) => x.path === p)?.name ?? p.split('/').pop() ?? p);

  // Reports and the picture of the view.
  const reports = m.reports.filter((p) => !failed.has(p));
  const overview = m.views.find((v) => v.sessionView === null && v.thumbnail && !failed.has(v.thumbnail));
  const docs = reports.length === 0 && !overview ? null : section(
    'Report',
    ...reports.map((p) => {
      return button(`Open ${fileName(p)}`, 'Opens the PDF in a new tab', () => o.openArtifact(p));
    }),
    overview ? el('figure', { className: 'olv-review-figure' }, [image(overview.thumbnail!, overview.title), el('figcaption', { text: overview.title })]) : null,
  );

  // Scans.
  const sourceRows = new Map<string, { status: HTMLElement; actions: HTMLElement }>();
  const scans = section(
    m.sources.length === 1 ? 'Scan' : 'Scans',
    ...m.sources.map((s) => {
      const st = el('div', { className: 'olv-review-status' });
      const actions = el('div', { className: 'olv-review-actions' });
      if (o.mode === 'preview') actions.hidden = true;
      else if (s.path) actions.append(button('Open included scan', 'Open the scan from the package; it is checked first', () => o.openIncludedScan(s.id)));
      if (o.mode !== 'preview' && !s.remote) {
        const pick = el('input', { type: 'file', ariaLabel: `Choose your copy of ${s.name}` });
        pick.hidden = true;
        pick.addEventListener('change', () => {
          const f = pick.files?.[0];
          pick.value = '';
          if (f) o.checkMyCopy(s.id, f);
        });
        actions.append(pick, button(s.path ? 'Use my copy' : 'Open my copy', `Choose your copy of ${s.name}; it ${s.sha256 ? 'is checked against the package before it opens' : 'cannot be checked against the package and opens as it is'}`, () => pick.click()));
      }
      sourceRows.set(s.id, { status: st, actions });
      return el('div', { className: 'olv-review-source' }, [
        el('strong', { text: readFromArchiveText(s.name, s.archive) }),
        el('div', { className: 'olv-review-basis', text: basisLine(s) }),
        st,
        actions,
      ]);
    }),
    m.imageLayers?.length === 1
      ? el('p', { className: 'olv-review-basis', text: `Image layer: ${m.imageLayers[0]!.name}, at ${Math.round(m.imageLayers[0]!.opacity * 100)} % opacity. It is drawn under the scan once a scan from the package is open.` })
      : m.imageLayers
        ? el('p', { className: 'olv-review-basis', text: `Image layers, bottom to top: ${m.imageLayers.map((l) => `${l.name} at ${Math.round(l.opacity * 100)} % opacity`).join(', ')}. They are drawn under the scan once a scan from the package is open.` })
        : null,
  );

  const restoreNote = el('p', { className: 'olv-review-basis' });
  const restoreBtn = button('Restore findings', 'Load the packaged session: findings, measurements and saved views. OLV checks each open scan against it first.', () => o.restoreFindings(), 'olv-modal-btn olv-modal-cancel');
  restoreBtn.hidden = o.mode === 'preview';

  // Findings.
  const findingRows: Array<{ f: ReviewFinding; open: HTMLButtonElement | null; why: HTMLElement }> = [];
  const findings = section(
    m.findings.length === 0 ? 'Findings (none)' : `Findings (${m.findings.length})`,
    el('div', { className: 'olv-review-actions' }, [restoreBtn]),
    restoreNote,
    ...m.findings.map((f) => {
      const why = el('div', { className: 'olv-review-basis' });
      const view = f.viewId ? viewOf.get(f.viewId) : undefined;
      const open = o.mode !== 'preview' && view && view.sessionView !== null ? button('Open saved view', `Open “${view.title}” with its camera and display settings`, () => o.openSavedView(view.id, f.id)) : null;
      findingRows.push({ f, open, why });
      const measure = measurementText(f);
      const atts = f.attachments.map((p) => {
        const name = fileName(p);
        return failed.has(p)
          ? el('span', { className: 'olv-review-basis', text: `${name} (changed, not shown)` })
          : button(name, `Open ${name}`, () => o.openArtifact(p), 'olv-review-link');
      });
      return el('div', { className: 'olv-review-finding' }, [
        el('strong', { text: f.title }),
        f.sourceId ? el('div', { className: 'olv-review-basis', text: `Scan: ${sourceName.get(f.sourceId) ?? f.sourceId}` }) : null,
        f.note ? el('p', { className: 'olv-review-note', text: f.note }) : null,
        measure ? el('div', { className: 'olv-review-figure-line', text: measure }) : null,
        ...(f.measurement?.caveats ?? []).map((c) => el('div', { className: 'olv-review-basis', text: c })),
        atts.length > 0 ? el('div', { className: 'olv-review-attachments' }, [el('span', { text: 'Attachments: ' }), ...atts]) : null,
        f.attachmentsLeftOut ? el('div', { className: 'olv-review-basis', text: `Attached but not in the package: ${f.attachmentsLeftOut.map((name) => singleLine(name)).join(', ')}.` }) : null,
        open ? el('div', { className: 'olv-review-actions' }, [open]) : el('div', { className: 'olv-review-basis', text: view ? `Saved view: ${view.title}` : 'No saved view.' }),
        why,
      ].filter((k): k is HTMLElement => k !== null));
    }),
  );

  // Comparison.
  const c = o.comparison;
  const compareViews: HTMLButtonElement[] = [];
  const comparison = !c ? null : (() => {
    const orderLines = c.surveyOrder?.lines ?? [];
    /** The dates read from the points' GPS time, with that source, or null when the comparison states none. */
    const recordedOf = (label: string): string | null => orderLines.find((l) => l.startsWith(`${label} scan recorded `))?.slice(`${label} scan `.length).replace(/\.$/, '') ?? null;
    const epoch = (label: 'Before' | 'After', e: ComparisonSummary['before']) => {
      const dates = [e.acquired ? `acquired ${e.acquired}` : null, recordedOf(label)].filter((d) => d !== null);
      return el('div', {}, [el('strong', { text: `${label}: ` }), `${e.name}, ${dates.join(', ') || 'acquisition date not given'}`]);
    };
    const q = c.quantities;
    const lines: (string | null)[] = q
      ? [
          `Gain above the level of detection: ${fmt(q.gainM3)} m³`,
          `Loss above the level of detection: ${fmt(q.lossM3)} m³`,
          `Net above the level of detection: ${fmt(q.thresholdedNetM3)} m³`,
          `Net over every comparable cell, no threshold: ${fmt(q.rawNetM3)} m³`,
          `Comparable area with change above the level of detection: ${fmt(q.areaAboveLodFraction * 100, 1)}%`,
          `Largest gain ${fmt(q.maxGainM, 3)} m, largest loss ${fmt(q.maxLossM, 3)} m`,
        ]
      : [`Quantities withheld: ${c.quantitiesWithheld ?? 'not stated'}`];
    const lod = c.levelOfDetection;
    const cov = c.coverage;
    for (const id of [c.beforeViewId, c.afterViewId]) {
      const v = id ? viewOf.get(id) : undefined;
      if (o.mode !== 'preview' && v && v.sessionView !== null) compareViews.push(button(`Open ${v.title}`, 'Open this epoch’s saved view', () => o.openSavedView(v.id, null)));
    }
    return section(
      'Comparison',
      el('p', { text: c.signConvention }),
      epoch('Before', c.before),
      epoch('After', c.after),
      el('p', { text: `Level of detection: ${fmt(lod.valueM, 3)} m (${lod.basis}${lod.defaultFloor ? ', default floor applied' : ''}).${lod.missingTerms.length > 0 ? ` Not included in it: ${lod.missingTerms.join(', ')}.` : ''}` }),
      el('p', { text: `Comparable cells: ${fmt(cov.comparableFraction * 100, 1)}% of ${cov.cells.toLocaleString('en-US')} cells${cov.cellSizeM !== null ? ` of ${fmt(cov.cellSizeM, 2)} m` : ''}${cov.comparableAreaM2 !== null ? `, ${fmt(cov.comparableAreaM2, 0)} m²` : ''}. The quantities apply to these cells only.` }),
      el('ul', {}, lines.filter((l): l is string => l !== null).map((l) => el('li', { text: l }))),
      el('p', { text: c.uncertainty.status === 'quantified' ? `Per-cell uncertainty: ${fmt(c.uncertainty.cellSigmaM, 3)} m (1σ).` : `Uncertainty: Unquantified${c.uncertainty.missingTerms.length > 0 ? ` (missing ${c.uncertainty.missingTerms.join(', ')})` : ''}.` }),
      c.coregistered ? null : el('p', { text: 'The scans were not co-registered before the comparison.' }),
      ...orderLines.filter((l) => !/^(Before|After) scan recorded /.test(l)).map((l) => el('p', { text: l, ...(c.surveyOrder?.status === 'reversed' && l.startsWith('Survey order:') ? { className: 'olv-review-bad' } : {}) })),
      ...(c.stableGround?.lines ?? []).map((l) => el('p', { text: l })),
      ...(c.verticalCorrection?.lines ?? []).map((l) => el('p', { text: l })),
      ...c.notes.map((n) => el('p', { className: 'olv-review-basis', text: n })),
      failed.has(c.changeMap.path) ? null : el('figure', { className: 'olv-review-figure' }, [image(c.changeMap.path, 'Change map'), el('figcaption', { text: 'Change map, north up' })]),
      el('ul', { className: 'olv-review-legend' }, c.changeMap.legend.map((l) => {
        const sw = el('span', { className: 'olv-review-swatch' });
        sw.style.background = `rgba(${l.rgba[0]}, ${l.rgba[1]}, ${l.rgba[2]}, ${(l.rgba[3] ?? 255) / 255})`;
        return el('li', {}, [sw, l.label]);
      })),
      compareViews.length > 0 ? el('div', { className: 'olv-review-actions' }, compareViews) : null,
    );
  })();

  // Analysis records: text of past runs, with nothing to press.
  const findingTitle = new Map(m.findings.map((f) => [f.id, f.title]));
  const leftOut = o.formatOne ? el('p', { text: `An OLV that reads format 1 only cannot open this package. The format 1 copy leaves out: ${o.formatOne.omitted.join(', ')}.` }) : null;
  const analysis = !o.analysis || o.analysis.length === 0 ? null : section(
    'Analysis records (archived)',
    el('p', { text: 'They describe analyses run before the package was made. They are not recomputed from an open scan.' }),
    ...o.analysis.map(({ entry, record, problem }) => {
      const about = [
        `Scan: ${sourceName.get(entry.sourceId) ?? entry.sourceId}.`,
        ...(entry.findingId ? [`Finding: ${findingTitle.get(entry.findingId) ?? entry.findingId}.`] : []),
        ...(entry.viewId ? [`Saved view: ${viewOf.get(entry.viewId)?.title ?? entry.viewId}.`] : []),
      ];
      return el('div', { className: 'olv-review-source' }, [
        el('strong', { text: record ? ANALYSIS_KIND_LABEL[record.kind] : `${entry.kind} (${entry.id})` }),
        el('div', { className: 'olv-review-basis', text: about.join(' ') }),
        record
          ? el('ul', {}, analysisRecordLines(record).map((l) => el('li', { text: l })))
          : el('p', { className: 'olv-review-bad', text: `Not shown. ${problem}` }),
      ]);
    }),
    m.replay ? null : leftOut,
  );

  // Terrain replay: three facts, each on its own line.
  const replayOf = { terrain: { kind: 'idle' }, scan: { kind: 'idle' } } as Record<ReplayCheckName, ReplayStatus>;
  const replayRow = (check: ReplayCheckName): { line: HTMLElement; fields: HTMLElement } => {
    const line = el('p', { text: replayText(check, replayOf[check]) });
    line.setAttribute('role', 'status');
    const fields = el('ul', {});
    fields.hidden = true;
    return { line, fields };
  };
  const replayRows = { terrain: replayRow('terrain'), scan: replayRow('scan') };
  const replayBad = m.replay ? [m.replay.receipt, m.replay.xyz, m.replay.classes, m.replay.inside].filter((p) => failed.has(p)) : [];
  const recompute = button('Compute the terrain again', 'Build the terrain from the included points and compare it with the receipt', () => o.replay?.run('terrain'));
  recompute.disabled = replayBad.length > 0;
  const checkScan = button('Check against the open scan', 'Repeat the receipt on the scan that is open and compare the two', () => o.replay?.run('scan'));
  checkScan.disabled = m.replay !== undefined && failed.has(m.replay.receipt);
  const stopReplay = button('Cancel', 'Stop the check that is running', () => o.replay?.cancel());
  stopReplay.hidden = true;
  const replay = !m.replay || !o.replay ? null : section(
    'Terrain replay',
    el('p', { className: 'olv-review-basis', text: `${m.replay.rows.toLocaleString('en-US')} points and the receipt of an area of ${sourceName.get(m.replay.sourceId) ?? m.replay.sourceId}. The report in the package stays as it is.` }),
    el('p', { ...(replayBad.length > 0 ? { className: 'olv-review-bad' } : {}), text: replayBad.length === 0 ? 'Files: the replay files match the package.' : `Files: ${replayBad.join(', ')} ${replayBad.length === 1 ? 'does' : 'do'} not match the package, so the terrain is not computed.` }),
    replayRows.terrain.line, replayRows.terrain.fields,
    replayRows.scan.line, replayRows.scan.fields,
    el('div', { className: 'olv-review-actions' }, [recompute, checkScan, stopReplay]),
    el('p', { className: 'olv-review-basis', text: 'A match does not show who made the package.' }),
    leftOut,
  );

  const contents = o.mode !== 'preview' ? null : section(
    'In this package',
    el('ul', {}, packageContentLines(m, o.sessionHolds).map((l) => el('li', { text: l }))),
    el('p', { text: SHARING_CAUTION }),
  );

  const close = button('Close', 'Close the review panel; the package is not changed', () => o.onClose(), 'olv-modal-btn olv-modal-cancel');
  const footer = el('div', { className: 'olv-review-foot' }, [
    ...(o.download ? [button('Download package', 'Save the package as shown here', () => o.download?.(), 'olv-modal-btn olv-modal-cta')] : []),
    ...(o.formatOne ? [button('Download format 1 copy', `Save a copy without ${m.replay ? 'the analysis records and replay inputs' : 'the analysis records'}, for an OLV that reads format 1 only`, () => o.formatOne?.download(), 'olv-modal-btn olv-modal-cancel')] : []),
    close,
  ]);

  const element = el('aside', { className: 'olv-review-panel', ariaLabel: `Review package: ${m.title}` }, [
    el('div', { className: 'olv-review-body' }, [header, contents, integrity, docs, scans, findings, comparison, analysis, replay].filter((k): k is HTMLElement => k !== null)),
    footer,
  ]);

  const refresh = (): void => {
    for (const s of m.sources) {
      const row = sourceRows.get(s.id)!;
      const st = status.get(s.id)!;
      row.status.textContent = statusLine(s, st, o.mode === 'preview', o.unsavedCopies?.get(s.id));
      row.status.classList.toggle('olv-review-bad', st.kind === 'different' || st.kind === 'failed');
      for (const b of row.actions.querySelectorAll('button')) (b as HTMLButtonElement).disabled = st.kind === 'checking' || st.kind === 'opening';
    }
    restoreBtn.disabled = restore === 'restoring';
    restoreBtn.textContent = restore === 'restored' ? 'Restore findings again' : 'Restore findings';
    for (const r of findingRows) {
      const st = r.f.sourceId ? status.get(r.f.sourceId) : undefined;
      let reason = '';
      if (restore !== 'restored') reason = 'Opens after Restore findings.';
      else if (st?.kind === 'different') reason = 'Its scan does not match the package, so the view is not opened.';
      if (r.open) r.open.disabled = reason !== '';
      const note = st?.kind === 'unchecked' ? 'Its scan was opened without a hash check.' : '';
      r.why.textContent = r.open ? reason || note : note;
      r.why.hidden = r.why.textContent === '';
    }
    for (const b of compareViews) b.disabled = restore !== 'restored';
  };
  refresh();

  return {
    element,
    setSource(id, st) {
      if (!status.has(id)) return;
      status.set(id, st);
      refresh();
    },
    setRestore(state, note) {
      restore = state;
      restoreNote.textContent = note ?? '';
      restoreNote.hidden = !note;
      refresh();
    },
    setReplay(check, st) {
      replayOf[check] = st;
      const started = document.activeElement === recompute || document.activeElement === checkScan;
      const { line, fields } = replayRows[check];
      line.textContent = replayText(check, st);
      line.classList.toggle('olv-review-bad', st.kind === 'different' || st.kind === 'stopped');
      const lines = [...(st.kind === 'different' ? st.fields : []), ...(st.kind === 'same' || st.kind === 'different' ? st.notChecked.lines : [])];
      fields.hidden = lines.length === 0;
      fields.replaceChildren(...lines.map((text) => el('li', { text })));
      const hadFocus = document.activeElement === stopReplay;
      const running = replayOf.terrain.kind === 'running' || replayOf.scan.kind === 'running';
      recompute.disabled = running || replayBad.length > 0;
      checkScan.disabled = running || (m.replay !== undefined && failed.has(m.replay.receipt));
      stopReplay.hidden = !running;
      // A disabled or hidden button loses the keyboard's place.
      if (running && started) stopReplay.focus();
      if (!running && hadFocus) (check === 'terrain' ? recompute : checkScan).focus();
    },
    dispose() {
      for (const u of urls) URL.revokeObjectURL(u);
      urls.length = 0;
      element.remove();
    },
  };
}
