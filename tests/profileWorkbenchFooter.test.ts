/**
 * The action bar and status line stay at the foot of the window while the
 * Profile Workbench is docked: the stage gives up the footer's height as well
 * as the dock's, and the footer is told both so the stylesheet can place it
 * under the dock. Closing hands everything back.
 */
import { describe, expect, it } from 'vitest';
import { createProfileWorkbenchStage, type WorkbenchFooter } from '../src/app/profileWorkbenchStage';
import { defaultDockHeight, maxDockHeight } from '../src/ui/profileWorkbenchDock';

function setup(footerPx: number) {
  const stage = { style: { height: '' } };
  const calls: string[] = [];
  let docked = false;
  const footer: WorkbenchFooter = {
    setDocked: (d) => { docked = d; calls.push(`docked:${d}`); },
    height: () => footerPx,
    place: (dock, foot) => { calls.push(`place:${dock}:${foot}`); },
  };
  const adapter = createProfileWorkbenchStage({
    container: () => ({ clientHeight: 900 }) as unknown as HTMLElement,
    stage: () => stage,
    onContainerResize: () => () => {},
    viewport: () => ({ width: 1440, height: 900, coarsePointer: false }),
    footer,
  });
  return { adapter, stage, calls, isDocked: () => docked };
}

describe('the workbench footer', () => {
  it('takes the footer height off the stage and places the footer under the dock', () => {
    const { adapter, stage, calls, isDocked } = setup(62);
    const host = adapter.host()!;
    expect(host.stageHeight()).toBe(838);
    host.notifyDockHeight(334);
    expect(stage.style.height).toBe('calc(100% - 396px)');
    expect(isDocked()).toBe(true);
    expect(calls).toContain('place:334:62');
  });

  it('hands the stage and the footer back when the dock closes', () => {
    const { adapter, stage, calls, isDocked } = setup(62);
    adapter.host()!.notifyDockHeight(334);
    adapter.release();
    expect(stage.style.height).toBe('');
    expect(isDocked()).toBe(false);
    expect(calls.at(-2)).toBe('place:0:0');
  });

  it('a zero dock height leaves the footer on the stage', () => {
    const { adapter, stage, calls } = setup(62);
    adapter.host()!.notifyDockHeight(0);
    expect(stage.style.height).toBe('');
    expect(calls).toEqual(['docked:false', 'place:0:0']);
  });

  it('a footer that reads no height costs the stage nothing', () => {
    const { adapter, stage } = setup(Number.NaN);
    adapter.host()!.notifyDockHeight(300);
    expect(stage.style.height).toBe('calc(100% - 300px)');
  });

  it('opens over the place the footer had, so its top edge does not drop', () => {
    const { adapter } = setup(62);
    const host = adapter.host()!;
    const limits = { stageHeight: host.stageHeight(), footerPx: host.footerHeight!() };
    // 40% of the whole 900 px, as it opened with the footer on the stage.
    expect(defaultDockHeight(limits)).toBe(360);
    expect(defaultDockHeight({ stageHeight: 838 })).toBe(335);
    // The scene keeps its minimum: the footer is not part of the allowance.
    expect(maxDockHeight(limits)).toBe(838 - 120);
  });
});
