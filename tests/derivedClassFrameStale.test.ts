/**
 * A derived classification is only meaningful in the frame it was derived under.
 *
 * `classifierOptions` restates physical metre thresholds in source units, so the
 * class codes depend on the resolved frame. The in-flight race is already
 * refused — both derive paths capture `crsRevision` and will not land after a
 * change. This covers the COMPLETED one: classes derived under revision 10 stay
 * attached after the operator corrects the frame to revision 11, and a later
 * analysis consumed them as current.
 *
 * The fix marks them stale rather than deleting them. The bytes are the user's
 * work and a derive costs seconds; the epoch is what every downstream freshness
 * gate already reads.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  noteDerivedClassesFrameChanged,
  CLASS_FRAME_STALE_NOTICE,
  CLASS_FRAME_STALE_FILLED_NOTICE,
  CLASS_FRAME_STALE_MIXED_NOTICE,
} from '../src/app/classLegendRefresh';

describe('a frame change over a derived classification', () => {
  it('clears the terrain cache and says why', () => {
    const clearTerrainCache = vi.fn();
    const noteStale = vi.fn();
    noteDerivedClassesFrameChanged({
      invalidate: () => ['cloud_0'], clearTerrainCache, noteStale,
    });
    expect(clearTerrainCache).toHaveBeenCalledOnce();
    expect(noteStale).toHaveBeenCalledWith(CLASS_FRAME_STALE_NOTICE, ['cloud_0']);
  });

  it('does nothing at all when nothing was derived', () => {
    const clearTerrainCache = vi.fn();
    const noteStale = vi.fn();
    noteDerivedClassesFrameChanged({
      invalidate: () => [], clearTerrainCache, noteStale,
    });
    // A producer-classified scan carries no frame-dependent thresholds, so a
    // CRS change must cost it nothing and say nothing.
    expect(clearTerrainCache).not.toHaveBeenCalled();
    expect(noteStale).not.toHaveBeenCalled();
  });

  it('says a filled scan loses all its classes to analysis and names Restore, then Fill', () => {
    // Analysis withholds a filled scan's whole array, the file's kept codes
    // included. Fill refuses a filled scan until Restore brings the file's
    // codes back, and checking the classes changes nothing.
    const noteStale = vi.fn();
    noteDerivedClassesFrameChanged({ invalidate: () => ['f'], clearTerrainCache: () => {}, noteStale, filled: (id) => id === 'f' });
    expect(noteStale).toHaveBeenCalledWith(CLASS_FRAME_STALE_FILLED_NOTICE, ['f']);
    expect(CLASS_FRAME_STALE_FILLED_NOTICE).toMatch(/Coordinate system or up axis changed/);
    expect(CLASS_FRAME_STALE_FILLED_NOTICE).toMatch(/leaves out every class on a filled scan, the file's own included/);
    expect(CLASS_FRAME_STALE_FILLED_NOTICE).toMatch(/Where the Classes page offers Restore earlier classes, press it, then Fill unclassified points\./);
    expect(CLASS_FRAME_STALE_FILLED_NOTICE).not.toMatch(/check them on the Classes page|before analysing again|Auto-classify/);
  });

  it('names Classify only where the Classes page offers it when filled and whole-scan classes went stale together', () => {
    const noteStale = vi.fn();
    noteDerivedClassesFrameChanged({ invalidate: () => ['f', 'd'], clearTerrainCache: () => {}, noteStale, filled: (id) => id === 'f' });
    expect(noteStale).toHaveBeenCalledWith(CLASS_FRAME_STALE_MIXED_NOTICE, ['f', 'd']);
    expect(CLASS_FRAME_STALE_MIXED_NOTICE).toMatch(/where the Classes page offers it/);
    expect(CLASS_FRAME_STALE_MIXED_NOTICE).toMatch(/every class on a filled scan, the file's own included/);
    expect(CLASS_FRAME_STALE_MIXED_NOTICE).toMatch(/press Restore earlier classes where offered, then Fill unclassified points\./);
    // No filled scan: the whole-scan notice, as before.
    const plain = vi.fn();
    noteDerivedClassesFrameChanged({ invalidate: () => ['d'], clearTerrainCache: () => {}, noteStale: plain, filled: () => false });
    expect(plain).toHaveBeenCalledWith(CLASS_FRAME_STALE_NOTICE, ['d']);
  });

  it('gives the frame fix, not Restore then Fill, when the new frame makes the runs refuse', () => {
    // Restore would replace the fill and Fill would then refuse in this frame,
    // so following the usual advice would lose the fill.
    const cases = [
      { frame: { isGeographic: true, verticalScaleState: 'valid' as const }, why: /coordinates are in degrees, so the metre thresholds cannot be applied\. Reproject it to a projected CRS first\./ },
      { frame: { isGeographic: false, verticalScaleState: 'invalid' as const }, why: /height unit of this scan\u2019s coordinate system could not be read.*Correct the vertical unit of the CRS first\./ },
    ];
    for (const { frame, why } of cases) {
      const filledOnly = vi.fn();
      noteDerivedClassesFrameChanged({ invalidate: () => ['f'], clearTerrainCache: () => {}, noteStale: filledOnly, filled: (id) => id === 'f', frame: () => frame });
      const filledText = String(filledOnly.mock.calls[0]![0]);
      expect(filledText).toMatch(/leaves out every class on a filled scan, the file's own included\. Fill unclassified points cannot run here: /);
      expect(filledText).toMatch(why);
      expect(filledText).not.toMatch(/Restore earlier classes|Auto-classify/);

      const mixed = vi.fn();
      noteDerivedClassesFrameChanged({ invalidate: () => ['f', 'd'], clearTerrainCache: () => {}, noteStale: mixed, filled: (id) => id === 'f', frame: () => frame });
      const mixedText = String(mixed.mock.calls[0]![0]);
      expect(mixedText).toMatch(/the file's own included\. Auto-classify scan and Fill unclassified points cannot run here: /);
      expect(mixedText).toMatch(why);
      expect(mixedText).not.toMatch(/Restore earlier classes|Re-run Classify/);

      const derived = vi.fn();
      noteDerivedClassesFrameChanged({ invalidate: () => ['d'], clearTerrainCache: () => {}, noteStale: derived, filled: () => false, frame: () => frame });
      const derivedText = String(derived.mock.calls[0]![0]);
      expect(derivedText).toMatch(/no longer current\. Auto-classify scan cannot run here: /);
      expect(derivedText).toMatch(why);
      expect(derivedText).not.toMatch(/re-run Classify/i);
    }
    // A frame the runs work in keeps the usual advice.
    const ok = vi.fn();
    noteDerivedClassesFrameChanged({ invalidate: () => ['f'], clearTerrainCache: () => {}, noteStale: ok, filled: () => true, frame: () => ({ isGeographic: false, verticalScaleState: 'absent' }) });
    expect(ok).toHaveBeenCalledWith(CLASS_FRAME_STALE_FILLED_NOTICE, ['f']);
  });

  it('says the classes were not edited, because they were not', () => {
    // The edit notice would be a false statement here: the bytes did not
    // change, their basis did.
    expect(CLASS_FRAME_STALE_NOTICE).toMatch(/Coordinate system or up axis changed/i);
    expect(CLASS_FRAME_STALE_NOTICE).not.toMatch(/Classification edited/i);
    expect(CLASS_FRAME_STALE_NOTICE).toMatch(/re-run Classify/i);
  });
});

describe('the viewer marks only DERIVED classifications', () => {
  it('bumps the epoch for a derived cloud and leaves a producer one alone', async () => {
    const src = await import('node:fs').then((fs) =>
      fs.readFileSync('src/render/Viewer.ts', 'utf8'));
    const i = src.indexOf('invalidateDerivedClassificationsForFrame');
    expect(i, 'method missing').toBeGreaterThan(0);
    const body = src.slice(i, i + 400);
    expect(body).toMatch(/classificationIsDerived/);
    // A frame change bumps through bumpForFrame, which does not count as a
    // class code change. A plain bump would make the reload reason say the
    // classes differ from the file after a coordinate system change.
    expect(body).toMatch(/_classEpochs\.bumpForFrame\(id\)/);
    expect(body).not.toMatch(/_classEpochs\.bump\(id\)/);
    // The code-change count callers read comes from the epoch store.
    expect(src).toMatch(/classCodeChanges\(id: string\): number \{ return this\._classEpochs\.codeChanges\(id\); \}/);
    // It must not delete or overwrite anything.
    expect(body).not.toMatch(/delete|splice|= null|applyDerivedClassification/);
  });

  it('is wired to the frame change through the shell', async () => {
    const fs = await import('node:fs');
    const main = fs.readFileSync('src/main.ts', 'utf8');
    const i = main.indexOf('wireFrameChange({');
    expect(i).toBeGreaterThan(0);
    const block = main.slice(i, i + 900);
    expect(block).toMatch(/invalidateDerivedClassificationsForFrame/);
    expect(block).toMatch(/abortAndClearCache/);
    expect(block).toMatch(/filled: \(id\) => viewer\?\.getCloud\(id\)\?\.classMark\.filled === true/);
    expect(block).toMatch(/frame: \(\) => crsService\.context\(\)/);
    // The wiring subscribes and calls the invalidation helper on a revision change.
    const wiring = fs.readFileSync('src/app/classLegendRefresh.ts', 'utf8');
    const w = wiring.indexOf('export function wireFrameChange');
    const body = wiring.slice(w, w + 900);
    expect(body).toMatch(/crsService\.subscribe/);
    expect(body).toMatch(/noteDerivedClassesFrameChanged\(/);
    expect(body).toMatch(/if \(rev === seen\) return;/);
    expect(body).toMatch(/filled: deps\.filled/);
    expect(body).toMatch(/frame: deps\.frame/);
  });
});
