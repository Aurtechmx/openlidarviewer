/**
 * standingNotes.ts: the two English notes every floor plan prints. The
 * extractor and the sheet catalog share them, and a reader of the catalog
 * needs no extraction code.
 */
export const SUITABILITY_NOTE =
  'Derived from the point cloud: suitable for orientation and layout reference, not for construction, survey, or legal use.';
export const OPENINGS_NOTE =
  'Wall gaps are where the scan has no wall returns: doorways or unscanned runs; gaps wider than the door-keep threshold are never bridged.';
