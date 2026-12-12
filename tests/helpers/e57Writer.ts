/**
 * e57Writer.ts: builds small multi-scan E57 files in memory for loader specs.
 *
 * Each scan is one CompressedVector section holding a single data packet, with
 * the fields the spec lists. Floats are written as IEEE-754 (single or double)
 * and integers bit-packed LSB-first from the declared minimum, the layout the
 * decoder reads. Pages carry their CRC-32C, so the file passes the same
 * checksum checks a real one does.
 */
import { crc32c } from '../../src/io/e57/crc32c';

const PAGE_SIZE = 1024;
const PAGE_PAYLOAD = PAGE_SIZE - 4;
const HEADER_LEN = 48;
const OFFSET_DIGITS = 9;

export type E57FieldSpec =
  | { name: string; type: 'float'; precision?: 'single' | 'double'; values: readonly number[] }
  | { name: string; type: 'integer'; minimum: number; maximum: number; values: readonly number[] };

export interface E57ScanSpec {
  name: string;
  fields: readonly E57FieldSpec[];
  /** Rotation `[w, x, y, z]` and translation. Omitted: no pose element. */
  pose?: { rotation: readonly [number, number, number, number]; translation: readonly [number, number, number] };
  /** Declared `indexBounds`, for an organized (gridded) scan. */
  indexBounds?: { row: [number, number]; column: [number, number]; return?: [number, number] };
  /** Declared `intensityLimits` as [minimum, maximum]. Omitted: no element. */
  intensityLimits?: readonly [number, number];
  /** Declared `acquisitionStart` / `acquisitionEnd` as GPS seconds. Omitted: no element. */
  acquisitionStart?: number;
  acquisitionEnd?: number;
}

export interface E57FileSpec {
  scans: readonly E57ScanSpec[];
  /** Root `coordinateMetadata` text. Omitted: no element. */
  coordinateMetadata?: string;
  /** Write the coordinate metadata as CDATA (the default) or as escaped text. */
  coordinateMetadataEncoding?: 'cdata' | 'escaped';
}

function logicalToPhysical(logical: number): number {
  return Math.floor(logical / PAGE_PAYLOAD) * PAGE_SIZE + (logical % PAGE_PAYLOAD);
}

function bitWidthFor(min: number, max: number): number {
  const range = max - min;
  if (range <= 0) return 0;
  let bits = 0;
  while (2 ** bits <= range) bits++;
  return bits;
}

function packIntegers(values: readonly number[], min: number, bitWidth: number): Uint8Array {
  const out = new Uint8Array(Math.ceil((values.length * bitWidth) / 8) + 1);
  let bit = 0;
  for (const v of values) {
    const packed = v - min;
    for (let k = 0; k < bitWidth; k++) {
      if (Math.floor(packed / 2 ** k) % 2 === 1) out[bit >> 3] |= 1 << (bit & 7);
      bit++;
    }
  }
  return out;
}

function streamOf(f: E57FieldSpec): Uint8Array {
  if (f.type === 'integer') return packIntegers(f.values, f.minimum, bitWidthFor(f.minimum, f.maximum));
  const width = f.precision === 'single' ? 4 : 8;
  const out = new Uint8Array(f.values.length * width);
  const view = new DataView(out.buffer);
  f.values.forEach((v, i) => (width === 4 ? view.setFloat32(i * 4, v, true) : view.setFloat64(i * 8, v, true)));
  return out;
}

function fieldXml(f: E57FieldSpec): string {
  return f.type === 'integer'
    ? `<${f.name} type="Integer" minimum="${f.minimum}" maximum="${f.maximum}"/>`
    : `<${f.name} type="Float" precision="${f.precision ?? 'double'}"/>`;
}

function escapeText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function recordCountOf(scan: E57ScanSpec): number {
  return scan.fields[0]?.values.length ?? 0;
}

function documentXml(spec: E57FileSpec, offsets: readonly number[]): string {
  const scans = spec.scans.map((scan, s) => {
    const pose = scan.pose
      ? '<pose type="Structure"><rotation type="Structure">' +
        `<w type="Float">${scan.pose.rotation[0]}</w><x type="Float">${scan.pose.rotation[1]}</x>` +
        `<y type="Float">${scan.pose.rotation[2]}</y><z type="Float">${scan.pose.rotation[3]}</z>` +
        '</rotation><translation type="Structure">' +
        `<x type="Float">${scan.pose.translation[0]}</x><y type="Float">${scan.pose.translation[1]}</y>` +
        `<z type="Float">${scan.pose.translation[2]}</z></translation></pose>`
      : '';
    const b = scan.indexBounds;
    const bounds = b
      ? '<indexBounds type="Structure">' +
        `<rowMinimum type="Integer">${b.row[0]}</rowMinimum><rowMaximum type="Integer">${b.row[1]}</rowMaximum>` +
        `<columnMinimum type="Integer">${b.column[0]}</columnMinimum><columnMaximum type="Integer">${b.column[1]}</columnMaximum>` +
        (b.return
          ? `<returnMinimum type="Integer">${b.return[0]}</returnMinimum><returnMaximum type="Integer">${b.return[1]}</returnMaximum>`
          : '') +
        '</indexBounds>'
      : '';
    const il = scan.intensityLimits;
    const limits = il
      ? '<intensityLimits type="Structure">' +
        `<intensityMinimum type="Float">${il[0]}</intensityMinimum><intensityMaximum type="Float">${il[1]}</intensityMaximum>` +
        '</intensityLimits>'
      : '';
    const dateTime = (tag: string, v: number | undefined): string =>
      v === undefined
        ? ''
        : `<${tag} type="Structure"><dateTimeValue type="Float">${v}</dateTimeValue>` +
          `<isAtomicClockReferenced type="Integer">1</isAtomicClockReferenced></${tag}>`;
    return (
      '<vectorChild type="Structure">' +
      `<guid type="String">scan-${s}</guid><name type="String">${scan.name}</name>` +
      dateTime('acquisitionStart', scan.acquisitionStart) +
      dateTime('acquisitionEnd', scan.acquisitionEnd) +
      pose +
      bounds +
      limits +
      `<points type="CompressedVector" fileOffset="${String(offsets[s] ?? 0).padStart(OFFSET_DIGITS, '0')}" recordCount="${recordCountOf(scan)}">` +
      '<prototype type="Structure">' +
      scan.fields.map(fieldXml).join('') +
      '</prototype><codecs type="Vector" allowHeterogeneousChildren="1"/></points></vectorChild>'
    );
  });
  const crs =
    spec.coordinateMetadata === undefined
      ? ''
      : spec.coordinateMetadataEncoding === 'escaped'
        ? `<coordinateMetadata type="String">${escapeText(spec.coordinateMetadata)}</coordinateMetadata>`
        : `<coordinateMetadata type="String"><![CDATA[${spec.coordinateMetadata}]]></coordinateMetadata>`;
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<e57Root type="Structure">' +
    '<formatName type="String">ASTM E57 3D Imaging Data File</formatName>' +
    '<guid type="String">synthetic-file</guid>' +
    crs +
    `<data3D type="Vector" allowHeterogeneousChildren="1">${scans.join('')}</data3D>` +
    '</e57Root>\n'
  );
}

function sectionOf(scan: E57ScanSpec, sectionLogicalStart: number): Uint8Array {
  const streams = scan.fields.map(streamOf);
  const count = streams.length;
  const headerLen = 6 + count * 2;
  const packetLength = headerLen + streams.reduce((a, s) => a + s.length, 0);
  if (packetLength > 65536) throw new Error('e57Writer: one packet holds at most 64 KiB');
  const sectionLength = 32 + packetLength;
  const section = new Uint8Array(sectionLength);
  const dv = new DataView(section.buffer);
  section[0] = 1;
  dv.setBigUint64(8, BigInt(sectionLength), true);
  dv.setBigUint64(16, BigInt(logicalToPhysical(sectionLogicalStart + 32)), true);
  section[32] = 1;
  dv.setUint16(34, packetLength - 1, true);
  dv.setUint16(36, count, true);
  streams.forEach((s, f) => dv.setUint16(38 + f * 2, s.length, true));
  let at = 32 + headerLen;
  for (const s of streams) {
    section.set(s, at);
    at += s.length;
  }
  return section;
}

/** Build the E57 file the spec describes. */
export function buildE57(spec: E57FileSpec): ArrayBuffer {
  const xmlLength = Buffer.byteLength(documentXml(spec, spec.scans.map(() => 0)), 'utf8');
  const starts: number[] = [];
  const sections: Uint8Array[] = [];
  let at = HEADER_LEN + xmlLength;
  for (const scan of spec.scans) {
    // Sections start on an 8-byte logical boundary.
    at = Math.ceil(at / 8) * 8;
    starts.push(at);
    const section = sectionOf(scan, at);
    sections.push(section);
    at += section.length;
  }
  const xmlBytes = Buffer.from(documentXml(spec, starts.map(logicalToPhysical)), 'utf8');
  if (xmlBytes.length !== xmlLength) throw new Error('e57Writer: XML length moved');

  const logicalLength = at;
  const logical = new Uint8Array(logicalLength);
  const hv = new DataView(logical.buffer);
  const SIGNATURE = 'ASTM-E57';
  for (let i = 0; i < SIGNATURE.length; i++) logical[i] = SIGNATURE.charCodeAt(i);
  hv.setUint32(8, 1, true);
  hv.setUint32(12, 0, true);
  hv.setBigUint64(24, BigInt(logicalToPhysical(HEADER_LEN)), true);
  hv.setBigUint64(32, BigInt(xmlBytes.length), true);
  hv.setBigUint64(40, BigInt(PAGE_SIZE), true);
  logical.set(xmlBytes, HEADER_LEN);
  sections.forEach((s, i) => logical.set(s, starts[i]!));

  const pageCount = Math.ceil(logicalLength / PAGE_PAYLOAD);
  hv.setBigUint64(16, BigInt(pageCount * PAGE_SIZE), true);
  const physical = new Uint8Array(pageCount * PAGE_SIZE);
  for (let p = 0; p < pageCount; p++) {
    const dst = physical.subarray(p * PAGE_SIZE, (p + 1) * PAGE_SIZE);
    dst.set(logical.subarray(p * PAGE_PAYLOAD, (p + 1) * PAGE_PAYLOAD), 0);
    new DataView(dst.buffer, dst.byteOffset + PAGE_PAYLOAD, 4).setUint32(0, crc32c(dst, 0, PAGE_PAYLOAD), false);
  }
  return physical.buffer;
}
