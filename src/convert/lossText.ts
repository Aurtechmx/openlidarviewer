/**
 * lossText.ts: the words for the field codes and the ways to keep a value that
 * `lossDetails.ts` states as data. Kept apart from the rules, so a wording
 * change never changes what is refused.
 *
 * Pure text. No DOM, no I/O.
 */

import type { LossDetail, LossRemedy } from './lossDetails';
import type { ConversionEventKind } from './conversionEvents';

/** What each field code means, as a phrase that starts a line. */
const LABELS: Readonly<Record<string, string>> = {
  'spectral.nir.dropped': 'Near-infrared not written',
  'spectral.rgb.omitted': 'Colour not written',
  'spectral.rgb.depth-reduced': '16-bit RGB reduced to 8 bits',
  'spectral.rgb.rescaled': 'Low-byte RGB written multiplied by 257',
  'waveform.omitted': 'Waveform packet references not written',
  'alpha.omitted': 'Transparency not written',
  'source-field.omitted': 'Source fields not written',
  'extra-bytes.omitted': 'Extra bytes not written',
  'extra-bytes.field-renamed': 'Extra bytes field renamed',
  'extra-bytes.validity-unconfirmed': 'Missing-sample flags not confirmed',
  'intensity.omitted': 'Intensity not written',
  'intensity.measured.reduced': 'Measured intensity written as whole numbers 0 to 65535',
  'intensity.measured.extra-bytes': 'Measured intensity kept in an extra bytes field',
  'intensity.missing-marker': 'Missing intensity written as 0 with no marker',
  'intensity.missing.extra-bytes': 'Missing intensity marked in an extra bytes field',
  'intensity.missing.overwritten': 'Stored intensity of samples marked missing replaced',
  'missing-samples.marked': 'Missing samples marked in the file',
  'spectral.rgb.missing-overwritten': 'Stored colour of samples marked missing replaced',
  'acquisition.gps-time.omitted': 'GPS time not written',
  'acquisition.gps-time.missing-marker': 'Invalid GPS time written with no marker',
  'acquisition.gps-time.unknown-marker': 'GPS time flagged as not known written with no marker',
  'acquisition.gps-time.missing.extra-bytes': 'Invalid GPS time marked in an extra bytes field',
  'acquisition.gps-time.type-assumed': 'GPS time type not stated by the source, declared as Adjusted Standard GPS Time',
  'acquisition.scan-angle.clipped': 'Scan angle clipped to 90 degrees',
  'acquisition.scan-angle.clipped-180': 'Scan angle clipped to 180 degrees',
  'acquisition.scan-angle.rounded': 'Scan angle rounded to whole degrees',
  'acquisition.scan-angle.stepped': 'Scan angle written in 0.006 degree steps',
  'acquisition.scan-angle.omitted': 'Scan angle not written',
  'acquisition.scan-angle.not-read': 'Scan angle written as 0',
  'acquisition.user-data.omitted': 'User data not written',
  'acquisition.user-data.not-read': 'User data written as 0',
  'acquisition.scanner-channel.omitted': 'Scanner channel not written',
  'acquisition.scanner-channel.not-read': 'Scanner channel written as 0',
  'acquisition.scan-direction.omitted': 'Scan direction and edge of flight line not written',
  'acquisition.scan-direction.not-read': 'Scan direction written as 0',
  'acquisition.edge-of-flight-line.not-read': 'Edge of flight line written as 0',
  'acquisition.point-source-id.omitted': 'Point source id not written',
  'classification.codes.omitted': 'Classes not written',
  'classification.codes.wrapped': 'Classes above 31 written as another class',
  'classification.flags.omitted': 'Class flags not written',
  'classification.overlap-flag.omitted': 'Overlap flag not written',
  'classification.meaning': 'Class numbers that mean something else in the output',
  'classification.translated': 'Legacy classes 8 and 12 written as a flag',
  'classification.description': 'Class descriptions not written',
  'returns.omitted': 'Return numbers not written',
  'returns.number.clamped': 'Return numbers above 5 written as 5',
  'returns.number.clamped-15': 'Return numbers above 15 written as 15',
  'returns.zero.raised': 'Return number 0 written as 1',
  'returns.synthetic-declaration.omitted': 'Declaration that return numbers are generated not written',
  'coordinates.rounded': 'Coordinates rounded to the output step',
  'coordinates.reprojected': 'Coordinates computed in the target CRS',
  'coordinates.axes.rotated': 'Y-up axes rotated to Z-up',
  'normals.omitted': 'Surface normals not written',
  'points.not-included': 'Source points not in the output',
  'streamed-channel.omitted': 'Channels some loaded chunks lack not written',
  crs: 'Coordinate system or height unit not stated as the source states it',
  'crs.assigned': 'Coordinate system assigned without moving points',
  'crs.replaced': 'Source coordinate system replaced by the EPSG code given',
  'crs.record.omitted': 'Coordinate system not recorded',
  'crs.code.omitted': 'EPSG code of the source not written: it is defined in degrees, and the coordinates are not degrees',
  'crs.name.omitted': 'Name the source gives its coordinate system not written, only its EPSG code or the definition of that code',
  'crs.wkt.replaced': 'Source WKT not written, only its EPSG code or the definition of that code',
  'crs.unit.omitted': 'Horizontal unit not stated as the source states it',
  'crs.vertical.assumed': 'Height unit or vertical CRS not stated as the source states it',
  'crs.vertical.code-replaced': 'Vertical CRS code written as the code of the same datum in the height unit',
  'crs.datum-shift.approximate': 'Datum shift approximate',
  'source.not-read': 'Fields of this file',
};

/** The phrase for a field code; a class code is named after its family. */
export function lossLabel(fieldCode: string): string {
  const known = LABELS[fieldCode];
  if (known) return known;
  const c = /\.class-(\d+)$/.exec(fieldCode)?.[1];
  if (c !== undefined) {
    if (fieldCode.startsWith('classification.translated.')) return `Class ${c} written as a flag`;
    if (fieldCode.startsWith('classification.meaning.')) return `Class ${c} read with another meaning`;
    if (fieldCode.startsWith('classification.description.')) return `Description of class ${c} not written`;
  }
  return fieldCode;
}

/** Whether a field code has words of its own. */
export function hasLossLabel(fieldCode: string): boolean {
  return lossLabel(fieldCode) !== fieldCode;
}

export const LOSS_KIND_WORD: Readonly<Record<ConversionEventKind, string>> = {
  translated: 'Translated',
  reinterpreted: 'Reinterpreted',
  dropped: 'Dropped',
  clipped: 'Clipped',
  quantised: 'Rounded',
};

const REMEDY: Readonly<Record<LossRemedy, string>> = {
  'use-las14': 'LAS 1.4 keeps it.',
  'use-full-resolution': 'Converting the source file at full resolution keeps it where the file can be read again.',
  'include-classification': 'Include the classification to keep it.',
  'use-las14-with-classes': 'LAS 1.4 keeps it when the classification is included.',
  'use-las12': 'LAS 1.2 keeps it.',
  'keep-crs': 'Choose Keep to leave the source record unchanged.',
  'keep-source': 'No output here keeps it: keep the source file.',
  none: 'Can be undone from the written file.',
};

export function remedyText(remedy: LossRemedy): string {
  return REMEDY[remedy];
}

/** "1,204 points", "1 record", "whole file", or that the count is not known. */
export function countText(d: Pick<LossDetail, 'count' | 'countBasis' | 'certainty'>): string {
  if (d.countBasis === 'file') return 'whole file';
  if (d.count === null) return d.certainty === 'pending' ? 'not settled' : 'count not known';
  const unit = d.countBasis === 'records' ? 'record' : 'point';
  return `${d.count.toLocaleString('en-US')} ${unit}${d.count === 1 ? '' : 's'}`;
}

/** What the lists do not look at, said wherever a list is shown or saved. */
export const LOSS_NOT_ASSESSED: readonly string[] = [
  'Header records other than the CRS, class descriptions and extra bytes are not carried to the output and are not counted.',
  'A coordinate system name that is another spelling, or a part, of the name of its EPSG code is not counted.',
  'Rounding made when the source was read into 32-bit positions is not counted.',
  'The metres that the E57 and glTF specifications give are not counted when an output leaves the unit out.',
  'Fields the reader does not recognise are listed only for formats whose reader reports them.',
];
