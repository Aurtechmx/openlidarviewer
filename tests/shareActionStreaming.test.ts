import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/lazyChunks', () => ({ loadReportVerifier: vi.fn() }));

import { contributeExportActions } from '../src/app/actions/exportActions';

function shareAction(shareBlocked?: () => boolean) {
  const actions = contributeExportActions({
    saveSnapshot: vi.fn(),
    copyShareLink: vi.fn(),
    ...(shareBlocked ? { shareBlocked } : {}),
    exportSession: vi.fn(), handleFile: vi.fn(), openScan: vi.fn(), openStartControl: vi.fn(), exportReport: vi.fn(),
    buildCurrentStoryInputs: () => ({}) as never,
    showLassoToast: () => {},
  });
  return actions.find((a) => a.id === 'tool.share')!;
}

describe('Copy view link in the palette', () => {
  it('is unavailable with the dock tooltip while the dock has it off', () => {
    let blocked = true;
    const action = shareAction(() => blocked);
    expect(action.unavailable).toBe('View links work for a scan loaded whole, not for a streamed one.');
    blocked = false;
    expect(action.unavailable).toBeUndefined();
  });

  it('is available when no block is wired', () => {
    expect(shareAction().unavailable).toBeUndefined();
  });
});

describe('running Copy view link while the dock has it off', () => {
  it('says why and copies nothing', () => {
    const copyShareLink = vi.fn();
    const toasts: string[] = [];
    const action = contributeExportActions({
      saveSnapshot: vi.fn(), copyShareLink, shareBlocked: () => true,
      exportSession: vi.fn(), handleFile: vi.fn(), openScan: vi.fn(), openStartControl: vi.fn(), exportReport: vi.fn(),
      buildCurrentStoryInputs: () => ({}) as never,
      showLassoToast: (m) => { toasts.push(m); },
    }).find((a) => a.id === 'tool.share')!;
    action.run();
    expect(copyShareLink).not.toHaveBeenCalled();
    expect(toasts).toEqual(['View links work for a scan loaded whole, not for a streamed one.']);
  });
});
