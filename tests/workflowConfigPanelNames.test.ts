/**
 * workflowConfigPanelNames.test.ts: every control in the recorder settings has
 * a name, and a chosen option keeps the focus.
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { installLiveFakeDom, type FakeEl } from './helpers/liveFakeDom';

beforeAll(() => { installLiveFakeDom(); vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() }); });

interface Internals { element: FakeEl; _beginShortcutCapture(): void; _endShortcutCapture(): void; _shortcutBtn: FakeEl }

async function panel(): Promise<Internals> {
  const { WorkflowConfigPanel } = await import('../src/ui/WorkflowConfigPanel');
  return new WorkflowConfigPanel({}) as unknown as Internals;
}

describe('workflow recorder settings', () => {
  it('names the Loop replay checkbox with a label around it', async () => {
    const p = await panel();
    const labels = p.element.findAll((e) => e.tagName === 'label' && e.textContent.includes('Loop replay'));
    expect(labels).toHaveLength(1);
    const box = labels[0]!.find((e) => e.tagName === 'input' && e.type === 'checkbox');
    expect(box).toBeDefined();
  });

  it('names the shortcut button with the key it holds, and keeps the instructions as its description', async () => {
    const p = await panel();
    const btn = p._shortcutBtn;
    expect(btn.getAttribute('aria-label')).toBe(`Workflow shortcut: ${btn.textContent}`);
    p._beginShortcutCapture();
    expect(btn.getAttribute('aria-label')).toBe('Workflow shortcut: Press a combo…');
    p._endShortcutCapture();
    expect(btn.getAttribute('aria-label')).toBe(`Workflow shortcut: ${btn.textContent}`);
    expect(btn.getAttribute('aria-label')).not.toContain('Click, then press');
  });

  it('leaves focus on a segment option and on Off after a click', async () => {
    const p = await panel();
    const seg = p.element.find((e) => e.hasClass('olv-wfc-seg-btn') && e.attrs['aria-pressed'] === 'false')!;
    seg.focus();
    seg.fire('click');
    expect(seg.focused).toBe(true);
    expect(seg.attrs['aria-pressed']).toBe('true');
    const off = p.element.find((e) => e.hasClass('olv-wfc-shortcut-off'))!;
    off.focus();
    off.fire('click');
    expect(off.focused).toBe(true);
  });
});
