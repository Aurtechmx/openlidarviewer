/**
 * mapSheetFields.ts: the map sheet dialog's options, with the company details
 * this device remembers read in for Prepared by, and the paper and Prepared by
 * the dialog keeps on this device (mapSheetKept.ts).
 */
import { mapPreparedBy as suggest } from '../render/measure/mapSheetExportOptions';
import { rememberedCompany } from './companyStore';

export * from '../render/measure/mapSheetExportOptions';
export { mapSheetBackground } from './mapSheetBackground';
export { keepMapSheetPaper, mapSheetPaper, preparedByMemory } from './mapSheetKept';

export const mapPreparedBy = (): ReturnType<typeof suggest> => suggest(rememberedCompany());
