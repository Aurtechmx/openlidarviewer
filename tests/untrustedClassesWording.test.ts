/**
 * Classes the viewer does not trust are still named as present. A hand edit,
 * a derive or a clear keeps building points from backing a ready footprint
 * verdict, and keeps a classification from passing QA as the producer's, but
 * neither surface calls the class absent or the classification partial for
 * that reason. Derived classes read back from a file that records them are
 * called not the producer's, which is true of them, rather than not from the
 * file, which is not.
 */
import { describe, it, expect } from 'vitest';
import { deriveScanFacts, untrustedClassesSentence } from '../src/process/scanFacts';
import { evaluateCapabilities, capabilityFor } from '../src/process/processCapabilities';
import { runQaChecks } from '../src/qa/qaChecks';
import { signalsFromLive } from '../src/app/processStudioMount';
import { fillUnclassifiedRefusal } from '../src/render/class/classifyOffer';
import { PointCloud } from '../src/model/PointCloud';
import { activeClassesHandEdited } from '../src/app/classLegendRefresh';
import { exportLayerHooks } from '../src/ui/ExportPanel';
import type { CrsInfo } from '../src/io/crs';

const METRE = { source: 'epsg', name: 'UTM 12N', epsg: 32612, linearUnit: 'metre', linearUnitToMetres: 1, isGeographic: false } as unknown as CrsInfo;

/** A static scan of ground and building points, every point classified. */
function live(over: Record<string, unknown> = {}) {
  return signalsFromLive({
    hasStreamingSource: () => false, getStreamingPointCount: () => null, getActivePointCount: () => 100,
    getResolvedCrs: () => METRE, getPresentClassCodes: () => [2, 6], getClassificationDerived: () => false,
    ...over,
  } as never)!;
}

const footprints = (raw: ReturnType<typeof live>) => capabilityFor(evaluateCapabilities({ scans: [deriveScanFacts(raw)] }), 'building-footprints')!;
const qaClass = (raw: ReturnType<typeof live>) => runQaChecks(deriveScanFacts(raw)).find((c) => c.id === 'CLASSIFICATION')!;

describe('untrusted building points are named as present', () => {
  it('hand-edited, derived and cleared-then-edited classes', () => {
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ getClassificationHandEdited: () => true }, /hand edits made in the viewer/],
      [{ getClassificationDerived: () => true }, /derived by Auto-classify, not the producer's/],
      [{ getClassificationCleared: () => true }, /The file's classes were cleared in the viewer\./],
      [{ getClassificationOriginUnknown: () => true }, /origin of the classes is not known/],
    ];
    for (const [over, why] of cases) {
      const v = footprints(live(over));
      expect(v.readiness).toBe('review');
      expect(v.reasonCode).toBe('NO_BUILDING_CLASS');
      expect(v.reason).toMatch(/^Building points are present but not trusted\./);
      expect(v.reason).toMatch(why);
      expect(v.reason).not.toMatch(/carries no building class/);
    }
  });

  it('a fill keeps the producer\'s building points and says so, not that every class was derived', () => {
    for (const [fill, tail] of [['filled', "The other classes are the file's own."], ['filledEdited', "The other classes are the file's own with hand edits made in the viewer."]] as const) {
      const raw = live({ getClassificationDerived: () => true, getClassificationFilled: () => fill });
      const v = footprints(raw);
      expect(v.reason).toBe(`Building points are present but not trusted. Auto-classify filled the unclassified points. ${tail} Any footprints need review.`);
      expect(v.reason).not.toMatch(/derived by Auto-classify, not the producer's/);
      const c = qaClass(raw);
      expect(c.reason).toBe(`Auto-classify filled the unclassified points. ${tail} Class-dependent products need review.`);
    }
    // A whole-scan derive still says the classes are not the producer's.
    expect(footprints(live({ getClassificationDerived: () => true, getClassificationFilled: () => null })).reason).toMatch(/derived by Auto-classify, not the producer's/);
  });

  it('keeps the no-building-class reason where no building point is present', () => {
    const v = footprints(live({ getPresentClassCodes: () => [2, 5], getClassificationHandEdited: () => true }));
    expect(v.reason).toMatch(/carries no building class/);
  });

  it('keeps producer building points ready', () => {
    expect(footprints(live()).readiness).toBe('ready');
  });
});

describe('QA names why untrusted classes need review', () => {
  it('does not call a fully classified hand-edited, derived or unknown-origin scan partial', () => {
    for (const over of [{ getClassificationHandEdited: () => true }, { getClassificationDerived: () => true }, { getClassificationOriginUnknown: () => true }]) {
      const c = qaClass(live(over));
      expect(c.status).toBe('review');
      expect(c.reason).not.toMatch(/partial/);
      expect(c.reason).toMatch(/Class-dependent products need review\.$/);
    }
  });

  it('names unknown origin, and does not claim hand edits after a plain clear', () => {
    expect(qaClass(live({ getClassificationOriginUnknown: () => true })).reason).toBe('The origin of the classes is not known. Class-dependent products need review.');
    const cleared = qaClass(live({ getPresentClassCodes: () => [1], getClassificationCleared: () => true }));
    expect(cleared.status).toBe('review');
    expect(cleared.reason).toBe("The file's classes were cleared in the viewer. Class-dependent products need review.");
    expect(cleared.reason).not.toMatch(/hand|partial/);
  });

  it('still calls producer classes with gaps partial, and passes full producer classes', () => {
    expect(qaClass(live({ getPresentClassCodes: () => [1, 2, 6] })).reason).toMatch(/^Classification is partial/);
    expect(qaClass(live()).status).toBe('pass');
  });

  it('states one sentence per origin', () => {
    for (const p of ['derived', 'manual', 'cleared', 'unknown'] as const) {
      const s = untrustedClassesSentence({ classificationProvenance: p });
      expect(s.split('. ').length).toBe(1);
      expect(s.endsWith('.')).toBe(true);
    }
    // A fill is ignored on anything but derived codes.
    expect(untrustedClassesSentence({ classificationProvenance: 'manual', classesFilled: 'filled' })).toBe('The classes hold hand edits made in the viewer.');
    expect(deriveScanFacts({ classification: 'partial', classificationProvenance: 'manual', classesFilled: 'filled' }).classesFilled).toBeUndefined();
  });
});

describe('derived classes read back from a file', () => {
  it('are not said to be not from the file', () => {
    // As an OLV LAS whose provenance marks the codes derived reopens.
    const cloud = new PointCloud({
      positions: new Float32Array(18).map((_, i) => i * 0.7), origin: [0, 0, 0], sourceFormat: 'las', name: 'derived.las',
      classification: Uint8Array.from([2, 2, 5, 6, 1, 2]),
      classMark: { state: 'derived', frame: 0, method: 'olv.class.derived-heuristic@3' },
    });
    expect(cloud.classificationProvenance).toBe('derived');
    const refusal = fillUnclassifiedRefusal(cloud);
    expect(refusal?.code).toBe('CLASSES_DERIVED');
    expect(refusal!.reason).not.toMatch(/not read from the file|not from the file/);
    expect(refusal!.reason).toMatch(/not the producer's/);
  });
});

describe('the active scan\'s hand edits, for the Data tab', () => {
  it('reads the class edit history and the file\'s record, and nothing without a scan', () => {
    const cloud = new PointCloud({
      positions: new Float32Array(9), origin: [0, 0, 0], sourceFormat: 'las', name: 'a.las', classification: Uint8Array.from([2, 2, 6]),
    });
    const viewer = { getCloud: () => cloud };
    expect(activeClassesHandEdited('a', viewer)).toBe(false);
    cloud.markClassesEdited();
    expect(activeClassesHandEdited('a', viewer)).toBe(true);
    expect(activeClassesHandEdited(null, viewer)).toBe(false);
    expect(activeClassesHandEdited('a', null)).toBe(false);
  });
});

describe('the reload refusal on derived classes read from a file', () => {
  it('marks derived codes unchanged since opening as read from the file, and not once they change', () => {
    const cloud = new PointCloud({
      positions: new Float32Array(18), origin: [0, 0, 0], sourceFormat: 'las', name: 'derived.las',
      classification: Uint8Array.from([2, 2, 5, 6, 1, 2]),
      classMark: { state: 'derived', frame: 0, method: 'olv.class.derived-heuristic@3' },
    });
    let epoch = 0;
    const hooks = exportLayerHooks({
      scans: { activeId: 'a', setActive: () => {} },
      viewer: () => ({ getCloud: () => cloud, classificationEpoch: () => epoch, classCodeChanges: () => epoch, clouds: () => ['a'] }),
      sourceFiles: new Map(), reduced: new Map(), reopen: async () => {}, removeLayer: () => {}, notify: () => {},
    });
    expect(hooks.layerSource!('a')!.classCauses).toEqual({ edited: false, derived: true, readFromFile: true });
    epoch = 1;
    expect(hooks.layerSource!('a')!.classCauses).toEqual({ edited: false, derived: true });
  });
});
