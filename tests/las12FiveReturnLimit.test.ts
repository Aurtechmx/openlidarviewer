/**
 * LAS 1.2 (point formats 0 to 3) defines a pulse of at most five returns, so
 * a return number or a number of returns above 5 has no LAS 1.2 meaning. A
 * default LAS 1.2 export of such a point is refused and names LAS 1.4; the
 * reduced-copy opt-in writes both fields clamped to 5 and records it in the
 * file. Full pulses of 5 to 8 returns and isolated first returns of pulses of
 * 5 to 7 are built as LAS 1.4 sources and the outputs read from the bytes.
 */
import { describe, expect, it } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { decodeFull } from '../src/convert/decodeFull';
import { LEGACY_RETURN_CLAMP_OPT_IN } from '../src/convert/types';
import { wktForEpsg } from '../src/io/epsgWkt';
import { buildReturnSource, readReturnLas } from './helpers/returnMetadataLas';

const WKT = wktForEpsg(32613)!;
const errorOf = (r: ReturnType<typeof convertCloud>): string => r.report.log.find((l) => l.level === 'error')?.message ?? '';

async function source(returns: number, firstOnly = false) {
  const bytes = buildReturnSource({ returns, wkt: WKT, firstOnly });
  return decodeFull(bytes.slice().buffer as ArrayBuffer, 'scan.las');
}

const CASES = [
  { name: 'a full pulse of 5', returns: 5, firstOnly: false, over: 0 },
  { name: 'a full pulse of 6', returns: 6, firstOnly: false, over: 6 },
  { name: 'a full pulse of 7', returns: 7, firstOnly: false, over: 7 },
  { name: 'a full pulse of 8', returns: 8, firstOnly: false, over: 8 },
  { name: 'the first return of a pulse of 5', returns: 5, firstOnly: true, over: 0 },
  { name: 'the first return of a pulse of 6', returns: 6, firstOnly: true, over: 1 },
  { name: 'the first return of a pulse of 7', returns: 7, firstOnly: true, over: 1 },
] as const;

describe('LAS 1.2 five-return limit', () => {
  for (const c of CASES) {
    const points = c.firstOnly ? 1 : c.returns;
    const sourceReturns = Array.from({ length: points }, (_, i) => i + 1);

    it(`${c.name}: default LAS 1.2 ${c.over > 0 ? 'is refused' : 'is written unchanged'}`, async () => {
      const r = convertCloud(await source(c.returns, c.firstOnly), { format: 'las' });
      if (c.over === 0) {
        expect(errorOf(r)).toBe('');
        const out = readReturnLas(r.file!.bytes);
        expect(out.records.map((p) => p.returnNumber)).toEqual(sourceReturns);
        expect(out.records.every((p) => p.returnCount === c.returns)).toBe(true);
        expect(out.legacyBins).toEqual(c.firstOnly ? [1, 0, 0, 0, 0] : [1, 1, 1, 1, 1]);
        expect(out.text).not.toContain('return-clamp');
        return;
      }
      expect(r.file).toBeNull();
      const msg = errorOf(r);
      expect(msg).toContain('LAS 1.2 was not written');
      expect(msg).toContain(`${c.over} point${c.over === 1 ? ' has' : 's have'} a return number or number of returns above 5`);
      expect(msg).toContain('LAS 1.4');
      expect(msg).toContain(`"${LEGACY_RETURN_CLAMP_OPT_IN}"`);
    });

    it(`${c.name}: LAS 1.4 keeps every original return field`, async () => {
      const r = convertCloud(await source(c.returns, c.firstOnly), { format: 'las14' });
      expect(errorOf(r)).toBe('');
      const out = readReturnLas(r.file!.bytes);
      expect(out.records.map((p) => p.returnNumber)).toEqual(sourceReturns);
      expect(out.records.every((p) => p.returnCount === c.returns)).toBe(true);
      expect(out.extendedBins.slice(0, points)).toEqual(sourceReturns.map(() => 1));
      expect(out.text).not.toContain('return-clamp');
    });

    if (c.over === 0) continue;

    it(`${c.name}: opted in, writes both fields clamped to 5 and records it`, async () => {
      const r = convertCloud(await source(c.returns, c.firstOnly), { format: 'las', allowLegacyReturnClamp: true });
      expect(errorOf(r)).toBe('');
      const out = readReturnLas(r.file!.bytes);
      expect(out.records.map((p) => p.returnNumber)).toEqual(sourceReturns.map((n) => Math.min(5, n)));
      expect(out.records.every((p) => p.returnCount === 5)).toBe(true);
      // Each header count holds the actual returns 1 to 5 once; a return above
      // 5 written as 5 is in none of them.
      expect(out.legacyBins).toEqual(c.firstOnly ? [1, 0, 0, 0, 0] : [1, 1, 1, 1, 1]);
      const warn = r.report.log.find((l) => l.level === 'warn' && l.message.includes('above 5'));
      expect(warn?.message).toContain(`${c.over} point`);
      expect(warn?.message).toContain('LAS 1.4');
      expect(out.text).toContain(`Conversion event return-clamp: LAS 1.2: returns above 5 clamped to 5 on ${c.over} point`);
      expect(out.text).toContain('so return 6 of 7 reads as 5 of 5');
      // Nothing says the records hold return 6 or 7: they do not.
      expect(r.report.log.some((l) => /return 6 or 7/.test(l.message))).toBe(false);
    });
  }
});
