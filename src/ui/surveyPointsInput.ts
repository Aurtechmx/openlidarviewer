/**
 * surveyPointsInput.ts: the part of the checkpoint dialog that takes survey
 * points from a LandXML file.
 *
 * It reads the file, shows what the file declares about its frame, asks the
 * operator to confirm the frame, and lists the points so the operator can give
 * each one a role. Every point starts with no role, and no role is suggested
 * from a name or a description.
 */
import { el } from './dom';
import { createPagedRows } from './pagedRows';
import { sha256OfBytes } from '../io/heavy/sha256OfBytes';
import { CHECKPOINT_USAGES, type CheckpointUsage, type ReferenceUncertaintyMeaning } from '../validation/checkpointAccuracy';
import type { CheckpointRow } from '../validation/checkpointCsv';
import { USAGE_LABEL } from '../validation/checkpointReview';
import { landXmlSizeRefusal, readLandXml, type LandXmlSurvey } from '../validation/landXmlCheckpoints';
import {
  canHaveRole, confirmationRefusal, declaredFrame, declaredFrameRefusal, surveyCheckpointRows, SURVEY_UNIT_LABEL, SURVEY_UNITS,
  type DeclaredFrame, type SurveyConfirmation, type SurveyScanFrame, type SurveyUnit,
} from '../validation/landXmlFrame';
import { factLeftOut, type SurveySource } from '../validation/landXmlRecord';

export interface SurveyPointsOptions {
  readonly scan: SurveyScanFrame;
  /** What the scan does not state, shown with the declarations of the file. */
  readonly notes: readonly string[];
}

export interface SurveyPointsHost {
  /** Another file was chosen here, or none: anything read before is out of date. */
  readonly chosen: () => void;
  /** A role, a confirmation or the file changed. */
  readonly changed: () => void;
  readonly say: (text: string) => void;
}

export interface SurveyPointsInput {
  readonly file: HTMLInputElement;
  readonly cancel: HTMLButtonElement;
  /** What the file declares, the confirmation and the roles. Hidden until a file is read. */
  readonly element: HTMLElement;
  /** Points are loaded from a file. */
  loaded(): boolean;
  /** The file gives a standard error for at least one height. */
  hasUncertainty(): boolean;
  /** Why the points cannot be compared yet, or null. */
  refusal(): string | null;
  /** The points as checkpoints, and where they came from. Call only when {@link refusal} is null. */
  read(meaning: ReferenceUncertaintyMeaning): { readonly rows: CheckpointRow[]; readonly source: SurveySource };
  /** Drop the file and stop a read that has not ended. */
  clear(): void;
  /** Stop a read that has not ended and say so. */
  stop(): void;
}

interface Loaded {
  readonly survey: LandXmlSurvey;
  readonly declared: DeclaredFrame;
  readonly fileName: string;
  readonly fileSha256: string;
  readonly roles: Array<CheckpointUsage | null>;
  readonly ticked: Set<number>;
}

const n = (v: number): string => v.toLocaleString('en-US');
const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);

/** What the file calls a declared item, in words. An item with no entry is shown by its own name. */
const FACT_LABEL: Readonly<Record<string, string>> = {
  Units: 'Units', linearUnit: 'Unit of X and Y', elevationUnit: 'Unit of heights', epsgCode: 'EPSG code', name: 'Coordinate system', desc: 'Description',
  horizontalDatum: 'Horizontal datum', verticalDatum: 'Vertical datum', horizontalCoordinateSystemName: 'Horizontal system', verticalCoordinateSystemName: 'Vertical system', zoneNumber: 'Zone number', ogcWktCode: 'Definition', fileLocation: 'File location',
};

function select(label: string, title: string, options: ReadonlyArray<readonly [value: string, text: string]>, onChange: () => void): HTMLSelectElement {
  const s = el('select', { className: 'olv-modal-input', ariaLabel: label, title });
  for (const [value, text] of options) {
    const o = el('option', { text });
    o.value = value;
    s.append(o);
  }
  s.addEventListener('change', onChange);
  return s;
}

const labelled = (label: string, control: HTMLElement): HTMLElement => el('label', { className: 'olv-review-dialog-field' }, [el('span', { text: label }), control]);

function button(text: string, title: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', { className: 'olv-modal-btn olv-modal-cancel olv-modal-btn-small', text, title, type: 'button' });
  b.addEventListener('click', onClick);
  return b;
}

const live = <T extends HTMLElement>(node: T): T => {
  node.setAttribute('role', 'status');
  return node;
};

/** Make a change that can hide or disable `control`, and move the focus to `to` when the control had it. */
function movingFocus(control: HTMLElement, to: HTMLElement, change: () => void): void {
  const had = typeof document !== 'undefined' && document.activeElement === control;
  change();
  if (had) to.focus();
}

const ROLE_OPTIONS: ReadonlyArray<readonly [value: string, text: string]> = [['', 'No role'], ...CHECKPOINT_USAGES.map((u) => [u, USAGE_LABEL[u]] as const)];
const roleOf = (value: string): CheckpointUsage | null => (value === '' ? null : (value as CheckpointUsage));

export function createSurveyPointsInput(o: SurveyPointsOptions, host: SurveyPointsHost): SurveyPointsInput {
  const { scan } = o;
  let held: Loaded | null = null;
  let reading: AbortController | null = null;

  const file = el('input', { type: 'file', ariaLabel: 'Survey points file', title: 'A LandXML 1.2 file with CgPoints' });
  file.accept = '.xml,.landxml,application/xml,text/xml';
  const cancel = button('Cancel reading', 'Stop reading the survey points', () => { stop(); });
  cancel.hidden = true;

  // The frame.
  const facts = el('ul', { className: 'olv-survey-facts', ariaLabel: 'What the file declares' });
  const pick = (label: string, title: string, options: ReadonlyArray<readonly [string, string]>): HTMLSelectElement =>
    select(label, title, [['', 'Choose'], ...options], () => { syncFrame(); host.changed(); });
  const horizontal = pick('Horizontal system of the file', 'The coordinate system of the northings and eastings', [['scan', scan.crsNamed ? `The scan's: ${scan.crs}` : 'The scan\'s, which it does not name'], ['other', 'Another system, or not known']]);
  const vertical = pick('Vertical reference of the file', 'What the elevations are heights above', [['scan', scan.verticalReference === null ? 'The scan\'s, which it does not state' : `The scan's: ${scan.verticalReference}`], ['other', 'Another reference, or not known']]);
  const axes = pick('Order of the values', 'LandXML holds northing, then easting, then elevation', [['northing-first', 'Northing, easting, elevation'], ['other', 'Another order, or not known']]);
  const units = SURVEY_UNITS.map((u) => [u, SURVEY_UNIT_LABEL[u]] as const);
  const xyUnit = pick('Unit of X and Y in the file', 'The unit of the northings and eastings', units);
  const zUnit = pick('Unit of heights in the file', 'The unit of the elevations', units);
  const frameNote = live(el('div', { className: 'olv-review-dialog-note', ariaLabel: 'Frame check' }));

  const confirmation = (): SurveyConfirmation => ({
    horizontal: (horizontal.value || null) as SurveyConfirmation['horizontal'],
    vertical: (vertical.value || null) as SurveyConfirmation['vertical'],
    axes: (axes.value || null) as SurveyConfirmation['axes'],
    xyUnit: (xyUnit.value || null) as SurveyUnit | null,
    zUnit: (zUnit.value || null) as SurveyUnit | null,
  });
  const refusal = (): string | null => (held ? confirmationRefusal(held.declared, scan, confirmation())?.detail ?? null : 'Choose a file first.');
  const syncFrame = (): void => {
    const why = held ? refusal() : null;
    const converts = held !== null && why === null && (xyUnit.value !== scan.unit || zUnit.value !== scan.unit);
    frameNote.textContent = why ?? (converts ? `Coordinates are converted to ${scan.unit} by unit factors only.` : '');
  };

  // The roles.
  const count = live(el('div', { className: 'olv-checkpoint-count', ariaLabel: 'Roles given' }));
  const shown = new Map<number, { readonly tick: HTMLInputElement; readonly role: HTMLSelectElement }>();
  const syncRoles = (left = 0): void => {
    if (!held) return;
    const { roles, ticked } = held;
    const total = (r: CheckpointUsage | null): number => roles.filter((x) => x === r).length;
    const given = CHECKPOINT_USAGES.flatMap((u) => (total(u) > 0 ? [`${USAGE_LABEL[u]}: ${n(total(u))}`] : []));
    const totals = [`${n(roles.length)} points`, ...given, `No role: ${n(total(null))}`, `Ticked: ${n(ticked.size)}`].join('. ');
    const [unnamed, before] = left === 1 ? ['point has no name and was', 'it was'] : ['points have no name and were', 'they were'];
    const kept = left > 0 ? ` ${n(left)} ${unnamed} left as ${before}: an independent checkpoint needs one.` : '';
    count.textContent = `${totals}.${kept}`;
    for (const [i, c] of shown) {
      c.tick.checked = ticked.has(i);
      c.role.value = roles[i] ?? '';
    }
    toTicked.disabled = ticked.size === 0;
    toTicked.title = ticked.size === 0 ? 'Tick a point first' : 'Give the chosen role to every ticked point';
    clearTicks.disabled = ticked.size === 0;
    clearTicks.title = ticked.size === 0 ? 'No point is ticked' : 'Untick every point';
  };
  const assign = (places: Iterable<number>, role: CheckpointUsage | null): void => {
    if (!held) return;
    let left = 0;
    for (const i of places) {
      if (canHaveRole(held.survey.points[i]!, role)) held.roles[i] = role;
      else left++;
    }
    syncRoles(left);
    host.changed();
  };
  const role = select('Role to assign', 'The role the buttons beside it give', ROLE_OPTIONS, () => {});
  const toTicked = button('Assign to the ticked points', 'Tick a point first', () => { if (held) assign(held.ticked, roleOf(role.value)); });
  const toAll = button('Assign to all points', 'Give the chosen role to every point of the file', () => { if (held) assign(held.roles.keys(), roleOf(role.value)); });
  const tickPage = button('Tick this page', 'Tick every point listed on this page', () => {
    for (const i of shown.keys()) held?.ticked.add(i);
    syncRoles();
  });
  const clearTicks = button('Clear ticks', 'No point is ticked', () => { movingFocus(clearTicks, tickPage, () => { held?.ticked.clear(); syncRoles(); }); });
  const sheet = createPagedRows({
    of: 'survey points',
    head: ['Tick', 'Point', 'Name', 'Role', 'Description', 'Northing, easting, elevation'],
    row: (i) => {
      const p = held!.survey.points[i]!;
      const who = p.name === null ? `point ${p.ordinal}` : `point ${p.ordinal}, ${cut(p.name, 60)}`;
      const tick = el('input', { type: 'checkbox', ariaLabel: `Tick ${who}` });
      tick.addEventListener('change', () => {
        if (tick.checked) held?.ticked.add(i);
        else held?.ticked.delete(i);
        syncRoles();
      });
      const own = select(`Role of ${who}`, p.name === null ? 'A point with no name cannot be an independent checkpoint' : 'The role of this point', ROLE_OPTIONS.filter(([v]) => canHaveRole(p, roleOf(v))), () => { assign([i], roleOf(own.value)); });
      shown.set(i, { tick, role: own });
      return el('tr', {}, [
        el('td', {}, [tick]),
        el('td', { text: String(p.ordinal) }),
        el('td', { text: p.name === null ? 'no name' : cut(p.name, 200) }),
        el('td', {}, [own]),
        el('td', { text: cut(p.description ?? '', 200) }),
        // One value to a line, so that no number is broken in two.
        p.problem === null
          ? el('td', { className: 'olv-survey-values', text: p.written.split(' ').map((v) => cut(v, 32)).join('\n') })
          : el('td', { text: `${cut(p.written, 80)} (not read: ${p.problem})` }),
      ]);
    },
    onPage: () => { shown.clear(); },
    onShown: () => { syncRoles(); },
  });

  const element = el('div', { className: 'olv-survey-points' }, [
    el('h3', { text: 'What the file declares' }),
    facts,
    el('h3', { text: 'Confirm the frame of the file' }),
    el('div', { className: 'olv-survey-confirm' }, [
      labelled('Horizontal system', horizontal), labelled('Vertical reference', vertical), labelled('Order of the values', axes), labelled('Unit of X and Y', xyUnit), labelled('Unit of heights', zUnit),
    ]),
    frameNote,
    el('h3', { text: 'Role of each point' }),
    el('div', { className: 'olv-review-dialog-note', text: 'Every point starts with no role. Only independent points enter the accuracy figures. Names and descriptions suggest no role.' }),
    count,
    el('div', { className: 'olv-survey-assign' }, [labelled('Role to assign', role), toTicked, toAll, tickPage, clearTicks]),
    sheet.element,
  ]);
  element.hidden = true;

  const show = (l: Loaded): void => {
    held = l;
    const { survey, declared } = l;
    const errors = survey.points.filter((p) => p.elevationStdError !== null).length;
    const kinds = survey.excluded.slice(0, 20).map(([name, k]) => `${cut(name, 60)} (${n(k)})`).join(', ');
    const moreKinds = survey.excluded.length > 20 ? ` and ${n(survey.excluded.length - 20)} more kinds` : '';
    facts.replaceChildren(...[
      ...(declared.facts.length > 0 ? declared.facts.map(([key, value]) => `${Object.hasOwn(FACT_LABEL, key) ? FACT_LABEL[key]! : cut(key, 60)}${factLeftOut(key, value) ? ' (left out of the ZIP)' : ''}: ${cut(value, 200)}`) : ['No units and no coordinate system.']),
      ...(survey.excluded.length > 0 ? [`Not read: ${kinds}${moreKinds}.`] : []),
      ...(errors > 0 ? [`A standard error of the height for ${n(errors)} ${errors === 1 ? 'point' : 'points'}. It is used only when you choose what the reference uncertainty states.`] : []),
      ...o.notes,
    ].map((text) => el('li', { text })));
    for (const s of [horizontal, vertical, axes, xyUnit, zUnit, role]) s.value = '';
    element.hidden = false;
    sheet.setRows(survey.points.map((_, i) => i));
    syncFrame();
  };

  const drop = (): void => {
    reading?.abort();
    reading = null;
    cancel.hidden = true;
    held = null;
    shown.clear();
    element.hidden = true;
    frameNote.textContent = '';
    count.textContent = '';
    facts.replaceChildren();
  };
  const stop = (): void => {
    if (!reading) return;
    drop();
    file.value = '';
    host.say('Reading was cancelled. Choose the file again to read it.');
    file.focus?.();
  };

  const read = async (f: File, signal: AbortSignal): Promise<Loaded | string | null> => {
    const size = landXmlSizeRefusal(f.size);
    if (size) return size;
    const bytes = new Uint8Array(await f.arrayBuffer());
    const got = await readLandXml(bytes, signal);
    if (got.state === 'cancelled' || signal.aborted) return null;
    if (got.state === 'refused') return got.detail;
    const declared = declaredFrame(got.survey);
    if ('code' in declared) return declared.detail;
    const clash = declaredFrameRefusal(declared, scan);
    if (clash) return clash.detail;
    const fileSha256 = await sha256OfBytes(bytes);
    return { survey: got.survey, declared, fileName: f.name, fileSha256, roles: got.survey.points.map(() => null), ticked: new Set() };
  };
  file.addEventListener('change', () => {
    drop();
    host.chosen();
    const f = file.files?.[0];
    if (!f) { host.say(''); return; }
    const run = new AbortController();
    reading = run;
    cancel.hidden = false;
    host.say('Reading the survey points…');
    void read(f, run.signal).catch(() => 'The file could not be read.').then((got) => {
      if (reading !== run) return;
      reading = null;
      movingFocus(cancel, file, () => { cancel.hidden = true; });
      if (got === null) return;
      if (typeof got === 'string') { host.say(got); return; }
      show(got);
      const unread = got.survey.points.filter((p) => p.problem !== null).length;
      const refused = unread > 0 ? ` ${n(unread)} of them cannot be compared; the reason is in the list.` : '';
      host.say(`${n(got.survey.points.length)} survey ${got.survey.points.length === 1 ? 'point' : 'points'} read from ${f.name}.${refused}`);
      host.changed();
    });
  });

  return {
    file,
    cancel,
    element,
    loaded: () => held !== null,
    hasUncertainty: () => held?.survey.points.some((p) => p.elevationStdError !== null) ?? false,
    refusal,
    read(meaning) {
      const l = held!;
      const c = confirmation();
      const source: SurveySource = {
        fileName: l.fileName, fileSha256: l.fileSha256, survey: l.survey, declared: l.declared, xyUnit: c.xyUnit!, zUnit: c.zUnit!, roles: [...l.roles], meaning,
      };
      return { source, rows: surveyCheckpointRows(l.survey.points, { xyUnit: source.xyUnit, zUnit: source.zUnit, unit: scan.unit, roles: source.roles, meaning }) };
    },
    clear() {
      drop();
      file.value = '';
    },
    stop,
  };
}
