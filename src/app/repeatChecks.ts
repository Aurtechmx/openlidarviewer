/**
 * repeatChecks.ts: what a verified repeat must give again.
 *
 * The receipt check's list covers the read, the points, the grid and the
 * result. This adds the units and coordinate system the open scan gives, and
 * the settings an area analysis takes, so a grid of the same shape and heights
 * in another unit does not pass.
 */
import { canonicalJson } from '../canonicalHash';
import type { AreaReceipt } from '../terrain/export/areaReceipt';
import type { TerrainCoreParams } from '../terrain/contour/analyseContours';
import { RECEIPT_SETTINGS, replayCheck, uncheckedParts, type AreaReplay, type ReplayCheck } from './areaReceiptReplay';

/** The coordinate system and units the receipt states against those the open scan gives. */
export function referenceChecks(receipt: AreaReceipt, scan: TerrainCoreParams): ReplayCheck[] {
  const { frame, units } = receipt;
  const unit = (factor: number | null | undefined, known: boolean | undefined): string => `${factor ?? 'not stated'} m${known ? '' : ', not stated by the scan'}`;
  return [
    replayCheck('coordinate system', frame.horizontalCrs, scan.crs),
    replayCheck('EPSG code', frame.horizontalEpsg, scan.horizontalEpsg),
    replayCheck('vertical datum', frame.verticalDatum, scan.verticalDatum),
    replayCheck('vertical EPSG code', frame.verticalEpsg, scan.verticalEpsg),
    replayCheck('horizontal unit', unit(units.horizontalToMetres, units.horizontalKnown), unit(scan.horizontalUnitToMetres, scan.horizontalScaleKnown)),
    replayCheck('height unit', unit(units.verticalToMetres, units.verticalKnown), unit(scan.verticalUnitToMetres, scan.verticalScaleKnown)),
  ];
}

/** The whole table: the list every repeat is judged by, then the reference. `scan` holds the settings a new analysis takes. */
export function repeatChecks(receipt: AreaReceipt, { checks }: Pick<AreaReplay, 'checks'>, scan: TerrainCoreParams): ReplayCheck[] {
  return [...checks, ...referenceChecks(receipt, scan)];
}

/** Said of every repeat: what the receipt states and this table does not compare. */
export const notCheckedNote = (receipt: AreaReceipt): string =>
  `Not checked: ${uncheckedParts(receipt, { scan: true, reference: true, wholeFile: true }).join('; ')}.`;

/** The names of the settings held to `rule` that the receipt and `params` give different values. */
function differentSettings(rule: 'noted' | 'app', receipt: AreaReceipt, params: TerrainCoreParams): string[] {
  return (Object.keys(RECEIPT_SETTINGS) as Array<keyof typeof RECEIPT_SETTINGS>).flatMap((key) => {
    const [held, name] = RECEIPT_SETTINGS[key];
    return held === rule && canonicalJson(receipt.settings[key] ?? null) !== canonicalJson(params[key] ?? null) ? [name] : [];
  });
}

/** The first setting that is not the one an area analysis of the open scan takes, or null. */
export const foreignSetting = (receipt: AreaReceipt, scan: TerrainCoreParams): string | null => differentSettings('app', receipt, scan)[0] ?? null;

/** Said when a new analysis of this area would take other settings than the receipt's, or null. */
export function changedSettingsNote(receipt: AreaReceipt, fresh: TerrainCoreParams): string | null {
  const names = differentSettings('noted', receipt, fresh);
  return names.length === 0
    ? null
    : `A new analysis of this area takes other settings in this version (${names.join(', ')}). The repeat used the receipt's.`;
}
