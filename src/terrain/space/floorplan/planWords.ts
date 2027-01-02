/**
 * planWords.ts: the words of a floor plan in one export language. The plan
 * sheet and the space report both write the extractor's notes through here.
 */
import { FLOOR_PLAN_TEXT, type FloorPlanKey } from '../../../i18n/deliverables/floorPlan';
import { ENGLISH, type ExportLocale } from '../../../i18n/exportLocale';
import { fill } from '../../../i18n/message';
import { fixed, grouped, type NumberStyle } from '../../../i18n/numberStyle';
import type { FloorPlanModel, FloorPlanNote } from './extractFloorPlan';

/** The sheet's words and number writer for one draw. */
export interface PlanWords {
  readonly lang: ExportLocale['lang'];
  readonly style: NumberStyle;
  readonly t: (key: FloorPlanKey, params?: Record<string, string | number>) => string;
  readonly fx: (v: number, digits: number) => string;
}

export function planWords(locale: ExportLocale): PlanWords {
  const catalog = FLOOR_PLAN_TEXT[locale.lang];
  return {
    lang: locale.lang,
    style: locale.numberStyle,
    t: (key, params) => fill(catalog[key], params, key),
    fx: (v, digits) => fixed(locale.numberStyle, v, digits),
  };
}

/**
 * One extraction note in the sheet's language. Said in English it is the
 * sentence the extractor wrote; a test holds the two equal.
 */
export function planNoteText(n: FloorPlanNote, w: PlanWords): string {
  const { t, fx } = w;
  const int = (v: number): string => grouped(w.style, v);
  const adapted = (a: boolean): string => (a ? t('bandAdapted') : '');
  switch (n.code) {
    case 'too-few': return t('tooFew', { n: int(n.n), min: int(n.min) });
    case 'unit-unverified': return t('unitUnverified', { low: fx(0.7, 1), high: fx(1.8, 1) });
    case 'grid-not-ground': return t('gridNotGround', { grid: n.grid });
    case 'no-wall-height': return t('noWallHeight');
    case 'slice-sparse': return t('sliceSparse');
    case 'no-outline': return t('noOutline');
    case 'suitability': return t('suitability');
    case 'openings': return t('openings');
    case 'line-walls': return t('lineWalls', { low: fx(n.low, 1), high: fx(n.high, 1), residual: int(n.residualMm) });
    case 'line-one-face': return t('lineOneFace', { count: int(n.count), of: int(n.of) });
    case 'line-openings': return t('lineOpenings', { doors: int(n.doors), windows: int(n.windows) });
    case 'line-angled': return t('lineAngled', { count: int(n.count) });
    case 'line-rest': return t('lineRest', { pct: int(n.pct) });
    case 'line-no-rooms': return t('lineNoRooms');
    case 'line-coverage': return t('lineCoverage', { pct: int(n.pct) });
    case 'line-bare': return t('lineBare', { area: fx(n.area, 0) });
    case 'line-floor': return t('lineFloor', { above: fx(n.above, 1) });
    case 'band-none': return t('bandNone');
    case 'band-floor': return t('bandFloor', { low: fx(n.low, 1), high: fx(n.high, 1), adapted: adapted(n.adapted) });
    case 'band-estimated': return t('bandEstimated', { low: fx(n.low, 1), high: fx(n.high, 1), adapted: adapted(n.adapted) });
    case 'stray': return t('stray', { count: int(n.count) });
    case 'snap-off': return t('snapOff');
    case 'snap-forced': return t('snapForced');
    case 'snap-axes': return t('snapAxes');
    case 'snap-none': return t('snapNone');
    case 'snap-lost': return t('snapLost');
    case 'echo': return t('echo', { line: fx(n.line, 2), cell: fx(n.cell, 2), removed: fx(n.removed, 1) });
    case 'demoted': return t('demoted', { count: n.count });
    case 'contents': {
      const lead = t('contentsFound', { found: n.found });
      if (n.drawn <= 0) return t('contentsNone', { lead });
      const undrawn = n.found - n.drawn;
      return undrawn > 0 ? t('contentsSome', { lead, drawn: n.drawn, undrawn }) : t('contentsAll', { lead });
    }
    case 'wall-graph': return t('wallGraph', { nodes: n.nodes, edges: n.edges });
    case 'rooms': return t('rooms', { count: n.count, doorways: n.doorways > 0 ? t('roomsDoorways', { n: n.doorways }) : '' });
    case 'open-plan': return t('openPlan', { area: fx(n.area, 0) });
    case 'unsegmented': return t('unsegmented');
    case 'gaps': return t('gaps', { doorways: n.doorways, unknown: n.unknown, tail: n.shown < n.unknown ? t('gapsShown', { shown: n.shown }) : t('gapsEnd') });
  }
}

/** The English words, for tests that hold the notes to the extractor's sentences. */
export function englishPlanWords(): PlanWords {
  return planWords(ENGLISH);
}

/**
 * The model's notes in the language of `w`, in the order of its reasons.
 * English with point decimals, and a model without codes, print the
 * extractor's own sentences.
 */
export function planReasons(model: Pick<FloorPlanModel, 'reasons' | 'notes'>, w: PlanWords): readonly string[] {
  const { reasons, notes } = model;
  if ((w.lang === 'en' && w.style === 'point') || !notes || notes.length !== reasons.length) return reasons;
  return notes.map((n) => planNoteText(n, w));
}
