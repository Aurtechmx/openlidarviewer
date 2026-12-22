/**
 * previewRecord.ts: how the layer record of work placed on the preview of a
 * large LAS or LAZ is told from the record of a layer.
 */
/** How the id of such a record starts. */
export const PREVIEW_RECORD = 'preview-';

/** Whether `layerId` names the record of work placed on a preview. */
export const isPreviewRecord = (layerId: string): boolean => layerId.startsWith(PREVIEW_RECORD);
