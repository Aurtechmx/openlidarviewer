/**
 * dataHome.ts
 *
 * The rows under the layer list on the Data home: Classes (the class list shown
 * open for a classified scan, collapsible, with an Open Classes control to the
 * full page) and Source and metadata (the Inspector's coordinate-system section).
 * A Layer Health row shows only while the right rail is collapsed, since the
 * card itself lives in the Inspector. Rows only navigate; they never change a
 * class, a layer or any analysis state. The one control that does is the
 * Auto-classify button on a scan with no classes of its own, which the host
 * runs and which opens the Classes page. Derived, filled and cleared classes
 * say so in the value, its accessible name and a caption, so they never read
 * as the file's own. All text is set with `textContent`.
 *
 * It is a reading tab: the file name heads it with its format and coordinate
 * system on one fact line, the class shares are one bar over the list, and
 * the pages that exist are quiet link rows. No step track, no bright button.
 */

import { FRAME_STALE_CLASSES_LINE } from '../../render/class/classifyCopy';
import { el } from '../../ui/dom';
import { shareBar } from '../../ui/litDataParts';
import { actionTitle } from '../../ui/actionDescriptors';

export interface DataHomeDeps {
  hasScan(): boolean;
  /** Present classes with name, share of points (0 to 100) and legend colour. */
  classRows(): { code: number; name: string; share: number; color: readonly [number, number, number] }[];
  /** True when the shares describe the loaded display sample, not the whole file. */
  classesSampled?(): boolean;
  /** The caption naming what the shares are of; null hides it. Wins over `classesSampled`. */
  classShareNote?(): string | null;
  /** Where the shown classes came from; absent reads as the file's own. */
  classesProvenance?(): string;
  /** Whether the shown classes hold hand edits made in the app; absent reads as none. */
  classesHandEdited?(): boolean;
  /** Whether the derived classes shown were derived under a coordinate system that has since changed. */
  classesFrameStale?(): boolean;
  /** The classify run the Classes legend offers; only Auto-classify shows here. */
  classifyOffer?(): { readonly kind: 'auto' | 'fill'; readonly label: string; run(): void } | null;
  /** Where the collapse choice is kept per viewer; absent or throwing is fine. */
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  sourceSummary(): string;
  /** The file name of the layer the summary describes; absent or empty shows no heading. */
  sourceName?(): string;
  /** True when the right rail (and so the Inspector) is collapsed. */
  inspectorCollapsed(): boolean;
  openClasses(): void;
  openSource(): void;
  openLayerHealth(): void;
  openFile(): void;
  /**
   * Shown directly under the Classes block whether or not the scan has
   * classes (the Created layers list; it hides itself until an overlay exists).
   */
  afterClasses?: HTMLElement;
}

export interface DataHome {
  readonly element: HTMLElement;
  refresh(): void;
}

function row(label: string, onClick: () => void): { root: HTMLButtonElement; value: HTMLElement } {
  const value = el('span', { className: 'olv-data-row-value olv-lt-fact' });
  // The spaces between the spans draw nothing in the flex row, but they keep
  // the label and the value two words in the button's text, so the visible
  // text reads the same as the aria-label set in refresh().
  const root = el('button', { className: 'olv-data-row', type: 'button' }, [
    el('span', { className: 'olv-data-row-label', text: label }),
    ' ',
    value,
    ' ',
    el('span', { className: 'olv-data-row-go', text: '→' }),
  ]) as HTMLButtonElement;
  root.addEventListener('click', onClick);
  return { root, value };
}

const COLLAPSE_KEY = 'olv.dataHome.classesCollapsed';
const SAMPLE_SHARE_NOTE = 'Shares of the loaded display sample.';

/** The caption for classes that are not the file's own, by provenance. */
const PROVENANCE_NOTE: Readonly<Record<string, string>> = {
  derived: "Derived by Auto-classify, not the producer's classes.",
  filled: "Unclassified points filled by Auto-classify. The other classes are the file's own.",
  filledEdited: "Unclassified points filled by Auto-classify. The other classes are the file's own with hand edits made in the viewer.",
  cleared: 'Classes cleared for this session.',
  unknown: "Origin unknown: these classes were changed in OpenLiDARViewer, and how is not recorded. Not read as the producer's.",
  // Hand edits made in the app. A fill states its own (`filledEdited`). For
  // codes of unknown origin only this session's edits count.
  sourceEdited: "The file's own classes with hand edits made in the viewer.",
  derivedEdited: "Derived by Auto-classify, then edited by hand. Not the producer's classes.",
  clearedEdited: 'Classes cleared for this session, then edited by hand.',
  unknownEdited: "Origin unknown: these classes were changed in OpenLiDARViewer, and how is not recorded. They also hold hand edits made in the viewer. Not read as the producer's.",
};

/** The provenance the value and caption read: `<provenance>Edited` where hand edits apply and have their own words. */
function shownProvenance(provenance: string | undefined, edited: boolean): string | undefined {
  const key = `${provenance ?? 'source'}Edited`;
  return edited && key in PROVENANCE_NOTE ? key : provenance;
}

/** "6 detected", "6 derived", "6 · gaps derived", "6 · origin unknown", "Cleared", each with ", edited" after hand edits: the Classes value. */
function classCountText(n: number, provenance: string | undefined): string {
  if (provenance === 'sourceEdited') return `${n} detected, edited`;
  if (provenance === 'derivedEdited') return `${n} derived, edited`;
  if (provenance === 'clearedEdited') return 'Cleared, edited';
  if (provenance === 'unknownEdited') return `${n} · origin unknown, edited`;
  if (provenance === 'cleared') return 'Cleared';
  if (provenance === 'derived') return `${n} derived`;
  if (provenance === 'filled') return `${n} · gaps derived`;
  if (provenance === 'filledEdited') return `${n} · gaps derived, edited`;
  if (provenance === 'unknown') return `${n} · origin unknown`;
  return `${n} detected`;
}

export function formatShare(share: number): string {
  if (!(share > 0)) return '0%';
  return share < 0.1 ? '<0.1%' : `${share.toFixed(share < 10 ? 1 : 0)}%`;
}

/**
 * Writes a text only when it differs. Writing it anyway makes a new text node,
 * and a click whose pressed node has gone is not sent in every browser.
 */
const put = (node: HTMLElement, text: string): void => { if (node.textContent !== text) node.textContent = text; };

export function createDataHome(d: DataHomeDeps): DataHome {
  const classes = row('Classes', () => d.openClasses());
  // Open class list: shown instead of the compact row when classes exist.
  const readStored = (): boolean | null => {
    try {
      const v = d.storage?.getItem(COLLAPSE_KEY);
      return v === '1' ? true : v === '0' ? false : null;
    } catch {
      return null;
    }
  };
  let collapsed = readStored() ?? false; // remembered for the session, expanded by default
  const toggleLabel = el('span', { className: 'olv-data-row-label', text: 'Classes' });
  const toggleValue = el('span', { className: 'olv-data-row-value olv-lt-fact' });
  const chevron = el('span', { className: 'olv-data-row-go olv-data-class-chevron', text: '▾' });
  chevron.setAttribute('aria-hidden', 'true');
  const toggle = el('button', { className: 'olv-data-class-toggle', type: 'button' }, [toggleLabel, ' ', toggleValue, chevron]) as HTMLButtonElement;
  const list = el('ul', { className: 'olv-data-class-list' });
  list.id = 'olv-data-class-list';
  list.setAttribute('aria-label', 'Classes');
  list.tabIndex = 0; // a capped list scrolls, so the keyboard must reach it
  const basis = el('p', { className: 'olv-data-class-basis', text: SAMPLE_SHARE_NOTE });
  const provNote = el('p', { className: 'olv-data-class-prov' });
  toggle.setAttribute('aria-controls', list.id);
  const openPage = el('button', { className: 'olv-data-class-open', type: 'button', text: 'Open Classes →' });
  openPage.addEventListener('click', () => d.openClasses());
  // The shares as one bar: decoration over the list, which carries the figures.
  const bar = shareBar();
  const body = el('div', { className: 'olv-data-class-body' }, [provNote, bar.element, list, basis, openPage]);
  const section = el('div', { className: 'olv-data-class-section' }, [toggle, body]);
  const applyCollapsed = (): void => {
    body.hidden = collapsed;
    section.classList.toggle('is-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
  };
  toggle.addEventListener('click', () => {
    collapsed = !collapsed;
    applyCollapsed();
    try { d.storage?.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch { /* private mode */ }
  });
  const source = row('Source and metadata', () => d.openSource());
  source.root.classList.add('olv-data-row-source');
  // The heading: which file the facts below describe.
  const headName = el('h3', { className: 'olv-data-head-name' });
  const headFact = el('p', { className: 'olv-data-head-fact olv-lt-fact' });
  const head = el('div', { className: 'olv-data-head olv-lt-well' }, [headName, headFact]);
  const health = row('Layer Health', () => d.openLayerHealth());
  health.value.textContent = 'In View';
  const openBtn = el('button', { className: 'olv-data-open', type: 'button', text: actionTitle('scan.open') });
  openBtn.addEventListener('click', () => d.openFile());
  const empty = el('div', { className: 'olv-data-empty' }, [
    el('p', { text: 'Open a scan to begin.' }),
    openBtn,
  ]);
  // Auto-classify for a scan with no classes of its own: the run, then the
  // Classes page where its progress and result show.
  const derive = el('button', {
    className: 'olv-data-class-derive',
    type: 'button',
    title: 'Estimate ground, vegetation and buildings for this scan, then open the Classes page. The result is labelled derived.',
  }) as HTMLButtonElement;
  let offerRun: (() => void) | null = null;
  derive.addEventListener('click', () => offerRun?.());
  const element = el('section', { className: 'olv-data-home' }, [
    empty, head, classes.root, derive, section, ...(d.afterClasses ? [d.afterClasses] : []), source.root, health.root,
  ]);
  element.setAttribute('aria-label', 'Data');

  let shownListKey: string | null = null;
  const refresh = (): void => {
    const scan = d.hasScan();
    empty.hidden = scan;
    source.root.hidden = !scan;
    health.root.hidden = !scan || !d.inspectorCollapsed();
    const rows = scan ? d.classRows() : [];
    const n = rows.length;
    classes.root.hidden = !scan || n > 0;
    section.hidden = !scan || n === 0;
    const provenance = scan ? shownProvenance(d.classesProvenance?.(), d.classesHandEdited?.() === true) : undefined;
    const offer = scan ? d.classifyOffer?.() ?? null : null;
    const auto = offer?.kind === 'auto' ? offer : null;
    offerRun = auto ? () => auto.run() : null;
    derive.hidden = !auto;
    put(derive, auto?.label ?? '');
    const stale = scan && n > 0 && d.classesFrameStale?.() === true;
    const countText = stale ? `${classCountText(n, provenance)}, out of date` : classCountText(n, provenance);
    put(classes.value, n > 0 ? countText : auto ? 'None · can be derived' : 'None detected');
    put(toggleValue, countText);
    toggle.setAttribute('aria-label', `Classes, ${toggleValue.textContent}`);
    const known = provenance ? PROVENANCE_NOTE[provenance] : undefined;
    const prov = stale ? [known, FRAME_STALE_CLASSES_LINE].filter(Boolean).join(' ') : known;
    put(provNote, prov ?? '');
    provNote.hidden = !prov;
    const note = d.classShareNote ? d.classShareNote() : d.classesSampled?.() ? SAMPLE_SHARE_NOTE : null;
    put(basis, note ?? '');
    basis.hidden = !note;
    applyCollapsed();
    // A streamed scan refreshes this once per node; the rows are rebuilt only
    // when what they show has changed.
    const listKey = rows.map((r) => `${r.code}|${r.name}|${formatShare(r.share)}|${r.color.join(',')}`).join(';');
    if (listKey !== shownListKey) {
      shownListKey = listKey;
      bar.set(rows);
      list.replaceChildren(...rows.map((r) => {
        const sw = el('span', { className: 'olv-data-class-swatch' });
        sw.style.background = `rgb(${r.color[0]}, ${r.color[1]}, ${r.color[2]})`;
        sw.setAttribute('aria-hidden', 'true');
        return el('li', { className: 'olv-data-class-item' }, [
          sw,
          el('span', { className: 'olv-data-class-code', text: String(r.code) }),
          el('span', { className: 'olv-data-class-name', text: r.name }),
          el('span', { className: 'olv-data-class-share', text: formatShare(r.share) }),
        ]);
      }));
    }
    const summary = d.sourceSummary();
    put(source.value, summary || 'Not read yet');
    const name = scan ? d.sourceName?.() ?? '' : '';
    head.hidden = !name;
    put(headName, name);
    put(headFact, summary);
    headFact.hidden = !summary;
    // With the heading up, the row's value is said once for the eye; its name keeps it.
    element.classList.toggle('has-head', !!name && !!summary);
    classes.root.setAttribute('aria-label', `Classes, ${classes.value.textContent}`);
    source.root.setAttribute('aria-label', `Source and metadata, ${source.value.textContent}`);
  };
  refresh();
  return { element, refresh };
}
