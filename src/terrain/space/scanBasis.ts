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
import { truncationCountUnknown, type Truncation } from '../../io/truncation';
import type { AnalysedClip } from '../export/analysedBasis';
import type { SpaceMetrics } from '../spaceMetrics';
import type { FloorPlanModel } from './floorplan/extractFloorPlan';

/** The points read and declared of one truncated file among several scans, with the name of its scan. */
export interface NamedTruncation {
  readonly name: string;
  readonly truncation: Truncation;
}

/** What the lines are written from. A space report's export context is one. */
export interface ScanBasis {
  readonly basename?: string | null;
  /** The other shown scans the figures combine, by name. */
  readonly combinedWith?: readonly string[] | null;
  readonly clip?: AnalysedClip | null;
  /** The points read and declared of a truncated file. */
  readonly truncation?: Truncation | null;
  /** Each truncated file when the figures combine several scans. */
  readonly truncations?: readonly NamedTruncation[] | null;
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
 * "Truncated: 400 of 90,000 points read. Figures are from the points read." for
 * a truncated file, and one line with the scan's name for each of several. A
 * file cut before its block's size was known has no declared count to give.
 */
export function truncationLines(
  basis: Pick<ScanBasis, 'truncation' | 'truncations'>,
  say: (key: 'truncated' | 'truncatedHeader' | 'coverageLine', params: Record<string, string>) => string,
  int: (v: number) => string,
): string[] {
  const line = (cut: Truncation, name?: string): string => {
    const words = truncationCountUnknown(cut)
      ? say('truncatedHeader', { read: int(cut.read) })
      : say('truncated', { read: int(cut.read), declared: `${int(cut.declared)}${cut.atLeast ? '+' : ''}` });
    return say('coverageLine', { coverage: name ? `${words} (${name})` : words });
  };
  return [
    ...(basis.truncation ? [line(basis.truncation)] : []),
    ...(basis.truncations ?? []).map((c) => line(c.truncation, c.name)),
  ];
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
  const { basename, combinedWith, clip, space } = basis;
  const lines: string[] = [];
  if (basename && combinedWith?.length) lines.push(`${say('sourceCombined', { name: basename, others: combinedWith.join(', ') })}.`);
  if (clip) lines.push(clipBasisLine(clip, locale));
  lines.push(...truncationLines(basis, say, int));
  if (space?.notes?.some((n) => n.code === 'stream-partial')) lines.push(say('noteStreamPartial'));
  if (planIsLowestLevel(plan, space)) lines.push(say('planLowestLevel'));
  return lines;
}
