/**
 * attentionCodes.ts: the reason codes of the attention raster, apart from the
 * rule that sets them, so a reader of a saved finding loads no terrain code.
 */

/**
 * The reason vocabulary in tie-break order, with its band 2 codes. 0 = no
 * reason; 6 and 7 are reserved and not scored; 8 marks a measured cell the
 * residual sampling skipped that no other input flags (method version 2).
 * This table is part of the method version: any change to it is a new
 * version of olv.terrain.evidence.attention.
 */
export const ATTENTION_REASON_CODE = {
  NONE: 0,
  LONG_INTERPOLATION: 1,
  LOW_SUPPORT: 2,
  EDGE_AFFECTED: 3,
  MODEL_SENSITIVITY: 4,
  RECONSTRUCTION_RESIDUAL: 5,
  TERRAIN_COMPLEXITY: 6,
  CLASSIFICATION_AMBIGUITY: 7,
  UNRESOLVED: 8,
} as const;
