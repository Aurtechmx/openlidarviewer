import { readFileSync } from 'node:fs';
import { exportLayerHooks } from '../src/ui/ExportPanel';
import { SessionFindings } from '../src/render/measure/sessionFindings';
import { ClassificationEpochs } from '../src/render/measure/classificationEpoch';

import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assessFullFile, bindFullFile, fullFileAvailability, fullFileLabel, layerFacts, pointBasisLine,
  reviewSampleTip, useFullFile, formatGb, assessReload, useReload, takeReloadBudget, armReloadBudget, disarmReloadBudget, type FullFileLayerFacts,
  e57DecodeBytesFromAttributes, fullDecodeRefusal, fullFileCeilingBytes, fullFileEstimateBytes,
} from '../src/app/fullFileActions';
import { E57_DECODE_CEILING_BYTES, estimateMemoryBytes, memoryCeilingBytes, planE57Decode, planLoad } from '../src/io/loadPlan';
import { GPU_HARD_POINT_CEILING } from '../src/render/deviceProfile';
import { compactPointCount } from '../src/terrain/datasetIntelligence';
import { FULL_RES_CLASS_EDITS_REFUSAL } from '../src/export/fullResClassGuard';
import { buildExportSummary } from '../src/export/exportSummary';

/** Three synthetic files: a small complete load, a strided one, and a heavy one. */
function synth(kind: 'small' | 'strided' | 'heavy', over: Partial<FullFileLayerFacts> = {}): FullFileLayerFacts {
  const shapes = {
    small: { resident: 120_000, declared: 120_000, reduced: false, fileBytes: 120_000 * 34 },
    strided: { resident: 1_850_000, declared: 9_430_000, reduced: true, fileBytes: 9_430_000 * 34 },
    heavy: { resident: 2_400_000, declared: 410_000_000, reduced: true, fileBytes: 410_000_000 * 34 },
  }[kind];
  return {
    id: `layer-${kind}`, hasSource: true, truncated: false, format: 'las',
    attributes: { hasColor: true, hasIntensity: true, hasClassification: true, hasNormals: false, hasLasExtras: true },
    hasClassEdits: false, includeClassification: true, ...shapes, ...over,
  };
}

const desktop16 = { deviceMemoryGB: 16, isMobile: false };

describe('assessFullFile', () => {
  it('hides the action for a complete load, a truncated file and a layer without its source', () => {
    expect(assessFullFile(synth('small'), desktop16).show).toBe(false);
    expect(assessFullFile(synth('strided', { truncated: true }), desktop16).show).toBe(false);
    expect(assessFullFile(synth('strided', { hasSource: false }), desktop16).show).toBe(false);
    expect(assessFullFile(synth('strided', { declared: null }), desktop16).show).toBe(false);
    expect(assessFullFile(null, desktop16).show).toBe(false);
  });

  it('labels and estimates from the layer itself', () => {
    const f = synth('strided');
    const a = assessFullFile(f, desktop16);
    expect(a.show).toBe(true);
    expect(a.allowed).toBe(true);
    expect(a.label).toBe(`Export all ${compactPointCount(f.declared!)} points`);
    expect(a.label).toBe(fullFileLabel(f.declared!));
    expect(a.hint).toBe(`Exports every point in the file. Analyses still use the ${compactPointCount(f.resident)} display sample.`);
    expect(a.estimateBytes).toBe(estimateMemoryBytes({ pointCount: f.declared!, attributes: f.attributes, fileBytes: f.fileBytes, format: 'las' }));
    expect(a.ceilingBytes).toBe(memoryCeilingBytes(16, false));
  });

  it('a lighter attribute set lowers the estimate', () => {
    const rich = assessFullFile(synth('strided'), desktop16).estimateBytes;
    const bare = assessFullFile(synth('strided', { attributes: { hasColor: false, hasIntensity: false, hasClassification: false, hasNormals: false } }), desktop16).estimateBytes;
    expect(bare).toBeLessThan(rich);
  });

  it('refuses a heavy file with both figures', () => {
    // Under the whole-file cap, so the memory figures decide.
    const f = synth('heavy', { fileBytes: 900_000_000 });
    const a = assessFullFile(f, desktop16);
    expect(a.show).toBe(true);
    expect(a.allowed).toBe(false);
    expect(a.reason).toBe(`Exporting every point needs about ${formatGb(a.estimateBytes)}; this device allows about ${formatGb(memoryCeilingBytes(16, false))}.`);
  });

  it('says the ceiling is estimated when the browser reports no memory', () => {
    const a = assessFullFile(synth('heavy', { fileBytes: 900_000_000 }), { deviceMemoryGB: undefined, isMobile: false });
    expect(a.memoryEstimated).toBe(true);
    expect(a.reason).toContain(`about ${formatGb(memoryCeilingBytes(undefined, false))} (estimated)`);
  });

  it.each([
    ['low desktop', { deviceMemoryGB: 2, isMobile: false }],
    ['medium desktop', { deviceMemoryGB: 4, isMobile: false }],
    ['high desktop', { deviceMemoryGB: 32, isMobile: false }],
    ['mobile 4 GB', { deviceMemoryGB: 4, isMobile: true }],
    ['unknown memory', { deviceMemoryGB: undefined, isMobile: false }],
  ])('agrees with the loadPlan ceiling on %s', (_name, device) => {
    const a = assessFullFile(synth('strided'), device);
    const ceiling = memoryCeilingBytes(device.deviceMemoryGB, device.isMobile);
    expect(a.ceilingBytes).toBe(ceiling);
    expect(a.allowed).toBe(a.estimateBytes <= ceiling);
    if (!a.allowed) expect(a.reason).toContain(formatGb(ceiling));
  });

  it('mobile with 4 GB refuses the strided file the 16 GB desktop allows', () => {
    expect(assessFullFile(synth('strided'), desktop16).allowed).toBe(true);
    const phone = assessFullFile(synth('strided'), { deviceMemoryGB: 4, isMobile: true });
    expect(phone.allowed).toBe(phone.estimateBytes <= memoryCeilingBytes(4, true));
  });

  it('refuses class edits that a re-decode would drop, and allows them when classification is left out', () => {
    expect(assessFullFile(synth('strided', { hasClassEdits: true }), desktop16).reason).toBe(FULL_RES_CLASS_EDITS_REFUSAL);
    expect(assessFullFile(synth('strided', { hasClassEdits: true, includeClassification: false }), desktop16).allowed).toBe(true);
  });
});

describe('point basis', () => {
  it.each([
    ['small', 120_000, 120_000],
    ['strided', 1_850_000, 9_430_000],
    ['heavy', 2_400_000, 410_000_000],
  ])('states the %s file basis from its counts', (_k, held, declared) => {
    const c = (n: number) => n.toLocaleString('en-US');
    expect(pointBasisLine(true, declared, null)).toBe(`Point basis: full file (${c(declared)} points)`);
    expect(pointBasisLine(false, held, declared)).toBe(
      held < declared ? `Point basis: display sample (${c(held)} of ${c(declared)} points)` : `Point basis: display sample (${c(held)} points)`,
    );
  });

  it('the export summary writes the source count and the full-file basis when full resolution is on', () => {
    const f = synth('strided');
    const on = buildExportSummary({ pointCount: f.resident, sourcePointCount: f.declared, format: 'las14', crsMode: 'keep', viewDecimated: true, fullRes: true });
    expect(on.pointCountLabel).toBe(`${f.declared!.toLocaleString('en-US')} points`);
    expect(on.basisLabel).toBe(pointBasisLine(true, f.declared!, null));
    const off = buildExportSummary({ pointCount: f.resident, sourcePointCount: f.declared, format: 'las14', crsMode: 'keep', viewDecimated: true, fullRes: false });
    expect(off.basisLabel).toBe(pointBasisLine(false, f.resident, f.declared));
  });
});

describe('useFullFile through the bound host', () => {
  afterEach(() => bindFullFile(null));

  function bind(layers: FullFileLayerFacts[], active: string) {
    const openExport = vi.fn();
    bindFullFile({ facts: (id) => layers.find((l) => l.id === id) ?? null, activeId: () => active, openExport });
    return openExport;
  }

  it('opens Export on the targeted layer, not just the active one', () => {
    const a = synth('strided', { id: 'a' });
    const b = synth('strided', { id: 'b', resident: 900_000, declared: 5_200_000 });
    const open = bind([a, b], 'a');
    const r = useFullFile('b', desktop16);
    expect(r.label).toBe(fullFileLabel(5_200_000));
    expect(open).toHaveBeenCalledWith('b', undefined);
    expect(fullFileAvailability(undefined, desktop16).label).toBe(fullFileLabel(a.declared!));
  });

  it('passes the class-edit refusal before any decode', () => {
    const open = bind([synth('strided', { id: 'x', hasClassEdits: true })], 'x');
    useFullFile(undefined, desktop16);
    expect(open).toHaveBeenCalledWith('x', FULL_RES_CLASS_EDITS_REFUSAL);
  });

  it('does nothing for a complete load', () => {
    const open = bind([synth('small', { id: 's' })], 's');
    expect(useFullFile(undefined, desktop16).show).toBe(false);
    expect(open).not.toHaveBeenCalled();
    expect(reviewSampleTip()).toBe('');
  });

  it('names the sample and the remedy in the review tip', () => {
    const f = synth('strided', { id: 't' });
    bind([f], 't');
    const tip = reviewSampleTip();
    expect(tip).toContain(compactPointCount(f.resident));
    expect(tip).toContain(fullFileLabel(f.declared!));
  });
});

describe('layerFacts', () => {
  it('reads counts, format and attributes from the cloud', () => {
    const f = layerFacts({
      id: 'c',
      cloud: { pointCount: 1000, sourceDeclaredPointCount: 8000, sourceFormat: 'laz', colors: new Uint8Array(3), gpsTime: new Float64Array(1) },
      file: { size: 4096 }, reduced: true, hasClassEdits: false, includeClassification: true,
    });
    expect(f).toMatchObject({ resident: 1000, declared: 8000, format: 'laz', fileBytes: 4096, hasSource: true, truncated: false });
    expect(f.attributes).toMatchObject({ hasColor: true, hasIntensity: false, hasLasExtras: true });
    const t = layerFacts({ id: 'd', cloud: { pointCount: 10, sourceFormat: 'las', metadata: { truncation: { read: 10, declared: 20 } } }, file: null, reduced: false, hasClassEdits: false, includeClassification: true });
    expect(t.truncated).toBe(true);
    expect(t.hasSource).toBe(false);
  });
});

describe('reload at higher density', () => {
  afterEach(() => bindFullFile(null));
  const high = { deviceMemoryGB: 16, isMobile: false, tier: 'high' as const };

  it('targets min(GPU ceiling, memory fit, declared count) from planLoad', () => {
    const f = synth('strided');
    const p = assessReload(f, high);
    const plan = planLoad({ sourceCount: f.declared!, budget: Math.min(GPU_HARD_POINT_CEILING, f.declared!), fileBytes: f.fileBytes, format: f.format, attributes: f.attributes, isMobile: false, deviceMemoryGB: 16 });
    expect(p.target).toBe(Math.min(plan.targetCount, GPU_HARD_POINT_CEILING, f.declared!));
    expect(p.target).toBeLessThanOrEqual(GPU_HARD_POINT_CEILING);
    expect(p.allowed).toBe(true);
    expect(p.allPoints).toBe(false);
    expect(p.confirm).toBe(`Shows ${compactPointCount(p.target)} of ${compactPointCount(f.declared!)} points (still a sample). Needs about ${formatGb(p.estimateBytes)} (estimated). May run slower.`);
    expect(p.label).toBe(`Reload at ${compactPointCount(p.target)} points`);
  });

  it('calls it all points only when the declared count would be resident', () => {
    const f = synth('strided', { resident: 1_000_000, declared: 3_500_000, fileBytes: 3_500_000 * 34 });
    const p = assessReload(f, high);
    expect(p.target).toBe(3_500_000);
    expect(p.allPoints).toBe(true);
    expect(p.label).toBe(`Reload all ${compactPointCount(3_500_000)} points`);
    expect(p.confirm).toMatch(/^Shows all /);
    expect(assessReload(synth('strided'), high).label).not.toContain('all');
  });

  it('refuses on a low tier, on mobile, and when it would not add points', () => {
    expect(assessReload(synth('strided'), { ...high, tier: 'low' }).allowed).toBe(false);
    expect(assessReload(synth('strided'), { deviceMemoryGB: 4, isMobile: true, tier: 'medium' }).allowed).toBe(false);
    const full = synth('strided', { resident: GPU_HARD_POINT_CEILING, declared: 20_000_000, fileBytes: 20_000_000 * 34 });
    expect(assessReload(full, high).reason).toBe(`${compactPointCount(GPU_HARD_POINT_CEILING)} of ${compactPointCount(20_000_000)} points are loaded. A reload would not add points on this device.`);
  });

  it('is not offered again for a layer that already holds most of what a reload would show', () => {
    const fresh = assessReload(synth('heavy'), high);
    expect(fresh.show).toBe(true);
    // The layer a reload at that target made, evened out under it.
    const reloaded = synth('heavy', { resident: Math.round(fresh.target * 0.77) });
    expect(assessReload(reloaded, high).show).toBe(false);
  });

  it('reads a heavy LAS again by ranges, and hides for a complete load', () => {
    const heavy = assessReload(synth('heavy'), high);
    // The file is never held whole, so only the decoded points count against memory.
    expect(heavy.allowed).toBe(true);
    expect(heavy.label).toBe(`Reload at ${compactPointCount(heavy.target)} points`);
    expect(heavy.target).toBeGreaterThan(synth('heavy').resident);
    expect(assessReload(synth('small'), high).show).toBe(false);
  });

  it('plans a LAS too large to hold as a ranged read, and a non-streaming format does not fit', () => {
    const las = synth('heavy');
    const plan = planLoad({ sourceCount: las.declared!, budget: GPU_HARD_POINT_CEILING, fileBytes: las.fileBytes, format: 'las', attributes: las.attributes, isMobile: false, deviceMemoryGB: 16, fileResident: false });
    expect(plan.buildThenStream).toBe(false);
    expect(plan.rangedRead).toBe(true);
    const ply = assessReload(synth('heavy', { format: 'ply' }), high);
    expect(ply.allowed).toBe(false);
    expect(ply.reason).toContain(`more than the ${formatGb(memoryCeilingBytes(16, false))} this device allows`);
    expect(ply.reason).not.toContain('streamed');
  });

  it('refuses while the layer\'s classes differ from the file, naming the cause', () => {
    const lead = (f: FullFileLayerFacts) => `${compactPointCount(f.resident)} of ${compactPointCount(f.declared!)} points are loaded. A reload reads the original file, so it is unavailable while this layer's classes differ from the file: `;
    const edited = synth('strided', { hasClassEdits: true, classCauses: { edited: true, derived: false } });
    expect(assessReload(edited, high).allowed).toBe(false);
    expect(assessReload(edited, high).reason).toBe(`${lead(edited)}it has manual class edits. Exporting with classification keeps them, and Save session stores them when they fit in the file.`);
    const derived = synth('strided', { hasClassEdits: true, classCauses: { edited: false, derived: true } });
    expect(assessReload(derived, high).allowed).toBe(false);
    expect(assessReload(derived, high).reason).toBe(`${lead(derived)}its classes were derived or cleared, not the producer's. Exporting with classification keeps them, and Save session stores them when they fit in the file.`);
    const both = synth('strided', { hasClassEdits: true, classCauses: { edited: true, derived: true } });
    expect(assessReload(both, high).reason).toBe(`${lead(both)}its classes were derived or cleared, not the producer's. Exporting with classification keeps them, and Save session stores them when they fit in the file.`);
    expect(assessReload(both, high).reason).not.toMatch(/save the session first|unsaved/i);
    // Derived codes the file records, unchanged since it was opened: not said to differ from the file.
    const reopened = synth('strided', { hasClassEdits: true, classCauses: { edited: false, derived: true, readFromFile: true } });
    expect(assessReload(reopened, high).allowed).toBe(false);
    expect(assessReload(reopened, high).reason).toBe(`${compactPointCount(reopened.resident)} of ${compactPointCount(reopened.declared!)} points are loaded. A reload is not offered while this layer holds derived classes, even when they were read from the file. Exporting with classification keeps them, and Save session stores them when they fit in the file.`);
    expect(assessReload(reopened, high).reason).not.toMatch(/differ from the file|not read from the file/);
    const undone = synth('strided', { hasClassEdits: true, classCauses: { edited: false, derived: false } });
    expect(assessReload(undone, high).reason).toBe(`${lead(undone)}its classes were changed in the app since it was opened. Exporting with classification keeps them, and Save session stores them when they fit in the file.`);
  });

  it('names the findings and compare difference a reload clears', () => {
    expect(assessReload(synth('strided'), high).confirm).not.toContain('Reloading clears');
    expect(assessReload(synth('strided', { findings: 1 }), high).confirm).toMatch(/ Reloading clears its 1 saved finding\.$/);
    expect(assessReload(synth('strided', { findings: 3, inCompare: true }), high).confirm)
      .toMatch(/ Reloading clears its 3 saved findings and the compare difference computed on it\.$/);
  });

  it('confirms, then hands the targeted layer to the host with the planned target', async () => {
    const f = synth('strided', { id: 'r' });
    const reload = vi.fn(async () => {});
    bindFullFile({ facts: (id) => (id === 'r' ? f : null), activeId: () => 'r', openExport: vi.fn(), reload });
    const ask = vi.fn(async () => true);
    const p = await useReload('r', high, ask);
    expect(ask).toHaveBeenCalledWith(p.confirm, 'Reload');
    expect(reload).toHaveBeenCalledWith('r', p.target);
  });

  it('decides again after the confirmation: class edits made while the dialog was open stop the reload', async () => {
    const f = { ...synth('strided', { id: 'r' }) } as { -readonly [K in keyof FullFileLayerFacts]: FullFileLayerFacts[K] };
    const reload = vi.fn(async () => {});
    const notify = vi.fn();
    bindFullFile({ facts: () => f, activeId: () => 'r', openExport: vi.fn(), reload, notify });
    await useReload('r', high, async () => {
      f.hasClassEdits = true;
      f.classCauses = { edited: true, derived: false };
      return true;
    });
    expect(reload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('classes differ from the file'));
  });

  it('does not start when a finding was added while the dialog was open, so none is cleared unnamed', async () => {
    const f = { ...synth('strided', { id: 'r', findings: 1 }) } as { -readonly [K in keyof FullFileLayerFacts]: FullFileLayerFacts[K] };
    const reload = vi.fn(async () => {});
    const notify = vi.fn();
    bindFullFile({ facts: () => f, activeId: () => 'r', openExport: vi.fn(), reload, notify });
    const asked: string[] = [];
    await useReload('r', high, async (message) => {
      asked.push(message);
      f.findings = 2;
      return true;
    });
    expect(asked[0]).toMatch(/clears its 1 saved finding\./);
    expect(reload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith('The layer changed while you confirmed, so the reload did not start. Nothing was cleared.');
  });

  it('says the layer changed when it is no longer reloadable after the confirmation', async () => {
    let f: FullFileLayerFacts | null = synth('strided', { id: 'r' });
    const reload = vi.fn(async () => {});
    const notify = vi.fn();
    bindFullFile({ facts: () => f, activeId: () => 'r', openExport: vi.fn(), reload, notify });
    await useReload('r', high, async () => { f = null; return true; });
    expect(reload).not.toHaveBeenCalled();
  });

  it('does not reload when the confirm is declined, and notifies a refusal', async () => {
    const notify = vi.fn();
    const reload = vi.fn(async () => {});
    bindFullFile({ facts: () => synth('strided', { id: 'q' }), activeId: () => 'q', openExport: vi.fn(), reload, notify });
    await useReload('q', high, async () => false);
    expect(reload).not.toHaveBeenCalled();
    await useReload('q', { ...high, tier: 'low' }, async () => true);
    expect(reload).not.toHaveBeenCalled();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('low performance tier'));
  });
});

describe('GPU point ceiling', () => {
  it('matches the upload guard in Viewer.ts', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/render/Viewer.ts', import.meta.url)), 'utf8');
    const m = src.match(/const GPU_HARD_POINT_CEILING = ([\d_]+);/);
    expect(Number(m![1].replace(/_/g, ''))).toBe(GPU_HARD_POINT_CEILING);
  });
});

describe('exportLayerHooks reload', () => {
  type Outcome = 'ok' | 'cancel' | 'fail' | 'busy' | 'two' | 'otherFile';
  function setup(outcome: Outcome) {
    const file = new File([new Uint8Array(4)], 'a.las');
    const clouds = ['old', 'other'];
    const sourceFiles = new Map<string, File>([['old', file]]);
    const removeLayer = vi.fn((id: string) => { clouds.splice(clouds.indexOf(id), 1); });
    const notify = vi.fn();
    const hooks = exportLayerHooks({
      scans: { activeId: 'other', setActive: () => {} },
      viewer: () => ({ getCloud: () => null, classificationEpoch: () => 0, classCodeChanges: () => 0, clouds: () => clouds }),
      sourceFiles, reduced: new Map(),
      reopen: async (f) => {
        if (outcome === 'fail') throw new Error('decode failed');
        if (outcome === 'two') {
          clouds.push('new', 'new2');
          sourceFiles.set('new', f);
          sourceFiles.set('new2', f);
          return;
        }
        if (outcome === 'otherFile') {
          clouds.push('new');
          sourceFiles.set('new', new File([new Uint8Array(4)], 'a.las'));
          return;
        }
        if (outcome !== 'ok') return; // cancelled, or the "Already loading" guard: no layer added
        clouds.push('new');
        sourceFiles.set('new', f);
      },
      removeLayer, notify,
    });
    return { hooks, clouds, removeLayer, notify };
  }

  it('replaces a layer that is not active once the reopened layer is in', async () => {
    const t = setup('ok');
    await t.hooks.reloadLayer!('old', 5);
    expect(t.removeLayer).toHaveBeenCalledWith('old');
    expect(t.clouds).toEqual(['other', 'new']);
    expect(t.notify).not.toHaveBeenCalled();
  });

  for (const outcome of ['cancel', 'fail', 'busy', 'two', 'otherFile'] as const) {
    it(`keeps the old layer when the reopen ends with ${outcome}`, async () => {
      const t = setup(outcome);
      await t.hooks.reloadLayer!('old', 5);
      expect(t.removeLayer).not.toHaveBeenCalled();
      expect(t.clouds.slice(0, 2)).toEqual(['old', 'other']);
      expect(t.notify).toHaveBeenCalledWith('The reload did not complete. The layer is unchanged.');
    });
  }
});

describe('exportLayerHooks class causes', () => {
  const hooksFor = (provenance: string, epoch: number, classHandEdits = epoch > 0, codeChanges = epoch) => exportLayerHooks({
    scans: { activeId: 'a', setActive: () => {} },
    viewer: () => ({
      getCloud: () => ({ classificationProvenance: provenance, pointCount: 1, classHandEdits }) as never,
      classificationEpoch: () => epoch,
      classCodeChanges: () => codeChanges,
      clouds: () => ['a'],
    }),
    sourceFiles: new Map(), reduced: new Map(),
    reopen: async () => {}, removeLayer: () => {}, notify: () => {},
  });

  it('names hand edits still applied only on source classes', () => {
    expect(hooksFor('source', 2).layerSource!('a')!.classCauses).toEqual({ edited: true, derived: false });
    // A clear and its Undo move the epoch but leave no hand edit: the classes still differ for the reload guard.
    const undone = hooksFor('source', 2, false).layerSource!('a')!;
    expect(undone.hasClassEdits).toBe(true);
    expect(undone.classCauses).toEqual({ edited: false, derived: false });
    expect(hooksFor('derived', 3).layerSource!('a')!.classCauses).toEqual({ edited: false, derived: true });
    // Derived codes as the file records them, unchanged since it was opened.
    expect(hooksFor('derived', 0).layerSource!('a')!.classCauses).toEqual({ edited: false, derived: true, readFromFile: true });
    expect(hooksFor('cleared', 1).layerSource!('a')!.classCauses).toEqual({ edited: false, derived: true });
    expect(hooksFor('source', 0).layerSource!('a')!.classCauses).toEqual({ edited: false, derived: false });
  });

  it('keeps file-recorded derived classes read from the file after a coordinate system change', () => {
    const epochs = new ClassificationEpochs();
    epochs.bumpForFrame('a');
    const facts = hooksFor('derived', epochs.current('a'), false, epochs.codeChanges('a')).layerSource!('a')!;
    expect(facts.classCauses).toEqual({ edited: false, derived: true, readFromFile: true });
    const reason = assessReload({ ...synth('strided'), hasClassEdits: facts.hasClassEdits, classCauses: facts.classCauses }, { deviceMemoryGB: 16, isMobile: false, tier: 'high' }).reason;
    expect(reason).toContain('even when they were read from the file');
    expect(reason).not.toContain('differ from the file');
    // A derive after the frame change does change the codes.
    epochs.bump('a');
    expect(hooksFor('derived', epochs.current('a'), false, epochs.codeChanges('a')).layerSource!('a')!.classCauses).toEqual({ edited: false, derived: true });
  });
});


describe('E57 fit check for Export all N points', () => {
  // openpitmine.e57: 26.9 M records, xyz + RGB, the file loadPlan.ts cites.
  const OPEN_PIT = {
    sourceCount: 26_910_771, fileBytes: 616_108_032, decodeBytesPerRecord: 6 * 8,
    attributes: { hasColor: true, hasIntensity: false, hasClassification: false, hasNormals: false },
  };
  const facts = (over: Partial<FullFileLayerFacts> = {}): FullFileLayerFacts => ({
    id: 'pit', hasSource: true, reduced: true, truncated: false, resident: 4_000_000,
    declared: OPEN_PIT.sourceCount, fileBytes: OPEN_PIT.fileBytes, format: 'e57', attributes: OPEN_PIT.attributes,
    hasClassEdits: false, includeClassification: false, ...over,
  });

  it('uses the decode planner estimate recorded at load', () => {
    const plan = planE57Decode({ ...OPEN_PIT, isMobile: false, deviceMemoryGB: 16 });
    const a = assessFullFile(facts({ e57FullDecodeEstimateBytes: plan.fullDecodeEstimateBytes }), desktop16);
    expect(a.estimateBytes).toBe(plan.fullDecodeEstimateBytes);
    expect(a.ceilingBytes).toBe(plan.ceilingBytes);
  });

  it('without a recorded estimate, matches the planner for the same columns', () => {
    const plan = planE57Decode({ ...OPEN_PIT, isMobile: false, deviceMemoryGB: 16 });
    expect(e57DecodeBytesFromAttributes(OPEN_PIT.attributes)).toBe(OPEN_PIT.decodeBytesPerRecord);
    expect(fullFileEstimateBytes(facts(), OPEN_PIT.sourceCount)).toBe(plan.fullDecodeEstimateBytes);
    const generic = estimateMemoryBytes({
      pointCount: OPEN_PIT.sourceCount, attributes: OPEN_PIT.attributes, fileBytes: OPEN_PIT.fileBytes, format: 'e57',
    });
    expect(generic).toBeLessThan(plan.fullDecodeEstimateBytes);
  });

  it('holds E57 to the whole-file decode cap and refuses over it with the figures', () => {
    expect(fullFileCeilingBytes('e57', desktop16)).toBe(E57_DECODE_CEILING_BYTES);
    expect(fullFileCeilingBytes('las', desktop16)).toBe(memoryCeilingBytes(16, false));
    const a = assessFullFile(facts(), desktop16);
    expect(a.show).toBe(true);
    expect(a.allowed).toBe(false);
    expect(a.estimateBytes).toBeGreaterThan(E57_DECODE_CEILING_BYTES);
    expect(a.reason).toBe(`Exporting every point needs about ${formatGb(a.estimateBytes)}; this device allows about ${formatGb(E57_DECODE_CEILING_BYTES)}.`);
  });

  it('allows an E57 whose planner estimate fits under the cap', () => {
    const a = assessFullFile(facts({ declared: 5_000_000, fileBytes: 120_000_000, resident: 1_000_000 }), desktop16);
    expect(a.estimateBytes).toBeLessThanOrEqual(E57_DECODE_CEILING_BYTES);
    expect(a.allowed).toBe(true);
  });

  it('layerFacts carries the recorded estimate from the cloud metadata', () => {
    const f = layerFacts({
      id: 'pit',
      cloud: { pointCount: 10, declaredPointCount: 100, sourceFormat: 'e57', metadata: { e57FullDecodeEstimateBytes: 123 } },
      file: { size: 1 }, reduced: true, hasClassEdits: false, includeClassification: false,
    });
    expect(f.e57FullDecodeEstimateBytes).toBe(123);
  });

  it('a strided re-decode is refused, never written as the full file', () => {
    expect(fullDecodeRefusal({ pointCount: 13_455_386, loadStride: 2, declaredPointCount: 26_910_771 })).toBe(
      `The full-resolution re-decode read ${compactPointCount(13_455_386)} of ${compactPointCount(26_910_771)} points (one record in 2) to fit memory, so nothing was exported.`,
    );
    expect(fullDecodeRefusal({ pointCount: 26_910_771, loadStride: 1, declaredPointCount: 26_910_771 })).toBeNull();
    expect(fullDecodeRefusal({ pointCount: 900 })).toBeNull();
    expect(fullDecodeRefusal({ pointCount: 60, declaredPointCount: 100, metadata: { truncation: { read: 60, declared: 100 } } })).toBe(
      'The source file ends after 60 of its 100 declared points, so nothing was exported as the full file.',
    );
    expect(fullDecodeRefusal({ pointCount: 80, declaredPointCount: 100, loadStride: 1 })).toBe(
      'The full-resolution re-decode read 80 of 100 declared points, so nothing was exported as the full file.',
    );
  });
});

describe('reload commit guard', () => {
  /** A viewer whose layers are real objects with a class epoch and provenance. */
  function scene(duringReopen: (w: ReturnType<typeof scene>, file: File) => void) {
    const file = new File([new Uint8Array(4)], 'a.las');
    const layers = new Map<string, { classificationProvenance: string }>([
      ['old', { classificationProvenance: 'source' }],
      ['other', { classificationProvenance: 'source' }],
    ]);
    const epochs = new Map<string, number>([['old', 0], ['other', 0], ['new', 0]]);
    const ledger = new SessionFindings();
    ledger.retarget('old');
    const sourceFiles = new Map<string, File>([['old', file]]);
    const active = { id: 'other' as string | null };
    const removeLayer = vi.fn((id: string) => { layers.delete(id); });
    const setActive = vi.fn((id: string) => { active.id = id; });
    const notify = vi.fn();
    const world = {
      file, layers, epochs, ledger, sourceFiles, active, removeLayer, setActive, notify, seenBudget: [] as (number | null)[],
      hooks: null as unknown as ReturnType<typeof exportLayerHooks>,
    };
    world.hooks = exportLayerHooks({
      scans: { get activeId() { return active.id; }, setActive },
      viewer: () => ({
        getCloud: (id: string) => (layers.get(id) ?? null) as never,
        classificationEpoch: (id: string) => epochs.get(id) ?? 0,
        classCodeChanges: (id: string) => epochs.get(id) ?? 0,
        clouds: () => [...layers.keys()],
      }),
      sourceFiles, reduced: new Map(),
      reopen: async (f) => {
        world.seenBudget.push(takeReloadBudget(f));
        await Promise.resolve();
        layers.set('new', { classificationProvenance: 'source' });
        sourceFiles.set('new', f);
        duringReopen(world, f);
      },
      removeLayer, notify,
      findingsRevision: (id) => ledger.revisionFor(id),
    });
    return world;
  }

  it('replaces exactly the original layer when nothing changed', async () => {
    const w = scene(() => {});
    await w.hooks.reloadLayer!('old', 8_000_000);
    expect(w.removeLayer).toHaveBeenCalledTimes(1);
    expect(w.removeLayer).toHaveBeenCalledWith('old');
    expect([...w.layers.keys()]).toEqual(['other', 'new']);
    expect(w.notify).not.toHaveBeenCalled();
  });

  it('hands the raised budget to the open of this file only, once', async () => {
    const w = scene(() => {});
    await w.hooks.reloadLayer!('old', 8_000_000);
    expect(w.seenBudget).toEqual([8_000_000]);
    armReloadBudget(w.file, 5);
    expect(takeReloadBudget(new File([new Uint8Array(4)], 'b.las'))).toBeNull();
    expect(takeReloadBudget(w.file)).toBe(5);
    expect(takeReloadBudget(w.file)).toBeNull();
    // Nothing stays armed once the reload withdraws a budget no open took.
    armReloadBudget(w.file, 7);
    disarmReloadBudget();
    expect(takeReloadBudget(w.file)).toBeNull();
  });

  const refusals: Array<[string, (w: ReturnType<typeof scene>) => void, RegExp]> = [
    ['a class edit while it decodes', (w) => { w.epochs.set('old', 1); }, /its classes changed/],
    ['classes derived while it decodes', (w) => { w.layers.set('old', { classificationProvenance: 'derived' }); }, /its classes changed/],
    ['the source file swapped while it decodes', (w) => { w.sourceFiles.set('old', new File([new Uint8Array(4)], 'a.las')); }, /its source file changed/],
    ['the layer replaced by another cloud while it decodes', (w) => { w.layers.set('old', { classificationProvenance: 'source' }); }, /the layer was replaced or closed/],
  ];
  for (const [name, change, message] of refusals) {
    it(`keeps the original and closes the new copy after ${name}`, async () => {
      const w = scene((world) => change(world));
      await w.hooks.reloadLayer!('old', 5);
      expect(w.removeLayer).not.toHaveBeenCalledWith('old');
      expect(w.removeLayer).toHaveBeenCalledWith('new');
      expect(w.setActive).toHaveBeenCalledWith('old');
      expect(w.layers.has('old')).toBe(true);
      expect(w.layers.has('new')).toBe(false);
      expect(w.notify).toHaveBeenCalledTimes(1);
      expect(w.notify.mock.calls[0][0]).toMatch(/^The reload was refused: /);
      expect(w.notify.mock.calls[0][0]).toMatch(message);
      expect(w.notify.mock.calls[0][0]).toMatch(/original layer and its edits are kept/);
    });
  }

  it('keeps a finding added on the reloaded copy while it loads, after the copy replaces the original', async () => {
    const w = scene((world) => { world.ledger.retarget('new'); world.ledger.add({ label: 'Stockpile volume', value: 1, unit: 'm³' }); });
    await w.hooks.reloadLayer!('old', 5);
    expect(w.removeLayer).toHaveBeenCalledWith('old');
    expect(w.layers.has('new')).toBe(true);
    expect(w.ledger.countFor('new')).toBe(1);
  });

  const finding = { label: 'Stockpile volume', value: 1, unit: 'm³' };
  const findingRefusals: Array<[string, (w: ReturnType<typeof scene>) => void]> = [
    ['a finding added', (w) => { w.ledger.add(finding); }],
    ['a finding edited', (w) => { w.ledger.remove(0); w.ledger.add({ ...finding, value: 2 }); }],
    ['a finding deleted', (w) => { w.ledger.remove(0); }],
  ];
  for (const [name, change] of findingRefusals) {
    it(`keeps the original layer and its findings after ${name} while it decodes`, async () => {
      const w2 = scene((world) => change(world));
      if (name !== 'a finding added') w2.ledger.add(finding);
      await w2.hooks.reloadLayer!('old', 5);
      expect(w2.removeLayer).not.toHaveBeenCalledWith('old');
      expect(w2.layers.has('old')).toBe(true);
      expect(w2.layers.has('new')).toBe(false);
      expect(w2.notify.mock.calls[0][0]).toMatch(/its findings changed/);
      expect(w2.ledger.countFor('old')).toBe(name === 'a finding deleted' ? 0 : 1);
    });
  }

  it('keeps both layers when the reloaded copy holds findings of its own', async () => {
    const w = scene((world) => { world.ledger.add(finding); world.ledger.retarget('new'); world.ledger.add(finding); world.ledger.retarget('old'); });
    await w.hooks.reloadLayer!('old', 5);
    expect(w.removeLayer).not.toHaveBeenCalled();
    expect(w.notify.mock.calls[0][0]).toMatch(/reloaded copy was kept beside it/);
  });

  it('keeps both layers when the reloaded copy was edited too', async () => {
    const w = scene((world) => { world.epochs.set('old', 1); world.epochs.set('new', 1); });
    await w.hooks.reloadLayer!('old', 5);
    expect(w.removeLayer).not.toHaveBeenCalled();
    expect([...w.layers.keys()].sort()).toEqual(['new', 'old', 'other']);
    expect(w.notify.mock.calls[0][0]).toMatch(/reloaded copy was kept beside it/);
  });

  it('keeps the reloaded layer when the original was closed during the reload', async () => {
    const w = scene((world) => { world.layers.delete('old'); });
    await w.hooks.reloadLayer!('old', 5);
    expect(w.removeLayer).not.toHaveBeenCalled();
    expect(w.layers.has('new')).toBe(true);
    expect(w.notify).toHaveBeenCalledWith('The layer was closed while it reloaded, so the reloaded copy stays.');
  });
});

