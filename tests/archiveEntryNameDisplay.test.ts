/**
 * Archive entry names shown in a refusal: control and invisible characters
 * show as U+FFFD and a long name is cut, in the tar reader, the ZIP reader and
 * the exactly-one-scan rule. A name refused as unsafe is not shown at all.
 */
import { describe, expect, it } from 'vitest';
import { crc32 } from '../src/convert/zipStore';
import { displayEntryName, MAX_DISPLAY_NAME_CHARS } from '../src/export/safeText';
import { MAX_SCAN_FILE_NAME_CHARS, pickOneScan, scanFileName } from '../src/io/archivePick';
import { LoadError } from '../src/io/loadErrors';
import { readTarEntries, TarReadError } from '../src/io/tarRead';
import { scanFromTar } from '../src/io/untarScan';
import { scanFromZip, zipScanTooLargeMessage } from '../src/io/unzipScan';
import { readZipDirectory, ZipReadError } from '../src/io/zipRead';
import { tarOf, type TarTestEntry } from './helpers/tarBuild';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);

/** Controls, line separators, bidi controls, zero-width characters, soft hyphen and BOM. */
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/;
/** One shown name is at most 121 characters; a message names one or a short list. */
const MAX_MESSAGE = 1000;

const LONG = `${'x'.repeat(60_000)}.las`;
/** Names that pass the unsafe-name check only when they hold no hidden character. */
const HOSTILE: Record<string, string> = {
  rlo: 'scan\u202esal.gpj.las',
  newline: 'a\nForged line.las',
  c1: 'a\u0085b\u009bc.las',
  zeroWidth: 'a\u200bb\u2060c.las',
};

function expectShown(message: string): void {
  expect(message).not.toMatch(HIDDEN);
  expect(message.length).toBeLessThan(MAX_MESSAGE);
}

async function thrown(p: Promise<unknown>): Promise<Error> {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  return err as Error;
}

describe('displayEntryName', () => {
  it('replaces hidden characters and keeps a short name whole', () => {
    expect(displayEntryName('a\u202eb\nc\u0085d\u200be')).toBe('a\ufffdb\ufffdc\ufffdd\ufffde');
    expect(displayEntryName('site/tile 01.las')).toBe('site/tile 01.las');
    const exact = 'y'.repeat(MAX_DISPLAY_NAME_CHARS);
    expect(displayEntryName(exact)).toBe(exact);
  });

  it('cuts a long name with an ellipsis, keeping whole code points', () => {
    const cut = displayEntryName(LONG);
    expect(cut).toBe(`${'x'.repeat(MAX_DISPLAY_NAME_CHARS)}\u2026`);
    const astral = `${'x'.repeat(MAX_DISPLAY_NAME_CHARS - 1)}\u{1f600}tail`;
    expect(displayEntryName(astral)).toBe(`${'x'.repeat(MAX_DISPLAY_NAME_CHARS - 1)}\u2026`);
  });
});

describe('names that show as nothing beyond the unsafe-name classes', () => {
  it('replaces the grapheme joiner, variation selectors, annotation and tag characters', () => {
    expect(displayEntryName('a\u034fb\ufe0fc\ufff9d\u{e0041}e\u3164f.las')).toBe('a\ufffdb\ufffdc\ufffdd\ufffde\ufffdf.las');
    for (const hidden of ['\u180b', '\u180f', '\u2065', '\u206a', '\u206f', '\u2800', '\u{1bca0}', '\u{1d173}', '\u{e0100}', '\u{e01ef}']) {
      expect(displayEntryName(`a${hidden}b.las`)).toBe('a\ufffdb.las');
    }
    expect(displayEntryName('caf\u00e9 \u{1f600}.las')).toBe('caf\u00e9 \u{1f600}.las');
  });
});

describe('the name of the scan opened from an archive', () => {
  it('keeps a short base name whole and cuts a long one before its extension', () => {
    expect(scanFileName('site/tile 01.las')).toBe('tile 01.las');
    const cut = scanFileName(`dir/${LONG}`);
    expect(cut.length).toBe(MAX_SCAN_FILE_NAME_CHARS);
    expect(cut).toMatch(/\u2026x{24}\.las$/);
    expect(scanFileName('z'.repeat(200))).toBe(`${'z'.repeat(MAX_SCAN_FILE_NAME_CHARS - 25)}\u2026${'z'.repeat(24)}`);
  });

  it('keeps names that differ only at the end apart, and ".copc.laz" whole', () => {
    const a = scanFileName(`${'a'.repeat(130)}_A.las`), b = scanFileName(`${'a'.repeat(130)}_B.las`);
    expect(a).not.toBe(b);
    expect(a.endsWith('_A.las')).toBe(true);
    const copc = scanFileName(`${'a'.repeat(130)}.copc.laz`);
    expect(copc.length).toBe(MAX_SCAN_FILE_NAME_CHARS);
    expect(copc).toMatch(/\u2026a{24}\.copc\.laz$/);
  });

  it('never cuts inside a character', () => {
    for (const shift of ['', 'x', 'xx']) {
      expect(scanFileName(`${shift}${'\u{1f600}'.repeat(100)}${shift}y.las`)).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
    }
  });

  it('gives a tar scan with a 60,000-character name a short name that keeps its extension', async () => {
    const las = new Uint8Array(400);
    const out = await scanFromTar(new File([tarOf([{ name: 'short', pax: { path: LONG }, data: las }]) as BlobPart], 'a.tar'));
    expect(out.name.length).toBe(MAX_SCAN_FILE_NAME_CHARS);
    expect(out.name.endsWith('.las')).toBe(true);
  });
});

describe('tar refusals built from hostile names', () => {
  const tar = (entries: TarTestEntry[], opts: { end?: boolean } = {}): File => new File([tarOf(entries, opts) as BlobPart], 'site.tar');

  /** Each case gives one archive whose refusal names the hostile entry. */
  const cases = (name: string | Uint8Array): Record<string, () => File> => ({
    unsafe: () => tar([{ name: 'x', pax: { path: name }, data: enc('LASF') }]),
    sparse: () => tar([{ name: 'x', pax: { path: name, 'GNU.sparse.major': '1' }, data: enc('LASF') }]),
    type: () => tar([{ name: 'x', type: 'Z', pax: { path: name } }]),
    paxSize: () => tar([{ name: 'x', pax: { path: name, size: 'many' } }]),
  });
  const safeCases = (name: string): Record<string, () => File> => ({
    link: () => tar([{ name: 'x', type: '2', pax: { path: name } }]),
    duplicate: () => tar([{ name: 'x', pax: { path: name }, data: enc('LASF') }, { name: 'y', pax: { path: name }, data: enc('LASF') }]),
    truncated: () => tar([{ name: 'x', pax: { path: name }, data: enc('LASF'), headerSize: 1_000_000 }], { end: false }),
    noScan: () => tar([{ name: 'x', pax: { path: name.replace(/\.las$/, '.txt') }, data: enc('t') }]),
    twoScans: () => tar([{ name: 'x', pax: { path: `a${name}` }, data: enc('LASF') }, { name: 'y', pax: { path: `b${name}` }, data: enc('LASF') }]),
  });

  const all: [string, () => File][] = [];
  for (const [label, name] of Object.entries({ ...HOSTILE, long: LONG })) {
    for (const [kind, make] of Object.entries(cases(name))) {
      // A long name with no hidden character is not unsafe, so it opens.
      if (!(kind === 'unsafe' && name === LONG)) all.push([`${kind} / ${label}`, make]);
    }
  }
  for (const [kind, make] of Object.entries(safeCases(LONG))) all.push([`${kind} / long`, make]);
  const badUtf8 = new Uint8Array([0x61, 0x81, 0x0a, 0x8d, 0x8f, 0x90, 0x9d, 0xff, 0x2e, 0x6c, 0x61, 0x73]);
  const longBadUtf8 = new Uint8Array(60_000).fill(0x81);
  all.push(['invalid UTF-8', () => tar([{ name: 'x', pax: { path: badUtf8 }, data: enc('LASF') }])]);
  all.push(['invalid UTF-8 / long', () => tar([{ name: 'x', pax: { path: longBadUtf8 }, data: enc('LASF') }])]);
  all.push(['C1 type byte', () => tar([{ name: 'a.las', type: '\u0085' }])]);
  all.push(['newline type byte', () => tar([{ name: 'a.las', type: '\n' }])]);

  it.each(all)('%s', async (_label, make) => {
    const file = make();
    const read = await readTarEntries(file).then(() => null, (e: unknown) => e);
    if (read !== null) {
      expect(read).toBeInstanceOf(TarReadError);
      expectShown((read as TarReadError).message);
    }
    const err = await thrown(scanFromTar(file));
    expect(err).toBeInstanceOf(LoadError);
    expectShown(err.message);
  });

  it('does not echo a name refused as unsafe', async () => {
    const err = await thrown(readTarEntries(tar([{ name: 'x', pax: { path: HOSTILE.rlo! }, data: enc('LASF') }])));
    expect(err.message).toBe('A file in the tar archive has an unsafe name: the name contains a control or invisible character.');
    expect(err.message).not.toContain('scan');
  });

  it('cuts a 60,000-character name in a sparse refusal', async () => {
    const err = await thrown(readTarEntries(tar([{ name: 'x', pax: { path: LONG, 'GNU.sparse.major': '1' }, data: enc('LASF') }])));
    expect(err.message).toBe(`"${'x'.repeat(MAX_DISPLAY_NAME_CHARS)}\u2026" is a sparse file, which OLV does not read.`);
  });
});

interface RawZipEntry {
  name: string;
  data?: Uint8Array;
  method?: number;
  flags?: number;
  /** Uncompressed size written in the central directory. */
  cdSize?: number;
}

/** A small hand-built ZIP: one local header and one central record per entry. */
function rawZip(entries: RawZipEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc(e.name);
    const data = e.data ?? enc('x');
    const crc = crc32(data);
    const lfh = new Uint8Array(30 + name.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, e.flags ?? 0x0800, true);
    lv.setUint16(8, e.method ?? 0, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, name.length, true);
    lfh.set(name, 30);
    const cdh = new Uint8Array(46 + name.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, e.flags ?? 0x0800, true);
    cv.setUint16(10, e.method ?? 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, e.cdSize ?? data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    cdh.set(name, 46);
    parts.push(lfh, data);
    central.push(cdh);
    offset += lfh.length + data.length;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...central, eocd];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let p = 0;
  for (const a of all) {
    out.set(a, p);
    p += a.length;
  }
  return out;
}

describe('ZIP refusals built from hostile names', () => {
  const zip = (entries: RawZipEntry[]): File => new File([rawZip(entries) as BlobPart], 'site.zip');

  const cases = (name: string): Record<string, () => File> => ({
    encrypted: () => zip([{ name, flags: 0x0801 }]),
    method: () => zip([{ name, method: 12 }]),
    unsafe: () => zip([{ name }]),
    zip64: () => zip([{ name, cdSize: 0xffffffff }]),
  });
  const safeCases = (name: string): Record<string, () => File> => ({
    duplicate: () => zip([{ name }, { name }]),
    sizes: () => zip([{ name, cdSize: 7 }]),
    noScan: () => zip([{ name: name.replace(/\.las$/, '.txt') }]),
    twoScans: () => zip([{ name: `a${name}` }, { name: `b${name}` }]),
  });

  const all: [string, () => File][] = [];
  for (const [label, name] of Object.entries({ ...HOSTILE, long: LONG })) {
    for (const [kind, make] of Object.entries(cases(name))) {
      // A long name with no hidden character is not unsafe, so it opens.
      if (!(kind === 'unsafe' && name === LONG)) all.push([`${kind} / ${label}`, make]);
    }
  }
  for (const [kind, make] of Object.entries(safeCases(LONG))) all.push([`${kind} / long`, make]);

  it.each(all)('%s', async (_label, make) => {
    const file = make();
    const read = await readZipDirectory(file).then(() => null, (e: unknown) => e);
    if (read !== null) {
      expect(read).toBeInstanceOf(ZipReadError);
      expectShown((read as ZipReadError).message);
    }
    const err = await thrown(scanFromZip(file));
    expect(err).toBeInstanceOf(LoadError);
    expectShown(err.message);
  });

  it('cuts a long name in the too-large message', () => {
    expectShown(zipScanTooLargeMessage(LONG, 1024 * 1024));
    expectShown(zipScanTooLargeMessage(HOSTILE.newline!, 1024 * 1024));
  });
});

describe('the exactly-one-scan rule with hostile names', () => {
  const names = [...Object.values(HOSTILE), LONG];

  it('shows no hidden character and cuts long names in the list of files', () => {
    const files = names.map((n) => ({ name: n.replace(/\.las$/, '.txt') }));
    const err = (() => { try { pickOneScan(files, 'ZIP'); return null; } catch (e) { return e as Error; } })();
    expect(err).toBeInstanceOf(LoadError);
    expectShown(err!.message);
  });

  it('shows no hidden character and cuts long names in the list of scans', () => {
    const err = (() => { try { pickOneScan(names.map((name) => ({ name })), 'tar archive'); return null; } catch (e) { return e as Error; } })();
    expect(err).toBeInstanceOf(LoadError);
    expectShown(err!.message);
  });
});
