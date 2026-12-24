/**
 * lasLossyConversion.test.ts — writing a modern classification into the legacy
 * 5-bit field does not fail loudly, it lands on another valid class. These
 * tests pin what the writer must detect before it agrees to do that.
 */

import { describe, it, expect } from 'vitest';
import {
  canRepresentInLegacy,
  inspectLegacyConversion,
  isLossy,
  describeLoss,
  LEGACY_MAX_CLASS,
} from '../src/lasSemantics';
import { convertCloud } from '../src/convert/convertCloud';
import { loadLas } from '../src/io/loadLas';
import type { PointCloud } from '../src/model/PointCloud';
import { buildLas, readLas } from './helpers/rawLas';

describe('which codes the legacy field can hold', () => {
  it('accepts 0 through 31', () => {
    expect(canRepresentInLegacy(0)).toBe(true);
    expect(canRepresentInLegacy(LEGACY_MAX_CLASS)).toBe(true);
  });

  it('rejects anything above 31', () => {
    expect(canRepresentInLegacy(32)).toBe(false);
    expect(canRepresentInLegacy(64)).toBe(false);
    expect(canRepresentInLegacy(255)).toBe(false);
  });
});

describe('inspecting a conversion', () => {
  it('reports nothing to lose for an ordinary legacy set', () => {
    const c = inspectLegacyConversion([0, 1, 2, 5, 6, 9, 12]);
    expect(c.wrappingCodes).toEqual([]);
    expect(isLossy(c)).toBe(false);
  });

  it('collects the codes that would wrap', () => {
    const c = inspectLegacyConversion([2, 64, 20, 200]);
    expect(c.wrappingCodes).toEqual([64, 200]);
    expect(isLossy(c)).toBe(true);
  });

  it('counts a repeated code once', () => {
    expect(inspectLegacyConversion([64, 64, 64]).wrappingCodes).toEqual([64]);
  });

  it('treats a lost overlap flag as lossy on its own', () => {
    const c = inspectLegacyConversion([2], true);
    expect(c.wrappingCodes).toEqual([]);
    expect(isLossy(c)).toBe(true);
  });

  it('keeps codes 19 to 22 representable, since they fit the field', () => {
    const c = inspectLegacyConversion([19, 20, 21, 22]);
    expect(c.wrappingCodes).toEqual([]);
  });
});

describe('the wrap is silent, which is the danger', () => {
  it('lands a user class on a defined legacy class', () => {
    expect(64 & 0x1f).toBe(0);
    expect(96 & 0x1f).toBe(0);
    expect(66 & 0x1f).toBe(2);
  });

  it('names what would be lost', () => {
    const text = describeLoss(inspectLegacyConversion([64], true), 6);
    expect(text).toContain('64');
    expect(text).toContain('User Definable');
    expect(text).toContain('overlap flag');
  });

  it('names each code once, beside the name its range gives it', () => {
    const text = describeLoss(inspectLegacyConversion([33, 64, 255]), 6);
    expect(text).toContain('classes 33 (Reserved), 64 (User Definable), 255 (User Definable)');
    expect(text).not.toMatch(/\(\w[\w ]*\(\d+\)\)/); // never "64 (User Definable (64))"
  });
});

describe('the listed losses of a legacy write', () => {
  const points = [{ cls: 66, flags: 8 }, { cls: 2 }, { cls: 10 }];
  const LIST = { lossPolicy: {} } as const;
  const decode = async (): Promise<PointCloud> => {
    const b = buildLas({ version: '1.4', pdrf: 6, points });
    return loadLas(b.slice().buffer as ArrayBuffer, 'las', 's.las', 1, undefined, true);
  };
  const ALLOW = { allowLegacyClassWrap: true, allowLegacyClassReinterpretation: true, allowLegacyOverlapDrop: true } as const;

  it('counts the wrapped, reinterpreted and unflagged points of a file that was written', async () => {
    const { file, report } = convertCloud(await decode(), { format: 'las', ...ALLOW, ...LIST });
    const at = (code: string) => report.losses!.find((d) => d.fieldCode === code);
    expect(at('classification.codes.wrapped')).toMatchObject({ count: 1, kind: 'clipped', requiresApproval: true });
    expect(at('classification.meaning.class-10')).toMatchObject({ count: 1, kind: 'reinterpreted', requiresApproval: true });
    expect(at('classification.overlap-flag.omitted')).toMatchObject({ count: 1, kind: 'dropped', requiresApproval: true });
    expect(readLas(file!.bytes).cls).toEqual([66 & 0x1f, 2, 10]);
  });

  it('refuses the same file for a missing approval with the same words as a request without a list', async () => {
    const cloud = await decode();
    const plain = convertCloud(cloud, { format: 'las' });
    const listed = convertCloud(cloud, { format: 'las', ...LIST });
    expect(listed.file).toBeNull();
    expect(listed.report.log).toEqual(plain.report.log);
  });

  it('lists every loss at once in a check, writes nothing and allows nothing', async () => {
    const { file, report } = convertCloud(await decode(), { format: 'las', lossPolicy: { assessOnly: true } });
    expect(file).toBeNull();
    expect(report.checked).toBe(true);
    expect(report.log.some((l) => l.level === 'error')).toBe(false);
    expect(report.losses!.filter((d) => d.requiresApproval).map((d) => d.fieldCode).sort()).toEqual([
      'classification.codes.wrapped', 'classification.meaning.class-10', 'classification.overlap-flag.omitted',
    ]);
  });

  it('withholds an approved write in strict mode, and the LAS 1.4 target passes', async () => {
    const cloud = await decode();
    const strict = convertCloud(cloud, { format: 'las', ...ALLOW, lossPolicy: { strict: true } });
    expect(strict.file).toBeNull();
    expect(strict.report.withheld!.map((b) => b.code)).toEqual(['loss.strict', 'loss.strict', 'loss.strict']);
    expect(convertCloud(cloud, { format: 'las14', lossPolicy: { strict: true } }).file).not.toBeNull();
  });

  it('keeps an unsupported frame refused whatever the loss options say', async () => {
    const cloud = await decode();
    const { file, report } = convertCloud(cloud, { format: 'las', crsMode: 'reproject', sourceEpsg: 4978, targetEpsg: 32612, ...ALLOW, lossPolicy: { strict: false } });
    expect(file).toBeNull();
    expect(report.withheld).toBeUndefined();
    expect(report.log.at(-1)!.message).toMatch(/geocentric/i);
  });
});
