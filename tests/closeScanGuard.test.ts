import { describe, it, expect, vi } from 'vitest';
import {
  createCloseScanGuard, describeDiscardableWork, hasDiscardableWork,
  type DiscardableWork, type CloseScanGuardDeps,
} from '../src/app/closeScanGuard';
import type { ConfirmChoice, ConfirmOptions } from '../src/ui/Modal';

const NONE: DiscardableWork = { measurements: 0, annotations: 0, views: 0, classEdits: false, results: 0 };

function setup(work: Partial<DiscardableWork>, choice: ConfirmChoice = 'cancel', withSave = true) {
  const close = vi.fn();
  const saveSession = vi.fn(async () => true);
  const onSaveFailed = vi.fn();
  const confirm = vi.fn(async (_o: ConfirmOptions) => choice);
  const deps: CloseScanGuardDeps = { work: () => ({ ...NONE, ...work }), close, confirm, onSaveFailed, ...(withSave ? { saveSession } : {}) };
  return { guard: createCloseScanGuard(deps), close, saveSession, confirm, onSaveFailed };
}

describe('close scan guard', () => {
  it('closes without a dialog when nothing would be lost', async () => {
    const t = setup({});
    expect(await t.guard()).toBe(true);
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it.each<[string, Partial<DiscardableWork>]>([
    ['measurements', { measurements: 2 }],
    ['annotations', { annotations: 1 }],
    ['saved views', { views: 3 }],
    ['class edits', { classEdits: true }],
    ['ready results', { results: 1 }],
  ])('asks first for %s', async (_n, work) => {
    const t = setup(work);
    expect(hasDiscardableWork({ ...NONE, ...work })).toBe(true);
    await t.guard();
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.close).not.toHaveBeenCalled();
  });

  it('asks first when the only work is an annotation card with unsaved changes', async () => {
    const t = setup({ draft: true });
    expect(hasDiscardableWork({ ...NONE, draft: true })).toBe(true);
    await t.guard();
    expect(t.confirm).toHaveBeenCalledTimes(1);
    const message = t.confirm.mock.calls[0]![0].message;
    expect(message).toContain('Closing the scan discards an unsaved annotation edit.');
    expect(message).toContain('This cannot be undone.');
    expect(t.confirm.mock.calls[0]![0].alternateLabel).toBeUndefined();
    expect(t.close).not.toHaveBeenCalled();
  });

  it('says that attached files are not in the session file, only when some are held', async () => {
    const t = setup({ annotations: 1, attachedFiles: 2 });
    await t.guard();
    expect(t.confirm.mock.calls[0]![0].message).toBe('Closing the scan discards 1 annotation.\nSave the session first to keep your measurements, annotations and views.\nAttached files are not in the session file. Create a review package to keep them.');
    const none = setup({ annotations: 1, attachedFiles: 0 });
    await none.guard();
    expect(none.confirm.mock.calls[0]![0].message).not.toContain('Attached files');
  });

  it('says how many items the session file cannot hold', async () => {
    const t = setup({ measurements: 3, withoutScan: 2 });
    await t.guard();
    expect(t.confirm.mock.calls[0]![0].message).toBe('Closing the scan discards 3 measurements.\nSave the session first to keep your measurements, annotations and views.\n2 items are on a scan that is not open. The session file does not hold them.');
  });

  it('asks the caller once more after the prompt, and keeps the scan when it says no', async () => {
    const order: string[] = [];
    const t = setup({ measurements: 1 }, 'confirm');
    t.confirm.mockImplementation(async () => { order.push('prompt'); return 'confirm'; });
    expect(await t.guard(async () => { order.push('check'); return false; })).toBe(false);
    expect(order).toEqual(['prompt', 'check']);
    expect(t.close).not.toHaveBeenCalled();
    expect(await t.guard(async () => true)).toBe(true);
    expect(t.close).toHaveBeenCalledTimes(1);
    // Nothing to lose: no prompt, and the check still decides.
    const quiet = setup({});
    expect(await quiet.guard(async () => false)).toBe(false);
    expect(quiet.close).not.toHaveBeenCalled();
    // A declined prompt asks nothing.
    const still = vi.fn(async () => true);
    expect(await setup({ measurements: 1 }, 'cancel').guard(still)).toBe(false);
    expect(still).not.toHaveBeenCalled();
  });

  it('leaves everything untouched on cancel', async () => {
    const t = setup({ measurements: 1 }, 'cancel');
    expect(await t.guard()).toBe(false);
    expect(t.close).not.toHaveBeenCalled();
    expect(t.saveSession).not.toHaveBeenCalled();
  });

  it('closes on confirm without saving', async () => {
    const t = setup({ annotations: 1 }, 'confirm');
    expect(await t.guard()).toBe(true);
    expect(t.saveSession).not.toHaveBeenCalled();
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it('saves the session, asks whether the file arrived, then closes', async () => {
    const order: string[] = [];
    const t = setup({ measurements: 1 }, 'alternate');
    t.confirm.mockImplementationOnce(async () => 'alternate').mockImplementationOnce(async (o) => { order.push(o.title); return 'confirm'; });
    t.saveSession.mockImplementation(async () => { order.push('save'); return true; });
    t.close.mockImplementation(() => { order.push('close'); });
    expect(await t.guard()).toBe(true);
    expect(order).toEqual(['save', 'Is the session file saved?', 'close']);
    const asked = t.confirm.mock.calls[1]![0];
    expect([asked.confirmLabel, asked.cancelLabel, asked.alternateLabel]).toEqual(['Close scan', 'Keep scan open', undefined]);
    expect(asked.message).toBe('Check your downloads for the session file before the scan closes.\nOpenLiDARViewer cannot tell whether the browser saved it.');
  });

  it('keeps the scan when the user says the file did not arrive', async () => {
    const t = setup({ measurements: 1 }, 'alternate');
    t.confirm.mockImplementationOnce(async () => 'alternate').mockImplementationOnce(async () => 'cancel');
    const still = vi.fn(async () => true);
    expect(await t.guard(still)).toBe(false);
    expect(t.saveSession).toHaveBeenCalledTimes(1);
    expect(still).not.toHaveBeenCalled();
    expect(t.close).not.toHaveBeenCalled();
    expect(t.onSaveFailed).not.toHaveBeenCalled();
  });

  it('asks first when the only work is a shape being drawn, and offers no save, as the session does not hold it', async () => {
    const t = setup({ openShape: true });
    expect(await t.guard()).toBe(false);
    expect(t.confirm.mock.calls[0]![0].message).toBe('Closing the scan discards an unfinished measurement.\nThis cannot be undone.');
    expect(t.confirm.mock.calls[0]![0].alternateLabel).toBeUndefined();
    const both = setup({ measurements: 1, openShape: true });
    await both.guard();
    expect(both.confirm.mock.calls[0]![0].message).toBe('Closing the scan discards 1 measurement, an unfinished measurement.\nSave the session first to keep your measurements, annotations and views.\nThe session file does not hold the unfinished measurement.');
  });

  it('keeps the scan open and says so when the save throws', async () => {
    const t = setup({ measurements: 1 }, 'alternate');
    t.saveSession.mockRejectedValue(new Error('disk'));
    expect(await t.guard()).toBe(false);
    expect(t.close).not.toHaveBeenCalled();
    expect(t.onSaveFailed).toHaveBeenCalledTimes(1);
  });

  it('keeps the scan open and says so when the save is refused without writing', async () => {
    const t = setup({ measurements: 1 }, 'alternate');
    t.saveSession.mockResolvedValue(false);
    expect(await t.guard()).toBe(false);
    expect(t.close).not.toHaveBeenCalled();
    expect(t.onSaveFailed).toHaveBeenCalledTimes(1);
  });

  it('offers the save when class edits are the only work, and says the session stores them when they fit', async () => {
    const t = setup({ classEdits: true });
    await t.guard();
    const o = t.confirm.mock.calls[0]![0];
    expect(o.alternateLabel).toBe('Save session first');
    expect(o.message).toContain('Save session stores class changes when they fit in the file');
    expect(o.message).toContain('export the scan as LAS');
    expect(o.message).not.toContain('Save the session first');
  });

  it('says results can be recomputed and offers no save when results are the only work', async () => {
    const t = setup({ results: 2 });
    await t.guard();
    const o = t.confirm.mock.calls[0]![0];
    expect(o.alternateLabel).toBeUndefined();
    expect(o.message).toContain('recomputed');
    expect(o.message).not.toContain('measurements, annotations and views');
  });

  it('offers Cancel, the alternate and the confirm label, and states what is lost', async () => {
    const t = setup({ measurements: 2, annotations: 1, classEdits: true });
    await t.guard();
    const o = t.confirm.mock.calls[0]![0];
    expect(o.cancelLabel).toBe('Cancel');
    expect(o.alternateLabel).toBe('Save session first');
    expect(o.confirmLabel).toBe('Close without saving');
    expect(o.message).toContain('2 measurements, 1 annotation, class edits that differ from the file');
  });

  it('omits the save choice when there is no save action', async () => {
    const t = setup({ measurements: 1 }, 'cancel', false);
    await t.guard();
    expect(t.confirm.mock.calls[0]![0].alternateLabel).toBeUndefined();
  });

  it('joins a second request made while the dialog is open', async () => {
    const t = setup({ measurements: 1 }, 'confirm');
    const [a, b] = await Promise.all([t.guard(), t.guard()]);
    expect([a, b]).toEqual([true, true]);
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.close).toHaveBeenCalledTimes(1);
  });

  it('never names work held in the recovery journal, which closing keeps', () => {
    expect(describeDiscardableWork({ ...NONE, measurements: 1 })).toBe('1 measurement');
    expect(describeDiscardableWork(NONE)).toBe('');
  });
});
