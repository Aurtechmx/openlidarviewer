/**
 * reviewPackageDialog.ts: the author's choices for a review package.
 *
 * Title and project details, which findings to include and the saved view
 * each one opens, and which files go in. Scan files, and saved views that no
 * ticked finding opens, are left out unless the author ticks them.
 */
import { el } from './dom';
import { openModal } from './Modal';
import type { FindingViewChoice } from '../review/packageViews';

export interface DialogFinding {
  readonly id: string;
  readonly title: string;
  /** Whether the annotation recorded its own camera. */
  readonly hasCamera: boolean;
}

export interface DialogScan {
  readonly name: string;
  readonly bytes: number | null;
  /** Why the scan cannot be included, or null when it can. */
  readonly unavailable: string | null;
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
  /**
   * The held comparison's two scans, with the file-creation date each header
   * records and the days the comparison read from the GPS time of its points;
   * absent when none is held.
   */
  readonly comparison?: { readonly before: DialogEpoch; readonly after: DialogEpoch };
  /** The image layers held, bottom first; absent when none is open. */
  readonly imageLayers?: ReadonlyArray<{ readonly name: string; readonly bytes: number }>;
}

export interface ReviewPackageChoices {
  readonly title: string;
  readonly project: Readonly<Record<string, string>>;
  readonly findings: ReadonlyArray<{ readonly id: string; readonly choice: FindingViewChoice }>;
  readonly includeReport: boolean;
  readonly includeOverview: boolean;
  readonly includeScans: boolean;
  /** Keep the saved views that no ticked finding opens. */
  readonly includeOtherViews: boolean;
  readonly includeComparison: boolean;
  readonly includeImageLayer: boolean;
  /** Acquisition dates the author gave (YYYY-MM-DD), or null. */
  readonly acquired: { readonly before: string | null; readonly after: string | null };
}

const SNAPSHOT = '\u0000snapshot';

/** What the packaged session carries besides findings and saved views. */
export const PACKAGED_SESSION_NOTE = 'The saved session is included: all measurements, layer and scan file names, and the camera and display settings.';

/**
 * How many saved views no ticked finding opens. A name held by more than one
 * view opens the last of them, so each chosen name accounts for one view.
 */
export function otherSavedViewCount(viewNames: readonly string[], chosenNames: readonly string[]): number {
  const known = new Set(viewNames);
  return viewNames.length - new Set(chosenNames.filter((n) => known.has(n))).size;
}

function megabytes(bytes: number): string {
  if (bytes < 100 * 1024) return `${Math.max(1, Math.round(bytes / 1024)).toLocaleString('en-US')} KB`;
  return `${(bytes / (1024 * 1024)).toLocaleString('en-US', { maximumFractionDigits: 1 })} MB`;
}

function textField(label: string, value: string, placeholder = ''): { row: HTMLElement; input: HTMLInputElement } {
  const input = el('input', { type: 'text', ariaLabel: label });
  input.value = value;
  input.placeholder = placeholder;
  input.maxLength = 200;
  return { row: el('label', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), input]), input };
}

function check(label: string, checked: boolean, title: string): { row: HTMLElement; box: HTMLInputElement; text: HTMLElement } {
  const box = el('input', { type: 'checkbox', ariaLabel: label });
  box.checked = checked;
  const text = el('span', { text: label });
  return { row: el('label', { className: 'olv-review-dialog-check', title }, [box, text]), box, text };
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

    const rows = d.findings.map((f) => {
      const box = el('input', { type: 'checkbox', ariaLabel: `Include ${f.title}` });
      box.checked = true;
      const select = el('select', { className: 'olv-modal-input', ariaLabel: `Saved view for ${f.title}` });
      const snap = el('option', { text: f.hasCamera ? 'Its own camera, current display' : 'Current camera and display' });
      snap.value = SNAPSHOT;
      select.append(snap, ...d.viewNames.map((n) => {
        const o = el('option', { text: `Saved view: ${n}` });
        o.value = n;
        return o;
      }));
      select.value = !f.hasCamera && d.viewNames.length > 0 ? d.viewNames[0]! : SNAPSHOT;
      return {
        f,
        box,
        select,
        row: el('div', { className: 'olv-review-dialog-finding' }, [
          el('label', { className: 'olv-review-dialog-check', title: f.title }, [box, el('span', { text: f.title })]),
          select,
        ]),
      };
    });

    const otherViews = check('Include the other saved views', false, 'Saved views that no ticked finding opens. They are left out unless this is ticked.');
    let otherCount = 0;
    const updateOtherViews = (): void => {
      const chosen = rows.filter((r) => r.box.checked && r.select.value !== SNAPSHOT).map((r) => r.select.value);
      otherCount = otherSavedViewCount(d.viewNames, chosen);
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

    const report = check('Scan report (PDF)', true, 'The scan report, readable before the scan is opened');
    const overview = check('Picture of the current view', true, 'A JPEG of the view as it is now');
    const included = d.scans.filter((s) => s.unavailable === null);
    const total = included.reduce((n, s) => n + (s.bytes ?? 0), 0);
    const scans = check(
      included.length === 0 ? 'Scan files (none can be included)' : `Scan files (${included.length}, ${megabytes(total)})`,
      false,
      'Without scan files the recipient opens their own copy, which is checked against the package',
    );
    scans.box.disabled = included.length === 0;
    const images = d.imageLayers ?? [];
    const imageBytes = megabytes(images.reduce((n, i) => n + i.bytes, 0));
    const image = check(
      images.length === 1 ? `Image layer (${images[0]!.name}, ${imageBytes})` : `Image layers (${images.length}, ${imageBytes})`,
      false,
      'The GeoTIFFs shown under the scan, drawn again in the same order for the recipient once the scan opens',
    );
    image.row.hidden = images.length === 0;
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
    const scanNotes = d.scans
      .filter((s) => s.unavailable !== null)
      .map((s) => el('div', { className: 'olv-review-dialog-note', text: `${s.name}: ${s.unavailable}` }));

    const create = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Create package', title: 'Build the package and preview it' });
    const cancel = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Cancel', title: 'Close without creating a package' });
    const body = el('div', { className: 'olv-review-dialog' }, [
      title.row,
      project.row,
      author.row,
      el('h3', { text: d.findings.length > 0 ? 'Findings' : 'Findings (none in this session)' }),
      ...rows.map((r) => r.row),
      el('h3', { text: 'Files' }),
      el('div', { className: 'olv-review-dialog-note', text: PACKAGED_SESSION_NOTE }),
      otherViews.row,
      report.row,
      overview.row,
      scans.row,
      ...scanNotes,
      image.row,
      comparison.row,
      beforeDate.row,
      afterDate.row,
    ]);
    const handle = openModal({
      title: 'Create review package',
      body,
      footer: el('div', { className: 'olv-modal-actions' }, [cancel, create]),
      onClose: () => done(null),
    });
    cancel.addEventListener('click', () => handle.close());
    create.addEventListener('click', () => {
      const t = title.input.value.trim();
      if (!t) {
        title.input.focus();
        return;
      }
      const details: Record<string, string> = {};
      if (project.input.value.trim()) details.Project = project.input.value.trim();
      if (author.input.value.trim()) details['Prepared by'] = author.input.value.trim();
      done({
        title: t,
        project: details,
        findings: rows
          .filter((r) => r.box.checked)
          .map((r) => ({ id: r.f.id, choice: r.select.value === SNAPSHOT ? { kind: 'snapshot' as const } : { kind: 'existing' as const, viewName: r.select.value } })),
        includeReport: report.box.checked,
        includeOverview: overview.box.checked,
        includeScans: scans.box.checked && !scans.box.disabled,
        includeOtherViews: otherCount > 0 && otherViews.box.checked,
        includeComparison: hasComparison && comparison.box.checked,
        includeImageLayer: images.length > 0 && image.box.checked,
        acquired: { before: dateOf(beforeDate.input), after: dateOf(afterDate.input) },
      });
      handle.close();
    });
  });
}
