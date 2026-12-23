/**
 * acquisitionFields.ts: the per-point acquisition fields a LAS source carries
 * (scan angle, user data, scanner channel, scan direction, edge of flight
 * line) that the loaded points may not hold.
 *
 * The display load does not decode these fields, so a LAS export of a loaded
 * scan reads the source file again for them (`nativeChannels.ts`). Where that
 * cannot happen, the export names the fields it would write as 0 before
 * anything is written.
 *
 * Pure: no DOM, no I/O.
 */

import type { ConversionEvent } from './conversionEvents';

export type AcquisitionField = 'scanAngle' | 'userData' | 'scannerChannel' | 'scanDirection' | 'edgeOfFlightLine';

/** Field order and names, as the export notices use them. */
const FIELDS: ReadonlyArray<readonly [AcquisitionField, string]> = [
  ['scanAngle', 'scan angle'],
  ['userData', 'user data'],
  ['scannerChannel', 'scanner channel'],
  ['scanDirection', 'scan direction'],
  ['edgeOfFlightLine', 'edge of flight line'],
];

/** What the source says about the acquisition fields it carries. */
export interface AcquisitionSource {
  readonly pointFormat?: number;
  /** The fields an EPT schema declares. They are named there, not by a point format. */
  readonly acquisitionFields?: readonly AcquisitionField[];
  /** True for a streamed COPC scan, read again only inside a Keep inside clip box. */
  readonly streamedCopc?: true;
}

/** The EPT dimensions that hold each acquisition field. */
const EPT_DIMENSIONS: Readonly<Record<string, AcquisitionField>> = {
  ScanAngleRank: 'scanAngle',
  ScanAngle: 'scanAngle',
  UserData: 'userData',
  ScanChannel: 'scannerChannel',
  ScanDirectionFlag: 'scanDirection',
  EdgeOfFlightLine: 'edgeOfFlightLine',
};

/**
 * What a streamed source says about its acquisition fields, which its display
 * tiles are decoded without: the point format of a COPC file, or the fields an
 * EPT schema declares. Empty for a source that is not LAS based.
 */
export function streamedAcquisition(source: { readonly kind: string; readonly metadata?: unknown }): AcquisitionSource {
  const meta = source.metadata as {
    readonly header?: { readonly pointDataRecordFormat?: number };
    readonly schema?: ReadonlyArray<{ readonly name: string }>;
  } | undefined;
  if (source.kind === 'copc') {
    const pointFormat = meta?.header?.pointDataRecordFormat;
    return pointFormat === undefined ? {} : { pointFormat, streamedCopc: true };
  }
  if (source.kind !== 'ept') return {};
  const declared = new Set((meta?.schema ?? []).map((d) => EPT_DIMENSIONS[d.name]));
  const acquisitionFields = FIELDS.map(([f]) => f).filter((f) => declared.has(f));
  return acquisitionFields.length > 0 ? { acquisitionFields } : {};
}

/** The cloud facts this module reads. */
export interface AcquisitionHolder {
  readonly metadata?: AcquisitionSource;
  readonly scanAngle?: unknown;
  readonly userData?: unknown;
  readonly scannerChannel?: unknown;
  readonly scanDirection?: unknown;
  readonly edgeOfFlightLine?: unknown;
}

/**
 * The acquisition fields the source's point format carries: every LAS format
 * (0 to 10) has scan angle, user data, scan direction and edge of flight line;
 * formats 6 to 10 add the scanner channel. An EPT source lists its own. Empty
 * for a source that is not LAS.
 */
function sourceFields(source: AcquisitionSource | undefined): readonly AcquisitionField[] {
  if (source?.acquisitionFields) return source.acquisitionFields;
  const pointFormat = source?.pointFormat;
  if (pointFormat === undefined || !Number.isInteger(pointFormat) || pointFormat < 0 || pointFormat > 10) return [];
  return FIELDS.map(([f]) => f).filter((f) => f !== 'scannerChannel' || pointFormat >= 6);
}

/**
 * The fields the source carries that `cloud` does not hold, whatever the
 * target. Used by the export summary, which filters by target later.
 */
export function acquisitionNotHeld(cloud: AcquisitionHolder): AcquisitionField[] {
  return sourceFields(cloud.metadata).filter((f) => cloud[f] == null);
}

/**
 * Of `fields`, the ones a write to `target` has a place for: LAS 1.4 all five,
 * LAS 1.2 all but the scanner channel, other formats none (they name their own
 * dropped columns).
 */
export function acquisitionForTarget(fields: readonly AcquisitionField[], target: string): AcquisitionField[] {
  if (target === 'las14') return [...fields];
  if (target === 'las') return fields.filter((f) => f !== 'scannerChannel');
  return [];
}

/** The fields a LAS write of `cloud` to `target` would write as 0. */
export function acquisitionMissing(cloud: AcquisitionHolder, target: string): AcquisitionField[] {
  return acquisitionForTarget(acquisitionNotHeld(cloud), target);
}

/** "scan angle, user data and scanner channel are written as 0", or null when none. */
export function acquisitionLoss(fields: readonly AcquisitionField[]): string | null {
  if (fields.length === 0) return null;
  const names = FIELDS.filter(([f]) => fields.includes(f)).map(([, n]) => n);
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  return `${list} ${names.length === 1 ? 'is' : 'are'} written as 0`;
}

/** How an export of the same source keeps the fields, or '' for an EPT scan, which is not read again. */
function keepAdvice(source: AcquisitionSource | undefined): string {
  if (source?.acquisitionFields) return '';
  return source?.streamedCopc
    ? ' Convert at full resolution with a Keep inside clip box keeps them when this scan is the only one open.'
    : ' Convert at full resolution keeps them where the source can be read again.';
}

/**
 * The warning for a LAS write whose points do not hold acquisition fields the
 * source carries: they are written as 0, and the file says so. `source` picks
 * the advice on how to keep them.
 */
export function acquisitionNotReadEvent(fields: readonly AcquisitionField[], points: number, source?: AcquisitionSource): ConversionEvent | null {
  const loss = acquisitionLoss(fields);
  if (!loss) return null;
  return {
    id: 'acquisition-not-read',
    kind: 'dropped',
    level: 'warn',
    points,
    message: `${loss.charAt(0).toUpperCase()}${loss.slice(1)}: the points written do not hold the source values.${keepAdvice(source)}`,
    acknowledged: false,
  };
}
