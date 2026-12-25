/**
 * spectralLoss.ts: the near-infrared, RGB and waveform values an export would
 * not carry, named before anything is written. The panels, the converter and
 * the written file's provenance use these words.
 *
 * Pure: no DOM, no I/O.
 */
import type { ChannelGap, SourceAlphaFacts, SourceIntensityFacts, SourceSpectral } from '../io/sourceSpectral';
import { CRS_RECORDS_NOT_READ } from '../geo/CoordinateTypes';
import { acquisitionLoss, type AcquisitionField } from './acquisitionFields';

/** The label of the control that sets `allowSpectralLoss`. */
export const SPECTRAL_LOSS_OPT_IN = 'Allow a reduced copy without all stored source values';
/** The batch converter's hint, where the files are not read yet. */
export const SPECTRAL_LOSS_BATCH_HINT =
  'LAS 1.4 keeps RGB, NIR and extra bytes as stored. LAS 1.2 and XYZ have no NIR. ASC has no colour. LAS 1.2 keeps intensity only as whole numbers 0 to 65535 and cannot mark an intensity, colour or GPS time missing. Only LAS keeps per-point GPS time and the per-point time of an E57. No output keeps waveform data, colour transparency or a PLY vertex property the viewer does not read. No output keeps a channel only some scans of an E57 carry where no missing marker exists. Unticked, a file that would lose any of these is refused.';

/**
 * The line a file's provenance carries for a validity field not yet confirmed
 * as flags across the whole file. `fieldKept`: the field's own bytes are
 * written too (a LAS 1.4 crop that keeps the Extra Bytes). Otherwise the
 * field is not written at all (the display sample holds no stored Extra
 * Bytes, and LAS 1.2 and the text formats write none), and the line says so.
 */
export function validityUnconfirmedLine(field: string, fieldKept: boolean): string {
  return fieldKept
    ? `${field}: flags not yet confirmed across the whole file; values written as stored, missing-sample flags not applied, field kept as stored`
    : `${field}: flags not yet confirmed across the whole file; field not written, missing-sample flags not applied`;
}

/** The Export panel's line for the same field; `fieldKept` as for {@link validityUnconfirmedLine}. */
export function validityUnconfirmedPanelLine(field: string, fieldKept: boolean): string {
  return fieldKept
    ? `${field}: missing-sample flags not yet confirmed across the whole file. Until they are, values are written as stored and the flags are not applied.`
    : `${field}: missing-sample flags not yet confirmed across the whole file. The field is not written and the flags are not applied.`;
}

/**
 * The validity fields the Export panel names as not yet confirmed.
 * `fullDecode`: the export decodes the whole local file again, which reads as
 * flags the fields a sampled load left unconfirmed; a field the file itself
 * declares unconfirmed stays.
 */
export function validityUnconfirmedShown(
  spectral: Pick<SourceSpectral, 'validityUnconfirmed' | 'validityUnconfirmedBySample'> | null | undefined,
  fullDecode: boolean,
): readonly string[] {
  const all = spectral?.validityUnconfirmed ?? [];
  if (!fullDecode) return all;
  const bySample = spectral?.validityUnconfirmedBySample ?? [];
  return all.filter((f) => !bySample.includes(f));
}

/**
 * One sentence, without its full stop, per header record of the source that
 * could not be read, for the Export panel and the written file.
 * `writesClasses`: the output holds class codes, which the descriptions name.
 */
export function recordsNotReadLines(spectral: Pick<SourceSpectral, 'recordsNotRead'> | null | undefined, writesClasses: boolean): string[] {
  const unread = spectral?.recordsNotRead ?? [];
  return [
    ...(unread.includes('crs') ? [CRS_RECORDS_NOT_READ] : []),
    ...(unread.includes('extra-bytes')
      ? ["The source's Extra Bytes record could not be read: its field names are not known, and missing-sample flags, if it has any, are not applied"]
      : []),
    ...(writesClasses && unread.includes('class-descriptions')
      ? ["The source's class descriptions, if it has any, could not be read and are not written"]
      : []),
    ...(writesClasses && unread.includes('class-record')
      ? ['The source has a class description record that could not be read (it is not the standard 4,096 bytes, or the 4,080 of LAS 1.2), so its class names are not written']
      : []),
  ];
}

/**
 * The loss named for a streamed scan's RGB read again from its file, whose
 * stored depth is known only once the read is done. It may turn out to lose
 * nothing, so a refusal for it alone is not certain.
 */
export const RGB_DEPTH_UNKNOWN_LOSS = 'RGB stored with more than 8 bits of detail is reduced to 8 bits';

type SpectralTarget = 'las14' | 'las' | 'laz' | 'xyz' | 'asc' | 'csv' | 'ply' | 'obj';

/** Which stored channels the points to be written still hold. */
interface HeldChannels {
  readonly rgb16?: unknown;
  readonly nir?: unknown;
  readonly extraBytes?: unknown;
  /** The measured intensity values (see `PointCloud.sourceIntensity`). */
  readonly sourceIntensity?: unknown;
  /** Points to be written whose intensity is missing; overrides the source's count. */
  readonly intensityMissing?: number;
  /** Points to be written whose colour is missing; overrides the source's count. LAS 1.2, PLY and OBJ cannot mark one. */
  readonly colourMissing?: number;
  /** Points to be written whose GPS time is invalid; overrides the source's count. LAS 1.2 cannot mark one. */
  readonly timeMissing?: number;
  /** Points to be written whose `gps_time_valid` flag is no-data; overrides the source's count. LAS 1.2 drops the flag. */
  readonly timeUnknown?: number;
}

/** The stored channels a loaded cloud can hold. */
export interface StoredColumns {
  readonly rgb16?: unknown;
  readonly nir?: unknown;
  readonly extraBytes?: unknown;
  readonly sourceIntensity?: unknown;
}

/**
 * The stored channels the points an export writes will hold: those of the
 * loaded cloud, and with `rereads` those the source records bring. A colour
 * stored in more than 16 bits is not brought back.
 */
export function storedChannelsHeld(columns: StoredColumns | null | undefined, rereads: boolean, source: SourceSpectral | null | undefined): Required<StoredColumns> {
  return {
    rgb16: columns?.rgb16 != null || (rereads && !source?.rgbStored),
    nir: columns?.nir != null || rereads,
    extraBytes: columns?.extraBytes != null || rereads,
    sourceIntensity: columns?.sourceIntensity != null || rereads,
  };
}

const pointsText = (k: number): string => `${k.toLocaleString('en-US')} point${k === 1 ? '' : 's'}`;

const CHANNEL_GAP_WORDS: Record<ChannelGap['channel'], string> = {
  'return numbers': 'return number and number of returns',
  normals: 'surface normals',
};

/** The phrase for a measured channel the loaded cloud holds for no point. */
function channelGapLoss(g: ChannelGap): string {
  return `the ${CHANNEL_GAP_WORDS[g.channel]} measured on ${pointsText(g.measured)} ${g.measured === 1 ? 'is' : 'are'} not written: ` +
    `${pointsText(g.without)} come from scans without them, and the merged cloud does not hold the channel for some points only`;
}

/** The phrase for a measured intensity written as 16-bit integers. */
function intensityLoss(f: SourceIntensityFacts): string {
  const parts = [
    f.clamped > 0 ? `${pointsText(f.clamped)} clamped to 0 to 65535` : '',
    f.rounded > 0 ? `${pointsText(f.rounded)} rounded to whole numbers` : '',
  ].filter(Boolean).join(' and ');
  const scale = f.normalised ? 'normalised per scan' : f.scale === 1 ? 'stored as raw values' : `scaled \u00d7${f.scale}`;
  const shift = f.offset ? `shifted by +${f.offset}, then ` : '';
  return `measured intensity is written as 16-bit integers (${[shift + scale, parts].filter(Boolean).join('; ')})`;
}

/** The phrase for transparency no output writes, with what it is when the source says. */
function alphaLoss(f: SourceAlphaFacts | undefined): string {
  const base = 'transparency (alpha) is not written';
  if (!f) return base;
  const parts = [
    f.translucent ? `${pointsText(f.translucent)} see-through` : '',
    f.masked ? `${pointsText(f.masked)} that the material's alpha cutoff hides are written as visible points` : '',
    f.textureNotRead ? `the base colour texture's alpha was not read for ${pointsText(f.textureNotRead)}` : '',
  ].filter(Boolean);
  if (parts.length === 0) return base;
  const from = f.vertexAlpha && f.materialOpacity
    ? 'vertex colour alpha and material opacity'
    : f.materialOpacity ? 'material opacity' : f.vertexAlpha ? 'vertex colour alpha' : '';
  return `${base} (${from && (f.translucent || f.masked) ? `from ${from}: ` : ''}${parts.join(', ')})`;
}

/** The phrase for declared source fields the cloud does not keep. */
function notKeptLoss(names: readonly string[]): string {
  const one = names.length === 1;
  return `the source field${one ? '' : 's'} ${names.join(', ')} ${one ? 'is' : 'are'} not kept, so ${one ? 'it is' : 'they are'} not written`;
}

/**
 * "label is not written, and intensity_valid is written from the missing-sample
 * flags when a written point is marked missing". `unnamed`: bytes per point no
 * named field covers, which are not written either.
 */
function extraBytesSplit(fields: readonly string[], fromFlags: readonly string[], unnamed: number): string {
  const list = (names: readonly string[]): string =>
    names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const lost = [
    ...fields.filter((f) => !fromFlags.includes(f)),
    ...(unnamed > 0 ? [`${unnamed} byte${unnamed === 1 ? '' : 's'} with no field name`] : []),
  ];
  const again = `${list(fromFlags)} ${fromFlags.length === 1 ? 'is' : 'are'} written from the missing-sample flags when a written point is marked missing`;
  return lost.length === 0 ? again : `${list(lost)} ${lost.length > 1 || unnamed > 1 ? 'are' : 'is'} not written, and ${again}`;
}

/**
 * One stored value or precision the output would not carry: the phrase the
 * panels, the converter and the file use, and the same loss as data
 * (`lossDetails.ts` adds the counts and the rules). `count`: the points
 * affected, 'all' for every written point, null when it is not known.
 * `fields`: the names of the source fields it covers.
 */
export interface SpectralLossFact {
  readonly text: string;
  readonly code: string;
  readonly count: number | 'all' | null;
  readonly fields?: readonly string[];
}

/**
 * Every {@link SpectralLossFact} of a write, in the order the sentence lists
 * them. `acquisition` lists the acquisition fields a LAS write would write as
 * 0 because the points to be written do not hold them.
 */
export function spectralLossFacts(
  source: SourceSpectral | null | undefined,
  held: HeldChannels,
  target: SpectralTarget,
  acquisition: readonly AcquisitionField[] = [],
): SpectralLossFact[] {
  const facts: SpectralLossFact[] = [];
  const add = (code: string, count: SpectralLossFact['count'], text: string, fields?: readonly string[]): void => {
    facts.push({ code, count, text, ...(fields ? { fields } : {}) });
  };
  const acq = acquisitionLoss(acquisition);
  const las = target === 'las14' || target === 'las' || target === 'laz';
  const las12 = target === 'las' || target === 'laz';
  if (source?.nir && !(held.nir && target === 'las14')) add('spectral.nir.dropped', 'all', 'near-infrared (NIR) is not written');
  if (source?.rgb) {
    if (target === 'asc') add('spectral.rgb.omitted', 'all', 'RGB is not written');
    else if (las ? !held.rgb16 : source.rgb !== 'low-byte') {
      // A streamed scan read again from its file (a full-resolution crop)
      // writes from the stored values, as a LAS load does.
      if (source.rgb === 'low-byte') add('spectral.rgb.rescaled', 'all', '8-bit RGB stored in the low byte is written multiplied by 257');
      else if (source.rgb === 'unknown') {
        // Read again from the file, a stream's stored depth is known only
        // once the read is done: values of 8 bits, or 8 bits scaled by
        // 257, lose nothing, and a value above 255 alone does not tell.
        add('spectral.rgb.depth-reduced', null, held.rgb16
          ? RGB_DEPTH_UNKNOWN_LOSS
          : 'RGB is written from 8-bit display colours, not the stored 16-bit values');
      } else add('spectral.rgb.depth-reduced', 'all', `${source.rgbStored ?? '16-bit'} RGB is reduced to 8 bits`);
    }
  }
  if (source?.waveform) add('waveform.omitted', 'all', 'waveform packet references are not written');
  if (source?.alpha) {
    const f = source.alphaFacts;
    const known = (f?.translucent ?? 0) + (f?.masked ?? 0);
    add('alpha.omitted', f && !f.textureNotRead && known > 0 ? known : null, alphaLoss(f));
  }
  // No output writes a field the cloud never kept.
  if (source?.fieldsNotKept && source.fieldsNotKept.length > 0) add('source-field.omitted', 'all', notKeptLoss(source.fieldsNotKept), source.fieldsNotKept);
  if (source?.extraBytes && !(held.extraBytes && target === 'las14')) {
    const fields = source.extraBytesFields ?? [];
    const named = fields.length > 0 ? `: ${fields.join(', ')}` : '';
    // LAS 1.4 writes a validity field the whole file holds as flags again from
    // the points' missing-sample flags; only the other fields are lost.
    const fromFlags = target === 'las14' ? source.extraBytesFromFlags ?? [] : [];
    add('extra-bytes.omitted', 'all', fromFlags.length === 0
      ? `${source.extraBytes} extra bytes per point (LASF_Spec record 4${named}) are not written`
      : `${source.extraBytes} extra bytes per point (LASF_Spec record 4${named}) are not written as stored: ${extraBytesSplit(fields, fromFlags, source.extraBytesUnnamed ?? 0)}`,
    fields);
  }
  // Only LAS has a GPS time field (E57 point time, or LAS, LAZ and COPC records with a time).
  if (source?.pointTime && !las) add('acquisition.gps-time.omitted', 'all', 'per-point GPS time is not written (LAS 1.2 and LAS 1.4 keep it)');
  // LAS 1.4 keeps the measured values in an Extra Bytes field and ASC writes
  // them, when the points still hold them.
  if (source?.intensity && (las || target === 'asc') && !(held.sourceIntensity && (target === 'las14' || target === 'asc'))) {
    const changed = source.intensity.clamped + source.intensity.rounded;
    add('intensity.measured.reduced', changed > 0 ? changed : 'all', intensityLoss(source.intensity));
  }
  // LAS 1.2, PLY and OBJ cannot mark a missing colour: the whole file is written without colour.
  const noColour = held.colourMissing ?? source?.colourMissing ?? 0;
  const meshFormat = target === 'ply' || target === 'obj' ? target.toUpperCase() : null;
  const colourFormat = las12 ? 'LAS 1.2' : meshFormat;
  if (noColour > 0 && colourFormat) {
    add('spectral.rgb.omitted', 'all', `colour is left out of the whole file because ${pointsText(noColour)} ${noColour === 1 ? 'has' : 'have'} no colour measurement, which ${colourFormat} cannot mark (LAS 1.4, XYZ and CSV can)`);
  }
  // LAS 1.2 has no way to mark one intensity missing: the field holds 0.
  const missing = held.intensityMissing ?? source?.intensityMissing ?? 0;
  if (missing > 0 && las12) {
    add('intensity.missing-marker', missing, `${pointsText(missing)} with no intensity measurement ${missing === 1 ? 'is' : 'are'} written with intensity 0, which LAS 1.2 cannot mark as missing (LAS 1.4 and ASC can)`);
  }
  // Nor a GPS time the source marks invalid: the field holds what the points
  // hold (the stored time of a LAS or COPC record, 0 for an E57 point).
  const badTime = held.timeMissing ?? source?.timeMissing ?? 0;
  if (badTime > 0 && las12) {
    add('acquisition.gps-time.missing-marker', badTime, `${pointsText(badTime)} with no valid GPS time ${badTime === 1 ? 'is' : 'are'} written with the time value ${badTime === 1 ? 'it holds' : 'they hold'}, which LAS 1.2 cannot mark as invalid (LAS 1.4 can)`);
  }
  // Nor a time the source flags as not known: LAS 1.2 drops the flag, so a reader takes the time as valid.
  const unknownTime = held.timeUnknown ?? source?.timeUnknown ?? 0;
  if (unknownTime > 0 && las12) {
    add('acquisition.gps-time.unknown-marker', unknownTime, `${pointsText(unknownTime)} whose GPS time the source flags as not known (gps_time_valid no-data) ${unknownTime === 1 ? 'is' : 'are'} written with the stored time, which LAS 1.2 cannot mark as not known (LAS 1.4 can)`);
  }
  // Only LAS writes return numbers, and no point output writes normals, so a
  // channel some scans lack is a loss only where the output would carry it.
  for (const g of source?.channelGaps ?? []) if (las && g.channel === 'return numbers') add('returns.omitted', g.measured, channelGapLoss(g));
  if (acq) add('acquisition.not-read', 'all', acq, acquisition);
  return facts;
}

/** The phrases of {@link spectralLossFacts}; empty when nothing is lost. */
export function spectralLosses(
  source: SourceSpectral | null | undefined,
  held: HeldChannels,
  target: SpectralTarget,
  acquisition: readonly AcquisitionField[] = [],
): string[] {
  return spectralLossFacts(source, held, target, acquisition).map((f) => f.text);
}

export function spectralLossSentence(losses: readonly string[]): string {
  const text = losses.join('; ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

/** The converter's refusal when the loss was not allowed. */
export function spectralLossRefusal(losses: readonly string[]): string {
  return `The file was not written. ${spectralLossSentence(losses)} Tick "${SPECTRAL_LOSS_OPT_IN}" to write a reduced copy.`;
}
