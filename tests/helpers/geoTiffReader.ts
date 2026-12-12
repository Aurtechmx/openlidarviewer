/**
 * A small, independent GeoTIFF reader for tests: little-endian classic TIFF,
 * uncompressed strips, Float32 or UInt8 samples. It reads what the DEM
 * writer stores (dimensions, every sample, GDAL_NODATA, pixel scale, tie
 * point and the GeoKey directory) without any of the writer's code, so a
 * test can compare the bytes against the values it expects on any machine.
 */

export interface GeoTiffRead {
  readonly width: number;
  readonly height: number;
  readonly samplesPerPixel: number;
  readonly sampleFormat: 'float32' | 'uint8' | 'uint32';
  /** Samples in file order: row 0 is the north edge, bands interleaved per pixel. */
  readonly samples: Float64Array;
  readonly noData: number | null;
  readonly pixelScale: readonly number[] | null;
  readonly tiePoint: readonly number[] | null;
  /** GeoKey id to its value: a number, or a number list for doubles. */
  readonly geoKeys: ReadonlyMap<number, number | readonly number[] | string>;
}

/** Horizontal and vertical GeoKeys the DEM writer uses. */
export const GEOKEY = {
  GTModelType: 1024,
  GTRasterType: 1025,
  GeographicType: 2048,
  ProjectedCSType: 3072,
  VerticalCSType: 4096,
  VerticalUnits: 4099,
} as const;

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 11: 4, 12: 8, 16: 8 };

export function readGeoTiff(bytes: Uint8Array): GeoTiffRead {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] !== 0x49 || bytes[1] !== 0x49) throw new Error('readGeoTiff: not a little-endian TIFF');
  if (dv.getUint16(2, true) !== 42) throw new Error('readGeoTiff: not a classic TIFF');
  const ifd = dv.getUint32(4, true);
  const count = dv.getUint16(ifd, true);
  const tags = new Map<number, number[]>();
  const ascii = new Map<number, string>();
  for (let e = 0; e < count; e++) {
    const at = ifd + 2 + e * 12;
    const tag = dv.getUint16(at, true);
    const type = dv.getUint16(at + 2, true);
    const n = dv.getUint32(at + 4, true);
    const size = (TYPE_SIZE[type] ?? 1) * n;
    const off = size <= 4 ? at + 8 : dv.getUint32(at + 8, true);
    if (type === 2) {
      ascii.set(tag, new TextDecoder().decode(bytes.subarray(off, off + n)).replace(/\0+$/, ''));
      continue;
    }
    const vals: number[] = [];
    for (let k = 0; k < n; k++) {
      if (type === 1) vals.push(dv.getUint8(off + k));
      else if (type === 3) vals.push(dv.getUint16(off + 2 * k, true));
      else if (type === 4) vals.push(dv.getUint32(off + 4 * k, true));
      else if (type === 11) vals.push(dv.getFloat32(off + 4 * k, true));
      else if (type === 12) vals.push(dv.getFloat64(off + 8 * k, true));
      else throw new Error(`readGeoTiff: tag ${tag} has unsupported type ${type}`);
    }
    tags.set(tag, vals);
  }
  const one = (t: number): number => {
    const v = tags.get(t);
    if (!v || v.length === 0) throw new Error(`readGeoTiff: missing tag ${t}`);
    return v[0];
  };
  const width = one(256);
  const height = one(257);
  if ((tags.get(259)?.[0] ?? 1) !== 1) throw new Error('readGeoTiff: compressed data is not supported');
  const spp = tags.get(277)?.[0] ?? 1;
  const bits = one(258);
  const fmt = tags.get(339)?.[0] ?? 1;
  const sampleFormat = fmt === 3 && bits === 32 ? 'float32' : fmt === 1 && bits === 8 ? 'uint8' : fmt === 1 && bits === 32 ? 'uint32' : null;
  if (!sampleFormat) throw new Error(`readGeoTiff: unsupported samples (format ${fmt}, ${bits} bits)`);
  const offsets = tags.get(273)!;
  const counts = tags.get(279)!;
  const total = width * height * spp;
  const samples = new Float64Array(total);
  let k = 0;
  for (let s = 0; s < offsets.length && k < total; s++) {
    const end = offsets[s] + counts[s];
    for (let o = offsets[s]; o < end && k < total;) {
      if (sampleFormat === 'float32') { samples[k++] = dv.getFloat32(o, true); o += 4; }
      else if (sampleFormat === 'uint32') { samples[k++] = dv.getUint32(o, true); o += 4; }
      else { samples[k++] = dv.getUint8(o); o += 1; }
    }
  }
  if (k !== total) throw new Error(`readGeoTiff: strips hold ${k} of ${total} samples`);

  const geoKeys = new Map<number, number | readonly number[] | string>();
  const dir = tags.get(34735);
  if (dir) {
    const doubles = tags.get(34736) ?? [];
    const asciiParams = ascii.get(34737) ?? '';
    for (let i = 4; i + 3 < dir.length && (i - 4) / 4 < dir[3]; i += 4) {
      const [id, loc, n, value] = [dir[i], dir[i + 1], dir[i + 2], dir[i + 3]];
      if (loc === 0) geoKeys.set(id, value);
      else if (loc === 34736) geoKeys.set(id, doubles.slice(value, value + n));
      else if (loc === 34737) geoKeys.set(id, asciiParams.slice(value, value + n).replace(/\|$/, ''));
    }
  }
  const nd = ascii.get(42113);
  return {
    width, height, samplesPerPixel: spp, sampleFormat, samples,
    noData: nd != null && nd.trim() !== '' ? Number(nd) : null,
    pixelScale: tags.get(33550) ?? null,
    tiePoint: tags.get(33922) ?? null,
    geoKeys,
  };
}
