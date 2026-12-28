/**
 * uxDestructiveAndPaint.test.ts
 *
 * Two friction points that share a shape: the app did something the user could
 * not see coming, and something the user could not see happening.
 *
 * The layer row's `×` promised only "Remove … from the scene". On the last
 * layer it also cleared placed measurements, saved views and annotations, and
 * `MeasureController.reset()` takes no snapshot, so the measurements had no
 * undo. `removalClosesScan` is that rule as a predicate; the source assertion
 * below pins the handler to it, because the predicate on its own would pass
 * even if nothing called it.
 *
 * `openScan` writes "Preparing display" and then "Rendering", and clears
 * both, with no await in between: the last await in the function is
 * `await viewer.ready`, well above the first of those writes. One task, so the
 * browser painted neither, and the user watched the previous line freeze
 * through the whole GPU attach. The assertions here read the source, since the
 * shell cannot be imported in Node and the defect is the ABSENCE of a yield
 * rather than a value any fake can observe.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { removalClosesScan } from '../src/ui/Inspector';

const ROOT = join(import.meta.dirname, '..');
const inspectorSrc = readFileSync(join(ROOT, 'src/ui/Inspector.ts'), 'utf8');
const openScanSrc = readFileSync(join(ROOT, 'src/app/openScan.ts'), 'utf8');

describe('removing a layer only warns when it closes the scan', () => {
  it('treats the last layer as a scan close', () => {
    expect(removalClosesScan(1)).toBe(true);
  });

  it('treats a removal that leaves layers behind as a plain removal', () => {
    for (const count of [2, 3, 12]) expect(removalClosesScan(count)).toBe(false);
  });

  it('does not treat the last static layer as a scan close while a stream is open', () => {
    // An out-of-core stream opened beside a static layer stays when that layer
    // goes, so nothing closes and nothing is cleared.
    expect(removalClosesScan(1, true)).toBe(false);
    expect(removalClosesScan(1, false)).toBe(true);
  });

  it('errs toward warning when the count is somehow zero', () => {
    // A row exists, so the count should never be 0. If it is, the tree is not
    // what this code thinks it is, and a confirm is the safe side to be wrong on.
    expect(removalClosesScan(0)).toBe(true);
  });

  it('routes the row button through the rule and through the styled confirm', () => {
    // With the shared iconButton() helper, the remove button's
    // click handler is the `onClick` passed to `iconButton({...})` rather
    // than a standalone `remove.addEventListener('click', ...)`.
    const handler = inspectorSrc.slice(
      inspectorSrc.indexOf('const remove = iconButton({'),
      inspectorSrc.indexOf("const crs = el('span'"),
    );
    expect(handler).not.toBe('');
    expect(handler).toContain('removalClosesScan(this._layerRows.size, this._cb.streamStays?.())');
    expect(handler).toContain('openConfirm(');
    // The confirm has to name what is actually lost. A dialog that says only
    // "are you sure" would pass a shape check and tell the user nothing.
    expect(handler).toMatch(/measurements/i);
    expect(handler).toMatch(/cannot be restored/i);
  });

  it('never calls onRemove straight from the listener without passing the rule', () => {
    // The pre-fix listener was `() => this._cb.onRemove(id)` on one line,
    // and with the helper that shape would show up as `onClick: () =>
    // this._cb.onRemove(id)` — neither exists in the real handler, which
    // always checks removalClosesScan first.
    expect(inspectorSrc).not.toContain("remove.addEventListener('click', () => this._cb.onRemove(id));");
    expect(inspectorSrc).not.toContain('onClick: () => this._cb.onRemove(id)');
  });
});

describe('the attach phase yields so its status lines can paint', () => {
  /**
   * Line index (0-based) of the ONE occurrence of `needle`. A needle that
   * repeats is rejected rather than silently resolved to the first hit, since
   * every ordering assertion below would then be measuring the wrong line.
   */
  function lineOf(needle: string): number {
    const src = openScanSrc.split('\n');
    const hits = src.reduce<number[]>((a, l, i) => (l.includes(needle) ? [...a, i] : a), []);
    expect(hits, `expected exactly one \`${needle}\` in openScan.ts`).toHaveLength(1);
    return hits[0];
  }

  /** Line index of the first occurrence of `needle` at or after `from`. */
  function lineOfAfter(needle: string, from: number): number {
    const src = openScanSrc.split('\n');
    const at = src.findIndex((l, i) => i >= from && l.includes(needle));
    expect(at, `not found after line ${from} in openScan.ts: ${needle}`).toBeGreaterThan(-1);
    return at;
  }

  const lines = openScanSrc.split('\n');
  const readyAt = lineOf('await viewer.ready;');
  const uploadingAt = lineOf("formatProgress({ stage: 'uploading' })");
  const renderingAt = lineOf("formatProgress({ stage: 'rendering' })");
  const addAt = lineOf('const id = viewer.addCloud(result.cloud');
  const clearAt = lineOfAfter('deps.dropZone.setProgress(null);', renderingAt);

  /** Does a `setTimeout` yield appear within `window` lines after `from`? */
  function yieldsWithin(from: number, window: number): boolean {
    return lines
      .slice(from + 1, from + 1 + window)
      .some((l) => l.includes('setTimeout(resolve'));
  }

  it('still has both attach status lines after the last natural await', () => {
    // If this fails the file was restructured and the guard below is measuring
    // the wrong region, which is worse than no guard.
    expect(uploadingAt).toBeGreaterThan(readyAt);
    expect(renderingAt).toBeGreaterThan(uploadingAt);
    expect(clearAt).toBeGreaterThan(renderingAt);
  });

  it('yields after "Preparing display", before the GPU attach', () => {
    expect(yieldsWithin(uploadingAt, 14)).toBe(true);
  });

  it('yields after "Rendering", before framing and the first colour pass', () => {
    expect(yieldsWithin(renderingAt, 8)).toBe(true);
  });

  it('checks cancellation before hiding the empty state, not after', () => {
    // A yield is a real task boundary, so a Cancel click queued during the
    // decode's tail is dispatched inside the first gap. Hiding the empty state
    // on the way out of a cancelled load strands the user on a blank stage:
    // nothing outside `resetToEmptyState` puts it back.
    const abortAt = lineOf('if (source.signal.aborted) throw new LoadCancelledError();');
    const hideAt = lineOfAfter('deps.stage.hideEmptyState();', uploadingAt);
    expect(abortAt).toBeGreaterThan(uploadingAt);
    expect(hideAt).toBeGreaterThan(abortAt);
  });

  it('checks cancellation before a preview hides the empty state too', () => {
    // The preview lands from the loader while the decode runs, so a Cancel can
    // already have been clicked; the same rule holds for that earlier site.
    const previewAbortAt = lineOf('if (controller.signal.aborted) return;');
    const hideAt = lineOfAfter('deps.stage.hideEmptyState();', previewAbortAt);
    expect(hideAt).toBeLessThan(uploadingAt);
    expect(hideAt - previewAbortAt).toBeLessThanOrEqual(2);
  });

  it('retires Cancel at the commit boundary rather than throwing past it', () => {
    // Once the cloud is in the scene nothing below rolls it back, so an abort
    // after that point would abandon a half-revealed scan: no layer row to
    // remove it by, no Close in the dock, no way out but a reload. The control
    // goes away at the boundary instead, and no abort check follows it. The one
    // throw past it is for a scan Close scan has already taken out of the scene.
    const retireAt = lineOfAfter('deps.dropZone.setCancelHandler(null);', addAt);
    expect(retireAt).toBeGreaterThan(addAt);
    expect(retireAt).toBeLessThan(renderingAt);
    const afterCommit = lines.slice(addAt, clearAt);
    expect(afterCommit.join('\n')).not.toContain('.aborted');
    for (const l of afterCommit.filter((line) => line.includes('throw '))) {
      expect(l.trim()).toBe('if (!viewer.clouds().includes(id)) throw new LoadCancelledError();');
    }
  });

  it('uses setTimeout rather than requestAnimationFrame for the yield', () => {
    // rAF resumes inside the same frame's rendering steps, so it still lands
    // before paint. The pre-compute yield in terrainAnalysisRunner uses
    // setTimeout for the same reason. Comment lines are stripped: the reason
    // above is written down in the source, and matching prose would make this
    // assert on a comment rather than on what runs.
    const code = lines
      .slice(uploadingAt, clearAt + 1)
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join('\n');
    expect(code).toContain('setTimeout(resolve');
    expect(code).not.toContain('requestAnimationFrame');
  });
});
