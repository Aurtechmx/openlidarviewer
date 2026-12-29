/**
 * reviewPackageDialog.ts: the author's choices for a review package.
 *
 * Title and project details, which findings to include and the saved view
 * each one opens, and which files go in. Scan files, and saved views that no
 * ticked finding opens, are left out unless the author ticks them. The job
 * details and the flight path of the session go in unless they are unticked.
 */
import { el } from './dom';
import { openModal } from './Modal';
import { savedViewLabels, type FindingViewChoice } from '../review/packageViews';
import { alsoHolds, fileSize, listed, positionsText, type SessionHoldings } from '../review/packageContents';
import { IMAGE_LAYER_PACKAGE_MAX_BYTES } from '../review/assemblePackage';
import { REVIEW_TITLE_FIELD_MAX, reviewSelectionProblem } from '../review/packageManifest';

export interface DialogFinding {
  readonly id: string;
  readonly title: string;
  /** Whether the annotation recorded its own camera. */
  readonly hasCamera: boolean;
  readonly hasNote?: boolean;
  readonly attachments?: { readonly count: number; readonly bytes: number };
  /** Present on a finding saved from a terrain inspection. */
  readonly terrainRecord?: DialogTerrainRecord;
}

/** The terrain data of a finding, as a record the package can hold. */
export interface DialogTerrainRecord {
  /** Why it cannot be included, or null when it can. */
  readonly unavailable: string | null;
  /** The lines the recipient reads, or why that record cannot be packaged. */
  readonly lines: () => readonly string[] | { readonly refused: string };
}

/** The checkpoint comparison made last, as a record the package can hold. */
export interface DialogCheckpointSummary {
  /** Why it cannot be included, or null when it can. */
  readonly unavailable: string | null;
  /** Stratum names from the checkpoint file. */
  readonly strata: readonly string[];
  /** The lines the recipient reads, with the stratum names or neutral ones, or why that record cannot be packaged. */
  readonly lines: (stratumNames: boolean) => readonly string[] | { readonly refused: string };
}

/** The last complete zone summary, as a record the package can hold. */
export interface DialogZoneSummary {
  /** The boundary's name. It is not part of the record. */
  readonly name: string;
  /** Why it cannot be included, or null when it can. */
  readonly unavailable: string | null;
  /** The lines the recipient reads, or why the record cannot be packaged. */
  readonly lines: () => readonly string[] | { readonly refused: string };
}

/** The points and receipt of the area terrain on screen, which let the recipient compute it again. */
export interface DialogReplayInputs {
  /** Why they cannot be included, or null when they can. */
  readonly unavailable: string | null;
  readonly rows: number;
  readonly bytes: number;
  /** What they disclose. */
  readonly lines: readonly string[];
  /** Reads the points again. Resolves when the read has ended, with the points or without. */
  readonly read: (signal: AbortSignal) => Promise<void>;
}

export interface DialogScan {
  readonly name: string;
  readonly bytes: number | null;
  /** Why the scan cannot be included, and what the recipient opens when the package cannot confirm its data; null when it can be included. */
  readonly unavailable: string | null;
  /** What the author has to know of the scan, whether it can be included or not. */
  readonly note?: string;
}

/** One scan of the held comparison, as the date note describes it. */
export interface DialogEpoch {
  readonly name: string;
  readonly fileCreated?: string;
  readonly recorded?: { readonly days: string; readonly loadedOnly: boolean };
}

export interface ReviewPackageDialogInput {
  readonly title: string;
  readonly findings: readonly DialogFinding[];
  readonly viewNames: readonly string[];
  readonly scans: readonly DialogScan[];
  /** What the session holds beyond what every session does. */
  readonly sessionHolds?: SessionHoldings;
  /** One sentence for each thing the session could not hold; absent when there is none. */
  readonly sessionLeftOut?: readonly string[];
  /**
   * The held comparison's two scans, with the file-creation date each header
   * records and the days the comparison read from the GPS time of its points;
   * absent when none is held.
   */
  readonly comparison?: { readonly before: DialogEpoch; readonly after: DialogEpoch };
  /** The image layers held, bottom first; absent when none is open. */
  readonly imageLayers?: ReadonlyArray<{ readonly name: string; readonly bytes: number }>;
  /** Absent when no checkpoint comparison is held for the terrain on screen. */
  readonly checkpointSummary?: DialogCheckpointSummary;
  /** Absent when no complete zone summary is held for the terrain on screen. */
  readonly zoneSummary?: DialogZoneSummary;
  /** Absent when the terrain on screen is not of an analysed area. */
  readonly replayInputs?: DialogReplayInputs;
  /** Names of the image layers opened from a web address, which are left out; absent when there is none. */
  readonly remoteImages?: readonly string[];
}

export interface ReviewPackageChoices {
  readonly title: string;
  readonly project: Readonly<Record<string, string>>;
  readonly findings: ReadonlyArray<{ readonly id: string; readonly choice: FindingViewChoice; readonly terrainRecord?: true }>;
  readonly includeReport: boolean;
  readonly includeOverview: boolean;
  readonly includeScans: boolean;
  /** Keep the saved views that no ticked finding opens. */
  readonly includeOtherViews: boolean;
  /** True when the author unticked the job details. */
  readonly leaveOutJobDetails?: true;
  /** True when the author unticked the flight path. */
  readonly leaveOutFlightPath?: true;
  readonly includeComparison: boolean;
  readonly includeImageLayer: boolean;
  /** Present when the author ticked the checkpoint summary. */
  readonly checkpointSummary?: { readonly stratumNames: boolean };
  /** True when the author ticked the zone summary. */
  readonly zoneSummary?: true;
  /** True when the author ticked the terrain replay inputs. */
  readonly replayInputs?: true;
  /** Acquisition dates the author gave (YYYY-MM-DD), or null. */
  readonly acquired: { readonly before: string | null; readonly after: string | null };
}

const SNAPSHOT = '\u0000snapshot';

/** What every packaged session carries besides findings and saved views. */
export const PACKAGED_SESSION_NOTE = 'The saved session is included: all measurements, layer and scan file names, and the camera and display settings.';

export const ATTACHMENTS_NOTE = 'Attachments are copied unchanged. A photo keeps the data the camera stored in it, such as its GPS position and time.';

/** The same, for a session that left something out. */
const PARTIAL_SESSION_NOTE = PACKAGED_SESSION_NOTE.replace('all measurements', 'its measurements');

const REPORT_NOTE = 'The scan report lists every annotation on the active scan with its note, ticked or not. Untick it to leave them out.';

/** What the package carries about one ticked finding. */
function carries(f: DialogFinding): string {
  const a = f.attachments;
  const parts = ['its position', 'its dates', ...(f.hasNote ? ['its note'] : [])];
  if (a && a.count > 0) parts.push(`${a.count} ${a.count === 1 ? 'attachment' : 'attachments'} (${fileSize(a.bytes)})`);
  return `Carries ${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}.`;
}

function textField(label: string, value: string, placeholder = ''): { row: HTMLElement; input: HTMLInputElement } {
  const input = el('input', { type: 'text', ariaLabel: label });
  input.value = value;
  input.placeholder = placeholder;
  input.maxLength = REVIEW_TITLE_FIELD_MAX;
  return { row: el('label', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), input]), input };
}

/** Stratum names the checkbox lists before it counts the rest. */
const NAMES_SHOWN = 10;

function check(label: string, checked: boolean, title: string): { row: HTMLElement; box: HTMLInputElement; text: HTMLElement } {
  const box = el('input', { type: 'checkbox', ariaLabel: label });
  box.checked = checked;
  const text = el('span', { text: label });
  return { row: el('label', { className: 'olv-review-dialog-check', title }, [box, text]), box, text };
}

/** The checkbox for a finding's terrain record, with the lines it adds once ticked. It needs its finding ticked. */
function terrainRecordRow(f: DialogFinding, finding: HTMLInputElement): { nodes: HTMLElement[]; wanted: () => boolean } {
  const t = f.terrainRecord;
  if (!t) return { nodes: [], wanted: () => false };
  const c = check('Include the terrain record', false, 'Counts, grid position and method of the group of terrain cells this finding was saved from');
  c.box.setAttribute('aria-label', `Include the terrain record of ${f.title}`);
  const status = el('div', { className: 'olv-review-dialog-note' });
  status.setAttribute('role', 'status');
  const holds = el('div', { ariaLabel: `What the terrain record of ${f.title} holds` });
  holds.setAttribute('role', 'region');
  const wanted = (): boolean => c.box.checked && !c.box.disabled;
  const statusText = (refused: string | null): string => {
    if (t.unavailable !== null) return `Terrain record: ${t.unavailable}`;
    if (!finding.checked) return 'Terrain record: tick the finding to include it.';
    return refused === null ? '' : `The terrain record is not included. ${refused}`;
  };
  const update = (): void => {
    c.box.disabled = t.unavailable !== null || !finding.checked;
    const lines = wanted() ? t.lines() : [];
    const refused = 'refused' in lines ? lines.refused : null;
    // It is unticked and stays enabled, so it keeps the focus and can be tried again.
    if (refused !== null) c.box.checked = false;
    status.textContent = statusText(refused);
    holds.hidden = !wanted();
    holds.replaceChildren(...('refused' in lines ? [] : lines).map((text) => el('div', { className: 'olv-review-dialog-note', text })));
  };
  c.box.addEventListener('change', update);
  finding.addEventListener('change', update);
  update();
  return { nodes: [c.row, status, holds], wanted };
}

export function openReviewPackageDialog(d: ReviewPackageDialogInput): Promise<ReviewPackageChoices | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (v: ReviewPackageChoices | null): void => {
      if (settled) return;
      settled = true;
      resolve(v);
    };
    const title = textField('Title', d.title);
    const project = textField('Project', '', 'Optional');
    const author = textField('Prepared by', '', 'Optional');

    // An option's value is the view's place in the list, because two views can have one name.
    const viewLabels = savedViewLabels(d.viewNames);
    const rows = d.findings.map((f) => {
      const box = el('input', { type: 'checkbox', ariaLabel: `Include ${f.title}` });
      box.checked = true;
      const select = el('select', { className: 'olv-modal-input', ariaLabel: `Saved view for ${f.title}` });
      const snap = el('option', { text: f.hasCamera ? 'Its own camera, current display' : 'Current camera and display' });
      snap.value = SNAPSHOT;
      select.append(snap, ...viewLabels.map((text, i) => {
        const o = el('option', { text });
        o.value = String(i);
        return o;
      }));
      select.value = !f.hasCamera && d.viewNames.length > 0 ? '0' : SNAPSHOT;
      const terrain = terrainRecordRow(f, box);
      return {
        f,
        box,
        select,
        terrain,
        row: el('div', { className: 'olv-review-dialog-finding' }, [
          el('label', { className: 'olv-review-dialog-check', title: f.title }, [box, el('span', { text: f.title })]),
          el('div', { className: 'olv-review-dialog-note', text: carries(f) }),
          select,
          ...terrain.nodes,
        ]),
      };
    });

    const otherViews = check('Include the other saved views', false, 'Saved views that no ticked finding opens. They are left out unless this is ticked.');
    let otherCount = 0;
    const updateOtherViews = (): void => {
      const chosen = new Set(rows.filter((r) => r.box.checked && r.select.value !== SNAPSHOT).map((r) => r.select.value));
      otherCount = d.viewNames.length - chosen.size;
      const label = `Include the other saved views (${otherCount})`;
      otherViews.text.textContent = label;
      otherViews.box.setAttribute('aria-label', label);
      otherViews.row.hidden = otherCount === 0;
    };
    for (const r of rows) {
      r.box.addEventListener('change', updateOtherViews);
      r.select.addEventListener('change', updateOtherViews);
    }
    updateOtherViews();

    const holds = d.sessionHolds;
    const job = check(`Job details (${listed(holds?.jobDetails ?? [])})`, true, 'The job written for profile drawings. Unticked, the package leaves it out.');
    job.row.hidden = !holds || holds.jobDetails.length === 0;
    const path = check(`Flight path (${holds?.flightPath ? `${holds.flightPath.name}, ${positionsText(holds.flightPath.positionCount)}` : 'none'})`, true, 'The file name and positions of the path shown over the scan. Unticked, the session and the picture leave it out.');
    path.row.hidden = !holds?.flightPath;
    const sessionNote = el('div', { className: 'olv-review-dialog-note' });
    const updateSession = (): void => {
      sessionNote.textContent = (d.sessionLeftOut?.length ? PARTIAL_SESSION_NOTE : PACKAGED_SESSION_NOTE) + alsoHolds(holds && { ...holds, ...(job.box.checked ? {} : { jobDetails: [] }), ...(path.box.checked ? {} : { flightPath: null }) });
    };
    job.box.addEventListener('change', updateSession);
    path.box.addEventListener('change', updateSession);
    updateSession();

    const report = check('Scan report (PDF)', true, 'The scan report, readable before the scan is opened');
    const reportNote = el('div', { className: 'olv-review-dialog-note', text: REPORT_NOTE });
    const updateReportNote = (): void => { reportNote.hidden = !report.box.checked || rows.every((r) => r.box.checked); };
    for (const b of [report.box, ...rows.map((r) => r.box)]) b.addEventListener('change', updateReportNote);
    updateReportNote();
    const overview = check('Picture of the current view', true, 'A JPEG of the view as it is now');
    const included = d.scans.filter((s) => s.unavailable === null);
    const total = included.reduce((n, s) => n + (s.bytes ?? 0), 0);
    const scans = check(
      included.length === 0 ? 'Scan files (none can be included)' : `Scan files (${included.length}, ${fileSize(total)})`,
      false,
      included.length === 0 ? 'No open scan can be included in the package' : 'Without these files the recipient needs their own copies, which are checked against the package',
    );
    scans.box.disabled = included.length === 0;
    const heldImages = d.imageLayers ?? [];
    const images = heldImages.filter((i) => i.bytes <= IMAGE_LAYER_PACKAGE_MAX_BYTES);
    const imageBytes = fileSize(images.reduce((n, i) => n + i.bytes, 0));
    const imageLabel = images.length === 1 ? `Image layer (${images[0]!.name}, ${imageBytes})` : `Image layers (${images.length}, ${imageBytes})`;
    const image = check(
      images.length === 0 ? 'Image layers (none can be included)' : imageLabel,
      false,
      'The GeoTIFFs shown under the scan, drawn again in the same order for the recipient once the scan opens',
    );
    image.row.hidden = heldImages.length === 0;
    image.box.disabled = images.length === 0;
    const largeImageNotes = heldImages.filter((i) => !images.includes(i)).map((i) =>
      el('div', { className: 'olv-review-dialog-note', text: `${i.name}: not included, because it is over 512 MiB.` }));
    const remoteNotes = (d.remoteImages ?? []).map((name) =>
      el('div', { className: 'olv-review-dialog-note', text: `${name}: not included, because it was opened from a web address. The picture of the current view shows it where it is in view.` }));
    const hasComparison = d.comparison !== undefined;
    const comparison = check('Two-scan comparison', hasComparison, 'The comparison result held in the Compare section');
    comparison.row.hidden = !hasComparison;
    const dateNote = (e: DialogEpoch | undefined): string =>
      e?.recorded
        ? `${e.name}: recorded ${e.recorded.days} UTC, from the GPS time of ${e.recorded.loadedOnly ? 'the loaded points' : 'its points'}. The package states this with the comparison.`
        : e?.fileCreated
          ? `${e.name}: file created ${e.fileCreated}, which is not the acquisition date.`
          : e
            ? `${e.name}: optional.`
            : 'Optional.';
    const dateField = (label: string, e: DialogEpoch | undefined) => {
      const input = el('input', { type: 'date', ariaLabel: label });
      const row = el('label', { className: 'olv-review-dialog-field' }, [
        el('span', { text: label }),
        input,
        el('span', { className: 'olv-review-dialog-note', text: dateNote(e) }),
      ]);
      row.hidden = !hasComparison;
      return { row, input };
    };
    const beforeDate = dateField('Before scan acquired', d.comparison?.before);
    const afterDate = dateField('After scan acquired', d.comparison?.after);
    const dateOf = (i: HTMLInputElement): string | null => (/^\d{4}-\d{2}-\d{2}$/.test(i.value) ? i.value : null);
    const cs = d.checkpointSummary;
    const checkpoints = check('Checkpoint summary', false, 'Counts, the share within the tolerance and the accuracy figures of the checkpoint comparison made last');
    checkpoints.row.hidden = cs === undefined;
    checkpoints.box.disabled = cs?.unavailable !== null;
    const names = cs?.strata ?? [];
    const more = names.length - NAMES_SHOWN;
    const others = more > 0 ? ` and ${more.toLocaleString('en-US')} more` : '';
    const strata = check(`Include stratum names (${names.slice(0, NAMES_SHOWN).join(', ')}${others})`, false, 'Without this they are written as stratum-1, stratum-2 and so on');
    strata.row.hidden = names.length === 0;
    const checkpointLines = el('div', {});
    const checkpointHolds = el('div', { ariaLabel: 'What the checkpoint summary holds' }, [strata.row, checkpointLines]);
    checkpointHolds.setAttribute('role', 'region');
    checkpointHolds.hidden = true;
    const wantsCheckpoints = (): boolean => checkpoints.box.checked && !checkpoints.box.disabled;
    // A box that cannot be ticked is unticked and stays enabled, so it keeps the focus and can be tried again.
    const checkpointStatus = el('div', { className: 'olv-review-dialog-note' });
    checkpointStatus.setAttribute('role', 'status');
    const updateCheckpoints = (): void => {
      let refusal = '';
      let lines = cs && wantsCheckpoints() ? cs.lines(strata.box.checked) : [];
      if ('refused' in lines && strata.box.checked) {
        strata.box.checked = false;
        refusal = `The stratum names are not included. ${lines.refused}`;
        lines = cs!.lines(false);
      }
      if ('refused' in lines) {
        checkpoints.box.checked = false;
        refusal = `The checkpoint summary is not included. ${lines.refused}`;
        lines = [];
      }
      checkpointStatus.textContent = refusal;
      checkpointHolds.hidden = !wantsCheckpoints();
      checkpointLines.replaceChildren(...(wantsCheckpoints()
        ? [
            ...lines,
            'It holds no checkpoint file, checkpoint IDs or coordinates.',
          ].map((text) => el('div', { className: 'olv-review-dialog-note', text }))
        : []));
    };
    checkpoints.box.addEventListener('change', updateCheckpoints);
    strata.box.addEventListener('change', updateCheckpoints);
    const zs = d.zoneSummary;
    const zone = check(`Zone summary${zs ? ` (${zs.name})` : ''}`, false, 'Cell counts and heights of the last complete boundary analysis');
    zone.row.hidden = zs === undefined;
    zone.box.disabled = !zs || zs.unavailable !== null;
    const wantsZone = (): boolean => zone.box.checked && !zone.box.disabled;
    const zoneHolds = el('div', { ariaLabel: 'What the zone summary holds' });
    zoneHolds.setAttribute('role', 'region');
    zoneHolds.hidden = true;
    const zoneStatus = el('div', { className: 'olv-review-dialog-note' });
    zoneStatus.setAttribute('role', 'status');
    zone.box.addEventListener('change', () => {
      const lines = zs && wantsZone() ? zs.lines() : [];
      const refused = 'refused' in lines;
      if (refused) zone.box.checked = false;
      zoneStatus.textContent = refused ? `The zone summary is not included. ${lines.refused}` : '';
      zoneHolds.hidden = !wantsZone();
      zoneHolds.replaceChildren(...(refused || !wantsZone() ? [] : [...lines, 'It holds no boundary file, boundary name or coordinates.'])
        .map((text) => el('div', { className: 'olv-review-dialog-note', text })));
    });
    const ri = d.replayInputs;
    const replay = check(`Terrain replay inputs${ri ? ` (${ri.rows.toLocaleString('en-US')} points, ${fileSize(ri.bytes)})` : ''}`, false, 'The points and receipt of the analysed area, so the recipient can compute its terrain again without the scan');
    replay.row.hidden = ri === undefined;
    replay.box.disabled = !ri || ri.unavailable !== null;
    const wantsReplay = (): boolean => replay.box.checked && !replay.box.disabled;
    const replayHolds = el('div', { ariaLabel: 'What the terrain replay inputs disclose' }, (ri?.lines ?? []).map((text) => el('div', { className: 'olv-review-dialog-note', text })));
    replayHolds.setAttribute('role', 'region');
    replayHolds.hidden = true;
    replay.box.addEventListener('change', () => { replayHolds.hidden = !wantsReplay(); });
    const scanNotes = d.scans
      .filter((s) => s.unavailable !== null)
      .map((s) => el('div', { className: 'olv-review-dialog-note', text: `${s.name}: ${s.unavailable}` }));
    scanNotes.push(...d.scans.flatMap((s) => (s.note ? [el('div', { className: 'olv-review-dialog-note', text: s.note })] : [])));

    const create = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Create package', title: 'Build the package and preview it' });
    const cancel = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Cancel', title: 'Close without creating a package' });
    const stop = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Stop reading', title: 'Stop the read and go back to the choices' });
    const actions = el('div', { className: 'olv-modal-actions' }, [cancel, create]);
    const readStatus = el('div', { className: 'olv-review-dialog-note' });
    readStatus.setAttribute('role', 'status');
    let reading: AbortController | null = null;
    const body = el('div', { className: 'olv-review-dialog' }, [
      title.row,
      project.row,
      author.row,
      el('h3', { text: d.findings.length > 0 ? 'Findings' : 'Findings (none in this session)' }),
      ...(d.findings.some((f) => (f.attachments?.count ?? 0) > 0) ? [el('div', { className: 'olv-review-dialog-note', text: ATTACHMENTS_NOTE })] : []),
      ...rows.map((r) => r.row),
      el('h3', { text: 'Files' }),
      sessionNote,
      ...(d.sessionLeftOut ?? []).map((text) => el('div', { className: 'olv-review-dialog-note', text })),
      job.row,
      path.row,
      otherViews.row,
      report.row,
      reportNote,
      overview.row,
      scans.row,
      ...scanNotes,
      image.row,
      ...largeImageNotes,
      ...remoteNotes,
      comparison.row,
      beforeDate.row,
      afterDate.row,
      checkpoints.row,
      ...(cs?.unavailable ? [el('div', { className: 'olv-review-dialog-note', text: `Checkpoint summary: ${cs.unavailable}` })] : []),
      checkpointStatus,
      checkpointHolds,
      zone.row,
      ...(zs?.unavailable ? [el('div', { className: 'olv-review-dialog-note', text: `Zone summary: ${zs.unavailable}` })] : []),
      zoneStatus,
      zoneHolds,
      replay.row,
      ...(ri?.unavailable ? [el('div', { className: 'olv-review-dialog-note', text: `Terrain replay inputs: ${ri.unavailable}` })] : []),
      replayHolds,
      el('div', { className: 'olv-review-dialog-note', text: 'Anyone who has the package can read all of it. Check the notes, file names, attachments and pictures for anything private.' }),
    ]);
    // A change of the choices can settle what the last press reported.
    body.addEventListener('change', () => { if (!reading) readStatus.textContent = ''; });
    const handle = openModal({
      title: 'Create review package',
      body,
      footer: el('div', {}, [readStatus, actions]),
      onClose: () => {
        reading?.abort();
        done(null);
      },
    });
    cancel.addEventListener('click', () => handle.close());
    /** The choices are closed to changes while the points are read. */
    const showReading = (on: boolean, status: string): void => {
      body.inert = on;
      create.disabled = on;
      actions.replaceChildren(on ? stop : cancel, create);
      readStatus.textContent = status;
      (on ? stop : create).focus();
    };
    stop.addEventListener('click', () => {
      reading?.abort();
      reading = null;
      showReading(false, 'Reading was stopped. No package was made.');
    });
    create.addEventListener('click', () => {
      const t = title.input.value.trim();
      if (!t) {
        title.input.focus();
        return;
      }
      const details: Record<string, string> = {};
      if (project.input.value.trim()) details.Project = project.input.value.trim();
      if (author.input.value.trim()) details['Prepared by'] = author.input.value.trim();
      const selected = rows.filter((r) => r.box.checked);
      const choices: ReviewPackageChoices = {
        title: t,
        project: details,
        findings: selected.map((r) => ({ id: r.f.id, choice: r.select.value === SNAPSHOT ? { kind: 'snapshot' as const } : { kind: 'existing' as const, viewName: d.viewNames[Number(r.select.value)]!, viewIndex: Number(r.select.value) }, ...(r.terrain.wanted() ? { terrainRecord: true as const } : {}) })),
        includeReport: report.box.checked,
        includeOverview: overview.box.checked,
        includeScans: scans.box.checked && !scans.box.disabled,
        includeOtherViews: otherCount > 0 && otherViews.box.checked,
        ...(holds && holds.jobDetails.length > 0 && !job.box.checked ? { leaveOutJobDetails: true as const } : {}),
        ...(holds?.flightPath && !path.box.checked ? { leaveOutFlightPath: true as const } : {}),
        includeComparison: hasComparison && comparison.box.checked,
        includeImageLayer: images.length > 0 && image.box.checked,
        ...(wantsCheckpoints() ? { checkpointSummary: { stratumNames: strata.box.checked } } : {}),
        ...(wantsZone() ? { zoneSummary: true as const } : {}),
        ...(wantsReplay() ? { replayInputs: true as const } : {}),
        acquired: { before: dateOf(beforeDate.input), after: dateOf(afterDate.input) },
      };
      const records = choices.findings.filter((f) => f.terrainRecord).length + (choices.checkpointSummary ? 1 : 0) + (choices.zoneSummary ? 1 : 0);
      const problem = reviewSelectionProblem(selected.map((r) => r.f), records);
      if (problem) {
        readStatus.textContent = problem;
        return;
      }
      const finish = (): void => {
        done(choices);
        handle.close();
      };
      if (!ri || !choices.replayInputs) {
        finish();
        return;
      }
      const run = reading = new AbortController();
      showReading(true, `Reading the ${ri.rows.toLocaleString('en-US')} points from the scan again.`);
      void ri.read(run.signal).then(() => { if (reading === run && !run.signal.aborted) finish(); });
    });
  });
}
