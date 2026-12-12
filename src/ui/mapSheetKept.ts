/**
 * mapSheetKept.ts: what the map sheet dialog keeps on this device.
 *
 * The sheet size, orientation and page background a sheet was last exported
 * on come back on the next page load. With none kept, the size is the paper of the browser's
 * region: Letter where Letter is the office paper (LETTER_REGIONS), A4 elsewhere. Prepared by is
 * kept only while its Remember box is ticked, beside the company and logo the
 * profile dialog keeps (companyStore.ts). Never part of a session file.
 */
import type { SheetOrientationChoice, SheetSize } from '../render/measure/mapSheetPdf';
import { SHEET_BACKGROUNDS, type SheetBackground } from '../export/sheetKit/tokens';
import { cleanCompany } from '../model/deliverableFields';
import { rememberCompany, rememberedCompany } from './companyStore';
import { storageGet, storageSet } from './safeStorage';

const PAPER_KEY = 'olv.mapSheet.paper:v1';
const SIZES: readonly SheetSize[] = ['letter', 'a4', 'a3'];
const ORIENTATIONS: readonly SheetOrientationChoice[] = ['auto', 'portrait', 'landscape'];

interface MapSheetPaper {
  readonly sheet: SheetSize;
  readonly orientation: SheetOrientationChoice;
  /** The Light sheet's page background. */
  readonly background: SheetBackground;
}

/** The paper kept for this tab when the browser did not keep it. */
let tabOnly: MapSheetPaper | null = null;

/** The browser's locales, first choice first. */
function browserLocales(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  if (navigator.languages?.length) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

/** A locale's region, as written or (`implied`) as its language suggests: "en" is US, "de" is DE. */
function regionOf(tag: string, implied: boolean): string | null {
  try {
    const l = new Intl.Locale(tag);
    return (implied ? l.maximize() : l).region ?? null;
  } catch {
    return null;
  }
}

/**
 * Regions whose office paper is Letter: the United States and Canada, Mexico,
 * the Philippines, and the Central and South American countries that use it.
 */
const LETTER_REGIONS: ReadonlySet<string> = new Set(['US', 'CA', 'MX', 'PH', 'CL', 'CO', 'VE', 'CR', 'GT', 'PA', 'DO', 'PR', 'SV', 'NI']);

/**
 * The sheet size of the browser's region: Letter where Letter is the office
 * paper, A4 elsewhere. The first locale that names a region decides, else the
 * region the first one implies; with nothing to go on, Letter.
 */
export function regionSheet(locales: readonly string[] = browserLocales()): SheetSize {
  const named = locales.map((tag) => regionOf(tag, false)).find((r) => r !== null);
  const region = named ?? (locales.length > 0 ? regionOf(locales[0]!, true) : null);
  return region === null || LETTER_REGIONS.has(region) ? 'letter' : 'a4';
}

/**
 * The sheet size, orientation and background the dialog opens on. With none
 * kept, the orientation is Auto and the background is the style's own.
 */
export function mapSheetPaper(): MapSheetPaper {
  // A choice the browser did not keep stands for this tab, over any older one it kept.
  let kept: { sheet?: unknown; orientation?: unknown; background?: unknown } = tabOnly ?? {};
  const raw = tabOnly ? null : storageGet(PAPER_KEY);
  if (raw !== null) {
    try {
      const v: unknown = JSON.parse(raw);
      if (v && typeof v === 'object') kept = v;
    } catch {
      // Not ours to read: the defaults stand.
    }
  }
  return {
    sheet: SIZES.includes(kept.sheet as SheetSize) ? (kept.sheet as SheetSize) : regionSheet(),
    orientation: ORIENTATIONS.includes(kept.orientation as SheetOrientationChoice) ? (kept.orientation as SheetOrientationChoice) : 'auto',
    background: SHEET_BACKGROUNDS.includes(kept.background as SheetBackground) ? (kept.background as SheetBackground) : 'tinted',
  };
}

/** Keep the paper a sheet was exported on: on this device, or for this tab when the browser keeps nothing. */
export function keepMapSheetPaper(p: MapSheetPaper): void {
  const kept: MapSheetPaper = { sheet: p.sheet, orientation: p.orientation, background: p.background };
  const s = JSON.stringify(kept);
  storageSet(PAPER_KEY, s);
  tabOnly = storageGet(PAPER_KEY) === s ? null : kept;
}

/**
 * The Remember box under Prepared by, for the name `shown` when the dialog
 * opens: ticked when it is the name this device keeps. Once a sheet is
 * exported, `keep` keeps the name typed while the box is ticked, and forgets
 * the kept name when the user unticked the box. A box left unticked changes
 * nothing, and nothing else the device keeps changes.
 */
export function preparedByMemory(shown: string): { readonly remembered: boolean; keep(text: string, remember: boolean): void } {
  const kept = rememberedCompany()?.preparedBy;
  const remembered = kept !== undefined && kept === cleanCompany({ preparedBy: shown }).preparedBy;
  return {
    remembered,
    keep(text, remember) {
      if (!remember && !remembered) return;
      const now = rememberedCompany() ?? {};
      const preparedBy = remember ? cleanCompany({ preparedBy: text }).preparedBy : undefined;
      if (now.preparedBy === preparedBy) return;
      rememberCompany({ ...now, preparedBy });
    },
  };
}
