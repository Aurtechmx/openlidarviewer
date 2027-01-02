/**
 * scanBasis.ts: the lines that say what a floor plan or a space report was
 * made from: several scans, the points a clip box keeps, part of a file or
 * part of a stream. One whole scan has none.
 *
 * Pure: no DOM, no renderer.
 */
import { CLIP_BASIS_TEXT, SCAN_BASIS_TEXT } from '../../i18n/deliverables/scanBasis';
import type { ExportLanguage } from '../../i18n/languages';
import { ENGLISH, type ExportLocale } from '../../i18n/exportLocale';
import { fill } from '../../i18n/message';
import { grouped } from '../../i18n/numberStyle';
import type { Truncation } from '../../io/truncation';
import type { AnalysedClip } from '../export/analysedBasis';
import type { SpaceMetrics } from '../spaceMetrics';
import type { FloorPlanModel } from './floorplan/extractFloorPlan';

/** What the lines are written from. A space report's export context is one. */
export interface ScanBasis {
  readonly basename?: string | null;
  /** The other shown scans the figures combine, by name. */
  readonly combinedWith?: readonly string[] | null;
  readonly clip?: AnalysedClip | null;
  /** The points read and declared of a truncated file. */
  readonly truncation?: Truncation | null;
  readonly space?: Pick<SpaceMetrics, 'notes' | 'surfaceAboveM'> | null;
}

const COLUMN: Readonly<Record<ExportLanguage, 0 | 1 | 2 | 3 | 4>> = { en: 0, es: 1, pt: 2, fr: 3, de: 4 };

/** "Limited to the clip box: 1,200 of 5,000 loaded points kept, inside the box." */
export function clipBasisLine(clip: AnalysedClip, locale: ExportLocale = ENGLISH): string {
  const row = clip.mode === 'keep-inside' ? CLIP_BASIS_TEXT.bClipIn : CLIP_BASIS_TEXT.bClipOut;
  const s = fill(row[COLUMN[locale.lang]], { n: grouped(locale.numberStyle, clip.kept), m: grouped(locale.numberStyle, clip.total) });
  return `${s[0].toUpperCase()}${s.slice(1)}.`;
}

/**
 * True when `plan` shows the lowest of what may be several levels: a second
 * floor-like surface lies above, and the walls were read near the lowest floor.
 */
export function planIsLowestLevel(plan: Pick<FloorPlanModel, 'usedWallBand'>, space: ScanBasis['space']): boolean {
  return space?.surfaceAboveM !== undefined && plan.usedWallBand;
}

/** The lines of a plan sheet in `locale`, in the order it prints them. */
export function planBasisLines(basis: ScanBasis, plan: Pick<FloorPlanModel, 'usedWallBand'>, locale: ExportLocale = ENGLISH): string[] {
  const say = (key: keyof typeof SCAN_BASIS_TEXT, params?: Record<string, string>): string =>
    fill(SCAN_BASIS_TEXT[key][COLUMN[locale.lang]], params, key);
  const int = (v: number): string => grouped(locale.numberStyle, v);
  const { basename, combinedWith, clip, truncation: cut, space } = basis;
  const lines: string[] = [];
  if (basename && combinedWith?.length) lines.push(`${say('sourceCombined', { name: basename, others: combinedWith.join(', ') })}.`);
  if (clip) lines.push(clipBasisLine(clip, locale));
  if (cut) lines.push(say('coverageLine', { coverage: say('truncated', { read: int(cut.read), declared: `${int(cut.declared)}${cut.atLeast ? '+' : ''}` }) }));
  if (space?.notes?.some((n) => n.code === 'stream-partial')) lines.push(say('noteStreamPartial'));
  if (planIsLowestLevel(plan, space)) lines.push(say('planLowestLevel'));
  return lines;
}
