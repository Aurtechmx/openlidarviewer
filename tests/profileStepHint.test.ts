/**
 * profileStepHint.test.ts
 *
 * The Profile step hint names the section line, says how to cancel, and after
 * a profile is drawn says where to open it.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { installFakeDom } from './support/measurePanelDom';

describe('profile step hint', () => {
  beforeAll(() => {
    installFakeDom({ ns: true });
    (globalThis as { window?: unknown }).window ??= { addEventListener: () => {}, removeEventListener: () => {} };
  });

  async function make() {
    const { MeasureController } = await import('../src/render/measure/MeasureController');
    const m = new MeasureController({ onExit: () => {} } as unknown as ConstructorParameters<typeof MeasureController>[0]);
    const inner = m as unknown as {
      _kind: string; _draft: unknown; _measurements: unknown[]; _composeHint(): string;
    };
    inner._kind = 'profile';
    return inner;
  }

  it('names the start and the end of the section line', async () => {
    const inner = await make();
    expect(inner._composeHint()).toBe('Click the start of the section line');
    inner._draft = { kind: 'profile', points: [[0, 0, 0]] };
    expect(inner._composeHint()).toBe('Click the end of the section line. Esc cancels');
  });

  it('says where to open the profile once one is drawn', async () => {
    const inner = await make();
    inner._measurements = [{ kind: 'profile', points: [[0, 0, 0], [1, 0, 0]] }];
    expect(inner._composeHint()).toBe('Profile drawn. Open it from Measurements, or click two more points for another');
  });

  it('keeps the old wording for height and slope', async () => {
    const inner = await make();
    inner._kind = 'height';
    expect(inner._composeHint()).toBe('Click the first point');
  });

  it('the tooltip mentions endpoint dragging and the corridor', () => {
    const src = readFileSync('src/render/measure/MeasureController.ts', 'utf8');
    expect(src).toContain('• Drag an endpoint to move the line.');
    expect(src).toContain('• The chart samples points within a corridor either side of the line; set its width in Measurements.');
  });
});
