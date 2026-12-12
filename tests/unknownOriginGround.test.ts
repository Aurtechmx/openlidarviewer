/**
 * Codes of unknown origin (a v0.7.1-style LAS whose provenance says only
 * "Classes edited in app: yes") and producer classes edited by hand in the
 * viewer are never read as the producer's ground: not by the terrain gather,
 * not by Analyse, not by the profile section, and Process Studio does not
 * call Fill unclassified ready on codes the Fill action refuses.
 */
import { describe, it, expect } from 'vitest';
import { loadLas } from '../src/io/loadLas';
import { PointCloud } from '../src/model/PointCloud';
import { convertCloud } from '../src/convert/convertCloud';
import { OLV_DECLARATION_PREFIX } from '../src/io/olvDeclaration';
import { producerClassifiesGround } from '../src/render/integrableClouds';
import { providedGroundClass } from '../src/ui/AnalysePanel';
import { seamClassesOf } from '../src/render/measure/profileSectionSeam';
import { signalsFromLive } from '../src/app/processStudioMount';
import { deriveScanFacts } from '../src/process/scanFacts';
import { capabilityFor, evaluateCapabilities } from '../src/process/processCapabilities';
import { producerClassesIntact } from '../src/export/fullResClassGuard';

const METHOD = 'olv.class.derived-heuristic@3';
const N = 360;
const buf = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
const latin1 = (b: Uint8Array): string => new TextDecoder('latin1').decode(b);

function scan(codes?: Uint8Array): PointCloud {
  const positions = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) positions.set([(i % 20) * 0.5, Math.floor(i / 20) * 0.5, 100 + (i % 7) * 0.1], i * 3);
  return new PointCloud({ positions, ...(codes ? { classification: codes } : {}), origin: [500000, 4000000, 0], sourceFormat: 'las', name: 'scan.las' });
}

/** Blank one line of a LAS header record, from `marker` to its end. */
function blankLine(bytes: Uint8Array, marker: string): Uint8Array {
  const out = bytes.slice();
  const at = latin1(out).indexOf(marker);
  expect(at).toBeGreaterThan(0);
  for (let i = at; out[i] !== 0x0a && out[i] !== 0; i++) out[i] = 0x20;
  return out;
}

/** A v0.7.1-style LAS of derived ground: no declaration line and no derived wording, only "Classes edited in app: yes". */
async function legacyDerived(): Promise<PointCloud> {
  const pc = scan();
  pc.attachDerivedClassification(Uint8Array.from({ length: N }, (_, i) => (i % 3 === 0 ? 3 : 2)), METHOD);
  const old = blankLine(blankLine(convertCloud(pc, { format: 'las' }).file!.bytes, OLV_DECLARATION_PREFIX), 'Classes: derived by the viewer');
  expect(latin1(old)).toContain('Classes edited in app: yes');
  const reopened = await loadLas(buf(old), 'las', 'legacy-derived.las');
  expect(reopened.classMark).toMatchObject({ state: 'source', originUnknown: true });
  return reopened;
}

describe('unknown-origin and hand-edited classes are not the producer\'s ground', () => {
  it('a file\'s own class 2 is producer ground', async () => {
    const plain = await loadLas(buf(convertCloud(scan(Uint8Array.from({ length: N }, () => 2)), { format: 'las' }).file!.bytes), 'las', 'plain.las');
    expect(plain.classificationProvenance).toBe('source');
    expect(producerClassesIntact(plain)).toBe(true);
    expect(producerClassifiesGround(plain, plain.classification)).toBe(true);
    expect(providedGroundClass({ groundClassPresent: true }, plain.producerClassesIntact)).toBe(true);
    expect(seamClassesOf(plain, 0).provenance).toBe('source');
  });

  it('a reopened v0.7.1-style LAS: terrain, Analyse and the profile section do not call its ground the file\'s', async () => {
    const legacy = await legacyDerived();
    expect(legacy.classification!.includes(2)).toBe(true);
    expect(producerClassesIntact(legacy)).toBe(false);
    expect(producerClassifiesGround(legacy, legacy.classification)).toBe(false);
    expect(providedGroundClass({ groundClassPresent: true }, legacy.producerClassesIntact)).toBe(false);
    expect(seamClassesOf(legacy, 0).provenance).toBe('unknown');
  });

  it('producer classes edited by hand are not provided ground', () => {
    const pc = scan(Uint8Array.from({ length: N }, () => 2));
    pc.classHandEdits = true;
    expect(producerClassifiesGround(pc, pc.classification)).toBe(false);
    expect(providedGroundClass({ groundClassPresent: true }, pc.producerClassesIntact)).toBe(false);
    expect(seamClassesOf(pc, 1).provenance).toBe('edited');
    const fromFile = scan(Uint8Array.from({ length: N }, () => 2));
    fromFile.markClassesEdited();
    expect(producerClassifiesGround(fromFile, fromFile.classification)).toBe(false);
  });

  it('Process Studio does not call Fill unclassified ready on codes of unknown origin', async () => {
    const legacy = await legacyDerived();
    const signals = signalsFromLive({
      hasStreamingSource: () => false, getStreamingPointCount: () => null, getActivePointCount: () => legacy.pointCount, getResolvedCrs: () => null,
      getPresentClassCodes: () => [1, 2, 3], getClassificationDerived: () => false,
      getClassificationOriginUnknown: () => legacy.classificationProvenance === 'source' && legacy.classMark.originUnknown === true,
    })!;
    expect(signals.classificationProvenance).toBe('unknown');
    const facts = deriveScanFacts(signals);
    const metric = { kind: 'projected', linearUnitToMetres: 1, linearUnit: 'metre' } as never;
    const gaps = capabilityFor(evaluateCapabilities({ scans: [{ ...facts, crs: metric }] }), 'classify-gaps');
    expect(gaps?.readiness).toBe('blocked');
    expect(gaps?.reasonCode).toBe('CLASS_ORIGIN_UNKNOWN');
    expect(gaps?.reason).toContain('origin is unknown');
    // A producer scan with gaps is still ready.
    const producer = deriveScanFacts({ ...signals, classificationProvenance: 'producer' });
    expect(capabilityFor(evaluateCapabilities({ scans: [{ ...producer, crs: metric }] }), 'classify-gaps')?.readiness).toBe('ready');
  });
});
