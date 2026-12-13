/**
 * contourStudioWorkspace.ts
 *
 * The Contour Studio workspace shell (v0.5.9 spec §5.3, §6, §7). A DOM-builder
 * (same node-testable style as workflowCardRender / contourStudioLauncher) that
 * renders the focused post-analysis workflow in reading order: the purpose,
 * the main Export with the Claim line tied to the real launch state under it,
 * the other formats, the review and, folded last, the line generalization,
 * the settings summary and the evidence checks.
 *
 * It is driven by a `ContourStudioController`: clicking a purpose card dispatches
 * `set-purpose`, and the workspace re-renders its dynamic body from the new
 * state. The evidence claim shown in the ladder comes from the launch state, not
 * from anything minted here — the science stays stricter than the UI looks.
 *
 * SHELL SCOPE: this establishes the workflow surface + purpose selection +
 * evidence ladder + export bar. The review bar's live recommendation values
 * (grid, interval, support percentages) arrive with PR5, and functional exports
 * with PR9–PR11; those slots are labelled honestly here, not faked.
 */

import type { WorkspaceClaim } from '../export/workspaceClaim';
import type { ContourStudioController } from '../terrain/contourStudio/contourStudioController';
import type { ContourStudioState, ContourStudioPurpose } from '../terrain/contourStudio/contourStudioState';
import type { ContourGeneralizeMode } from '../terrain/contour/terrainAwareTolerance';
import type { ContourStudioLaunchState } from '../terrain/contourStudio/contourStudioLaunchState';
import type { ContourReviewSummary } from '../terrain/contourStudio/contourReviewSummary';
import {
  PURPOSE_META,
  type PurposeMeta,
} from '../terrain/contourStudio/contourStudioPurpose';
import { el } from './dom';
import { exportLanguageControl } from './exportLanguageControl';
import { CONTOUR_EXPORT_STATUS_CLASS, CONTOUR_STUDIO_ROOT_CLASS } from './contourExportNote';

/**
 * The export products Contour Studio can offer. Defined here (the lower module)
 * so the mount can re-export it without an import cycle. The host maps each to a
 * real, honesty-gated exporter.
 */
export type ContourStudioExportProduct =
  | 'pdf'
  | 'png'
  | 'geojson'
  | 'geojson-native'
  | 'dxf'
  | 'svg'
  | 'package'
  | 'deliverable'
  | 'report';

export interface ContourStudioWorkspaceOptions {
  readonly controller: ContourStudioController;
  readonly launch: ContourStudioLaunchState;
  /** The review-bar recommendations built from the analysis result (PR5). */
  readonly review?: ContourReviewSummary;
  /** The permit-minted claim; rendered verbatim on the ladder when present. */
  readonly claim?: WorkspaceClaim;
  /**
   * Fires when an export product is chosen; the host runs the real exporter. The
   * clicked button is passed so the host can show its busy state during export.
   */
  readonly onExport?: (product: ContourStudioExportProduct, btn: HTMLButtonElement) => void;
  /**
   * The host's one-line reason the exports are previews (the analysed basis,
   * georeferencing). Shown inside the Claim line, the one place the studio
   * states its limits. The host keeps the node and its text; each repaint
   * moves it back into place.
   */
  readonly claimNote?: HTMLElement;
  /** The host's DEM package options, placed with the DEM (ZIP) export they change. */
  readonly demOptions?: HTMLElement;
  /**
   * Products that cannot write a file for this result, with the reason. Each is
   * disabled with its reason as the tooltip, and the reasons show under the
   * exports.
   */
  readonly refusals?: ContourStudioRefusals;
  /**
   * Hands the host a call that repaints the exports with new refusals, for a
   * reason that changes after the mount (a scan shown, hidden or closed).
   */
  readonly bindRefusals?: (set: (refusals: ContourStudioRefusals) => void) => void;
}

/** Why a product cannot write a file for this result, by product. */
export type ContourStudioRefusals = Readonly<Partial<Record<ContourStudioExportProduct, string>>>;

/** Render the review bar (spec §7.1): one row per recommendation with its
 *  rationale exposed via the title attribute (no black-box values). The
 *  Evidence row is left out: the Claim line under the review states the same
 *  claim with its reasons. */
function renderReviewBar(review: ContourReviewSummary): HTMLElement {
  const wrap = el('div', { className: 'olv-cs-review' });
  wrap.append(el('div', { className: 'olv-cs-section-head', text: 'Review' }));
  const list = el('dl', { className: 'olv-cs-review-list' });
  for (const row of review.rows) {
    if (row.key === 'evidence') continue;
    const dt = el('dt', { className: `olv-cs-review-label is-${row.confidence}`, text: row.label });
    const dd = el('dd', { className: 'olv-cs-review-value', text: row.value });
    if (row.rationale.length > 0) dd.title = row.rationale.join(' ');
    list.append(dt, dd);
  }
  wrap.append(list);
  return wrap;
}

const PURPOSE_ORDER: readonly ContourStudioPurpose[] = [
  'engineering-plan',
  'survey-review',
  'terrain-research',
  'presentation-map',
  'custom',
];

/** Evidence-ladder rows, derived HONESTLY from the launch state. */
type LadderState = 'met' | 'warn' | 'blocked';
const LADDER_GLYPH: Record<LadderState, string> = { met: '✓', warn: '!', blocked: '✕' };

/** The six evidence checks (glyph rows). The overall claim is rendered
 *  separately as a statement line, so its sentence is never crushed into a
 *  status badge. */
function ladderRows(launch: ContourStudioLaunchState): ReadonlyArray<{ label: string; state: LadderState }> {
  const status = launch.status;
  const base: LadderState = status === 'unavailable' ? 'blocked' : 'met';
  let support: LadderState;
  if (status === 'available') {
    support = 'met';
  } else if (status === 'exploratory') {
    support = 'warn';
  } else {
    support = 'blocked';
  }
  const validation: LadderState = status === 'unavailable' ? 'blocked' : 'warn';
  // A run that drew no lines has no contours to check; the DEM still packages.
  const noLines = (status === 'exploratory' || status === 'available') && launch.noContourLines === true;
  const contours: LadderState = noLines ? 'blocked' : base;
  return [
    { label: 'Source', state: base },
    { label: 'Surface', state: base },
    { label: 'Support', state: support },
    { label: 'Validation', state: validation },
    { label: 'Contours', state: contours },
    { label: 'Package', state: base },
  ];
}

/** The overall evidence claim, shown as a statement line under the checks. */
function ladderClaim(launch: ContourStudioLaunchState, claim?: WorkspaceClaim): { text: string; state: LadderState } {
  if (claim) return { text: claim.label, state: claim.state };
  switch (launch.status) {
    case 'available':
      return { text: 'Supported (internal validation only)', state: 'met' };
    case 'exploratory':
      return { text: 'Exploratory', state: 'warn' };
    default:
      return { text: 'Blocked', state: 'blocked' };
  }
}

/** Ids for each studio's purpose picker and its description. */
let purposeSeq = 0;

/**
 * The purpose, one choice with its description under it. A purpose sets the
 * defaults of the deliverable's settings and never raises its claim.
 */
function renderPurpose(
  current: ContourStudioPurpose,
  onPick: (p: ContourStudioPurpose) => void,
): HTMLElement {
  const wrap = el('div', { className: 'olv-cs-purposes' });
  const id = `olv-cs-purpose-${++purposeSeq}`;
  const label = el('label', { className: 'olv-cs-section-head', text: 'Purpose' });
  label.setAttribute('for', id);
  const select = document.createElement('select');
  select.id = id;
  select.className = 'olv-cs-purpose-select';
  for (const p of PURPOSE_ORDER) {
    const meta: PurposeMeta = PURPOSE_META[p];
    const o = document.createElement('option');
    o.value = p;
    o.textContent = meta.label;
    if (p === current) o.selected = true;
    select.append(o);
  }
  select.value = current;
  const hint = el('p', { className: 'olv-cs-purpose-hint', text: PURPOSE_META[current].summary });
  hint.id = `${id}-hint`;
  select.setAttribute('aria-describedby', hint.id);
  select.addEventListener('change', () => onPick(select.value as ContourStudioPurpose));
  wrap.append(label, select, hint);
  return wrap;
}

const GENERALIZE_MODES: ReadonlyArray<{
  id: ContourGeneralizeMode;
  label: string;
  desc: string;
}> = [
  { id: 'uniform', label: 'Uniform', desc: 'One simplification strength for every contour.' },
  {
    id: 'terrain-aware',
    label: 'Terrain-aware',
    desc: 'Keeps interpolated, low-confidence and small closed forms sharper. Never simplifies a line harder than uniform.',
  },
];

/**
 * The Uniform / Terrain-aware generalization toggle, in the folded settings.
 * Only the generalized geometry reads it, so the note says so; a
 * survey (exact) export ignores it and stays stamped uniform.
 */
function renderGeneralizeMode(
  state: ContourStudioState,
  onPick: (mode: ContourGeneralizeMode) => void,
): HTMLElement {
  const wrap = el('div', { className: 'olv-cs-genmode' });
  wrap.append(el('div', { className: 'olv-cs-section-head', text: 'Generalization' }));
  const grid = el('div', { className: 'olv-cs-genmode-grid' });
  for (const m of GENERALIZE_MODES) {
    const on = state.surface.generalizeMode === m.id;
    const card = el('button', {
      className: `olv-cs-genmode-card${on ? ' is-active' : ''}`,
      title: m.desc,
      ariaLabel: `${m.label}. ${m.desc}`,
    });
    card.type = 'button';
    card.setAttribute('aria-pressed', on ? 'true' : 'false');
    card.append(el('span', { className: 'olv-cs-genmode-label', text: m.label }));
    card.addEventListener('click', () => onPick(m.id));
    grid.append(card);
  }
  wrap.append(grid);
  return wrap;
}

function renderSettingsSummary(state: ContourStudioState): HTMLElement {
  const wrap = el('div', { className: 'olv-cs-summary' });
  wrap.append(el('div', { className: 'olv-cs-section-head', text: 'This deliverable' }));
  let labelsValue: string;
  if (state.labels.enabled) {
    labelsValue = state.labels.indexOnly ? 'index only' : 'on';
  } else {
    labelsValue = 'off';
  }
  const rows: Array<[string, string]> = [
    ['Geometry', [state.contour.analytical ? 'analytical' : null, state.contour.cartographic ? 'cartographic' : null].filter(Boolean).join(' + ') || 'none'],
    ['Cartographic smoothing', state.surface.cartographicSmoothing ? 'on' : 'off'],
    ['Labels', labelsValue],
    ['Validation appendix', state.validation.appendixRequired ? 'required' : 'optional'],
    ['Exploratory output', state.deliverable.allowExploratory ? 'allowed' : 'not for this purpose'],
  ];
  const list = el('dl', { className: 'olv-cs-summary-list' });
  for (const [k, v] of rows) {
    list.append(el('dt', { text: k }));
    list.append(el('dd', { text: v }));
  }
  wrap.append(list);
  return wrap;
}

/** The six evidence checks, one glyph row each. They sit in the folded details. */
function renderChecks(launch: ContourStudioLaunchState): HTMLElement {
  const wrap = el('div', { className: 'olv-cs-ladder' });
  wrap.append(el('div', { className: 'olv-cs-section-head', text: 'Evidence checks' }));
  for (const row of ladderRows(launch)) {
    const r = el('div', { className: `olv-cs-ladder-row is-${row.state}` });
    r.append(el('span', { className: 'olv-cs-ladder-mark', text: LADDER_GLYPH[row.state] }));
    r.append(el('span', { className: 'olv-cs-ladder-label', text: row.label }));
    wrap.append(r);
  }
  return wrap;
}

/** Ids tying each claim's All caveats control to the lines it shows. */
let claimSeq = 0;

/**
 * The Claim line: what the exports may claim, why, and the host's reason they
 * are previews. It sits directly under the main Export button. A caveat that
 * restates the label, or the note when the note is shown, folds under All
 * caveats, so the claim reads in a few lines on a phone and keeps every line.
 */
function renderClaim(
  launch: ContourStudioLaunchState,
  claim: WorkspaceClaim | undefined,
  note: HTMLElement | undefined,
  fold: { readonly open: boolean; readonly onToggle: (open: boolean) => void },
): HTMLElement {
  const resolved = ladderClaim(launch, claim);
  const claimLine = el('div', { className: `olv-cs-ladder-claim is-${resolved.state}` });
  claimLine.append(el('span', { className: 'olv-cs-ladder-claim-label', text: 'Claim' }));
  claimLine.append(el('span', { className: 'olv-cs-ladder-claim-value', text: resolved.text }));
  // The permit's caveats; without a permit claim, the launch's own reasons.
  const why = claim ? claim.rationale : 'reasons' in launch ? launch.reasons : [];
  const noteShown = !!note && (note.textContent ?? '').trim() !== '';
  const restates = claim?.restates;
  const folded = why.filter((l) => !!restates && (restates.label.includes(l) || (noteShown && restates.note.includes(l))));
  let list: HTMLElement | null = null;
  if (folded.length > 0) {
    const id = `olv-cs-claim-folded-${++claimSeq}`;
    const more = el('button', { className: 'olv-cs-claim-more', text: 'All caveats', title: 'Show the caveats that repeat the claim or its note.' });
    more.type = 'button';
    more.setAttribute('aria-controls', id);
    more.setAttribute('aria-expanded', fold.open ? 'true' : 'false');
    const shown = el('div', { className: 'olv-cs-claim-folded' });
    shown.id = id;
    shown.hidden = !fold.open;
    for (const line of folded) shown.append(el('span', { className: 'olv-cs-ladder-claim-why', text: line }));
    more.addEventListener('click', () => {
      shown.hidden = !shown.hidden;
      more.setAttribute('aria-expanded', shown.hidden ? 'false' : 'true');
      fold.onToggle(!shown.hidden);
    });
    // On the label's row, so the folded claim takes no extra line.
    claimLine.append(more);
    list = shown;
  }
  for (const line of why) {
    if (!folded.includes(line)) claimLine.append(el('span', { className: 'olv-cs-ladder-claim-why', text: line }));
  }
  if (note) claimLine.append(note);
  if (list) claimLine.append(list);
  return claimLine;
}

/**
 * The line generalization, the settings this deliverable carries and the
 * evidence checks, folded under one line after the review. The Claim line
 * under Export already states the outcome; these are the detail behind it.
 */
function renderDetails(
  state: ContourStudioState,
  launch: ContourStudioLaunchState,
  open: boolean,
  onToggle: (open: boolean) => void,
  generalize: HTMLElement,
): HTMLElement {
  const details = el('details', { className: 'olv-cs-details' }) as HTMLDetailsElement;
  details.open = open;
  details.append(el('summary', { className: 'olv-cs-details-summary', text: 'Settings and evidence checks' }));
  details.append(generalize);
  details.append(renderSettingsSummary(state));
  details.append(renderChecks(launch));
  details.addEventListener('toggle', () => onToggle(details.open));
  return details;
}

/** One export button; the host runs the real, gated exporter behind it. */
function exportButton(
  id: ContourStudioExportProduct,
  label: string,
  title: string,
  blocked: boolean,
  onExport?: (product: ContourStudioExportProduct, btn: HTMLButtonElement) => void,
  primary = false,
  refusal?: string,
): HTMLButtonElement {
  const off = blocked || refusal != null;
  const b = el('button', { className: primary ? 'olv-cs-export-btn is-primary olv-cs-export-main' : 'olv-cs-export-btn', text: label, title: refusal ?? title });
  b.type = 'button';
  b.disabled = off;
  if (!off && onExport) b.addEventListener('click', () => onExport(id, b));
  return b;
}

/**
 * The export section (§7.4): one honesty-gated surface. The map sheet PDF
 * leads as the one main action, with the Claim line directly under it so the
 * claim is read before anything is saved. GeoJSON, DXF and the complete
 * package follow as one row; the rest (PNG, SVG, the DEM package and the
 * report) fold under one line that names them. A blocked launch disables
 * every product and says why: no polished deliverable is offered when the
 * surface cannot support one. `status` is the one note line under the
 * exports where the export adapter says why the last export wrote nothing.
 */
function renderExportBar(
  launch: ContourStudioLaunchState,
  claimLine: HTMLElement,
  status: HTMLElement,
  onExport?: (product: ContourStudioExportProduct, btn: HTMLButtonElement) => void,
  demOptions?: HTMLElement,
  more?: { readonly open: boolean; readonly onToggle: (open: boolean) => void },
  refusals: ContourStudioRefusals = {},
): HTMLElement {
  const wrap = el('div', { className: 'olv-cs-export' });
  wrap.append(el('div', { className: 'olv-cs-section-head', text: 'Export' }));
  const blocked = launch.status === 'unavailable';
  wrap.append(exportButton('pdf', 'Contour map sheet (PDF)', 'Open the map sheet: its settings beside the page as it will be saved.', blocked, onExport, true, refusals.pdf));
  wrap.append(claimLine);
  wrap.append(el('div', { className: 'olv-cs-export-sub', text: 'Other formats' }));
  const quick = el('div', { className: 'olv-cs-export-btns olv-cs-export-quick' });
  quick.setAttribute('role', 'group');
  quick.setAttribute('aria-label', 'Other formats');
  quick.append(
    exportButton('geojson', 'GeoJSON', 'Export the contour lines as GeoJSON.', blocked, onExport, false, refusals.geojson),
    exportButton('dxf', 'DXF', 'Export the contour lines as DXF.', blocked, onExport, false, refusals.dxf),
    exportButton('deliverable', 'Complete (ZIP)', 'Export the complete deliverable as one ZIP.', blocked, onExport, false, refusals.deliverable),
  );
  wrap.append(quick);
  // A disabled button's tooltip is easy to miss, so each reason is also a line.
  if (!blocked) {
    for (const why of new Set(Object.values(refusals))) {
      if (why) wrap.append(el('p', { className: 'olv-cs-export-note olv-cs-export-refusal', text: why }));
    }
  }
  const fold = el('details', { className: 'olv-cs-more' }) as HTMLDetailsElement;
  fold.open = more?.open ?? false;
  fold.append(el('summary', { className: 'olv-cs-details-summary', text: 'More: PNG, SVG, DEM (ZIP), report' }));
  // Each tooltip names the file it writes: the PNG and SVG are the contour
  // sheet, the DEM (ZIP) the raster package, the report its own PDF.
  const groups: ReadonlyArray<{
    label: string;
    items: ReadonlyArray<{ id: ContourStudioExportProduct; label: string; title: string }>;
  }> = [
    {
      label: 'Image',
      items: [
        { id: 'png', label: 'PNG', title: 'Export the contour sheet as a PNG image, in the sheet style last chosen.' },
        { id: 'svg', label: 'SVG', title: 'Export the contour sheet as an SVG drawing, in the sheet style last chosen.' },
      ],
    },
    {
      label: 'Package',
      items: [{ id: 'package', label: 'DEM (ZIP)', title: 'Export the DEM package as one ZIP: elevation grids of the bare ground (DTM), the top surface (DSM) and canopy height (CHM), with their metadata sheet.' }],
    },
    {
      label: 'Report',
      items: [{ id: 'report', label: 'Terrain report (PDF)', title: 'Export the terrain report as a PDF: assessment, coverage, hold-out checks and warnings.' }],
    },
  ];
  for (const g of groups) {
    const group = el('div', { className: 'olv-cs-export-group' });
    group.append(el('div', { className: 'olv-cs-export-group-label', text: g.label }));
    const btns = el('div', { className: 'olv-cs-export-btns' });
    btns.setAttribute('role', 'group');
    btns.setAttribute('aria-label', g.label);
    for (const it of g.items) {
      btns.append(exportButton(it.id, it.label, it.title, blocked, onExport, false, refusals[it.id]));
    }
    group.append(btns);
    // The DEM options change the DEM (ZIP), so they sit under its button.
    if (demOptions && g.items.some((it) => it.id === 'package')) group.append(demOptions);
    fold.append(group);
  }
  // The same session choice the Export tab shows beside Sheet style.
  fold.append(exportLanguageControl('The terrain report and the PDF in the complete package follow this language; the other files do not. Translations are drafts until reviewed.'));
  fold.addEventListener('toggle', () => more?.onToggle(fold.open));
  wrap.append(fold);
  wrap.append(status);
  if (blocked) {
    wrap.append(el('p', {
      className: 'olv-cs-export-note',
      text: 'Exports unlock once the blocking reasons above are resolved.',
    }));
  }
  return wrap;
}

/**
 * Build the workspace element. Re-renders its dynamic body when the controller
 * state changes (purpose switch). Returns the root element; the caller owns
 * mounting and, if needed, unsubscription via the returned element's lifetime.
 */
export function renderContourStudioWorkspace(
  opts: ContourStudioWorkspaceOptions,
): HTMLElement {
  const { controller, launch, review, onExport } = opts;
  const root = el('div', { className: CONTOUR_STUDIO_ROOT_CLASS });
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Contour Studio');

  const header = el('div', { className: 'olv-cs-header' });
  header.append(el('div', { className: 'olv-cs-title', text: 'Contour Studio' }));
  header.append(
    el('p', {
      className: 'olv-cs-subtitle',
      text: 'Create a contour deliverable from the analysed terrain surface. Validation limits stay visible in the export.',
    }),
  );
  root.append(header);

  const body = el('div', { className: 'olv-cs-body' });
  root.append(body);

  // Top to bottom: the purpose, Export with the claim under it, the other
  // formats, the review, then the detail behind the claim, folded. A fold
  // once opened stays open across a purpose change.
  let detailsOpen = false;
  let moreOpen = false;
  let caveatsOpen = false;
  // Why the last export wrote nothing. One node for this workspace, so a
  // purpose repaint keeps it; a new result mounts a new workspace without it.
  const status = el('p', { className: `olv-cs-export-note ${CONTOUR_EXPORT_STATUS_CLASS}` });
  status.hidden = true;
  let refusals = opts.refusals;
  const paint = (state: ContourStudioState): void => {
    // A purpose change repaints the body; keyboard focus stays on the picker.
    const picking = typeof document !== 'undefined' && (document.activeElement as Element | null)?.classList?.contains('olv-cs-purpose-select') === true;
    body.replaceChildren();
    const purpose = renderPurpose(state.purpose, (p) => controller.dispatch({ type: 'set-purpose', purpose: p }));
    body.append(purpose, renderExportBar(launch, renderClaim(launch, opts.claim, opts.claimNote, { open: caveatsOpen, onToggle: (open) => { caveatsOpen = open; } }), status, onExport, opts.demOptions, { open: moreOpen, onToggle: (open) => { moreOpen = open; } }, refusals));
    if (review) body.append(renderReviewBar(review));
    body.append(renderDetails(state, launch, detailsOpen, (open) => { detailsOpen = open; }, renderGeneralizeMode(state, (mode) =>
      controller.dispatch({ type: 'set-setting', path: 'surface.generalizeMode', value: mode }),
    )));
    if (picking) purpose.querySelector<HTMLSelectElement>('.olv-cs-purpose-select')?.focus();
  };

  paint(controller.getState());
  controller.subscribe(paint);
  opts.bindRefusals?.((next) => { refusals = next; paint(controller.getState()); });
  return root;
}
