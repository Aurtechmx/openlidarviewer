/**
 * tests/streamingPanelResetForScan.test.ts
 *
 * What these tests would catch:
 *
 *  - A stream that replaced another stream inheriting the old panel's pause
 *    state, so the button read "Resume" over a scan that was streaming.
 *  - The old scan's full-cloud grade, or its running Cancel control, standing
 *    on the panel of the new scan.
 *  - The old scan's file name, extent, title or data credit standing over a new
 *    scan that states none, such as a large local LAS after a public dataset.
 *  - The reset hiding the panel, or running after the new scan's credit and
 *    summary were set.
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeAll } from 'vitest';
import { CURATED_LOCATIONS } from '../src/io/catalog/curatedLocations';
import { FakeEl, installPanelDom } from './support/streamingPanelDom';

beforeAll(installPanelDom);

async function panelWithToggles() {
  const { StreamingPanel } = await import('../src/ui/StreamingPanel');
  const toggles: boolean[] = [];
  const panel = new StreamingPanel({
    onColorMode() {}, onQuality() {}, onPauseToggle(paused) { toggles.push(paused); }, onClearCache() {}, onRetryMissing() {},
    onGradeFullCloud() {}, onCancelGrade() {},
  });
  const root = panel.element as unknown as FakeEl;
  const credit = root.children.flatMap((c) => [c, ...c.children]).find((c) => c.className.includes('olv-streaming-credit'))!;
  return { panel, root, credit, toggles, pause: root.findByText('Pause')[0]!, grade: root.findByText('Check full cloud')[0]! };
}

describe('StreamingPanel.resetForScan', () => {
  it('returns the pause control and the grade to their starting state', async () => {
    const t = await panelWithToggles();
    t.panel.show();
    t.pause.click();
    expect(t.panel.paused).toBe(true);
    expect(t.pause.textContent).toBe('Resume');
    t.panel.setGradeBusy('Decoding 3 / 10 nodes…');
    expect(t.grade.textContent).toContain('Cancel');

    t.panel.resetForScan();

    expect(t.panel.paused).toBe(false);
    expect(t.pause.textContent).toBe('Pause');
    expect(t.grade.textContent).toBe('Check full cloud');
    expect(t.grade.disabled).toBe(false);
    expect(t.root.findContaining('Decoding 3 / 10 nodes…')).toBeUndefined();
    // The reset describes the panel, not the renderer: no toggle is reported.
    expect(t.toggles).toEqual([true]);
  });

  it('keeps the panel shown and drops the summary, title and credit of the scan that is gone', async () => {
    const t = await panelWithToggles();
    t.panel.show();
    t.panel.setSourceUrl(CURATED_LOCATIONS[0]!.streamUrl);
    t.panel.setSummary({ fileName: 'old.copc.laz', pointFormat: 6, sourcePoints: 10, width: 1, depth: 1, height: 1, spacing: 0.1, octreeDepth: 2, nodeCount: 3, format: 'copc', crs: null });
    t.panel.setGradeResult('all 10 points (exact)', ['Density: Dense'], '');
    expect(t.credit.children.length).toBeGreaterThan(0);
    expect(t.credit.classList.contains('olv-hidden')).toBe(false);
    expect(t.root.findContaining('Streaming COPC')).toBeDefined();

    t.panel.resetForScan();

    expect(t.root.classList.contains('olv-hidden')).toBe(false);
    expect(t.root.findContaining('old.copc.laz')).toBeUndefined();
    expect(t.root.findContaining('Streaming COPC')).toBeUndefined();
    expect(t.credit.children).toHaveLength(0);
    expect(t.credit.classList.contains('olv-hidden')).toBe(true);
    expect(t.root.findContaining('all 10 points (exact)')).toBeUndefined();
  });

  it('is followed by the credit and the summary in each open that states them', () => {
    // The reset runs inside activateCommittedStreamingCloud, so a credit or
    // summary set before that call would be lost.
    for (const file of ['openStreaming.ts', 'openTilesetLayer.ts']) {
      const src = readFileSync(new URL(`../src/app/${file}`, import.meta.url), 'utf8');
      const at = [...src.matchAll(/^ +(activateCommittedStreamingCloud\(|.*\.setSourceUrl\(|.*\.setSummary\()/gm)].map((m) => (m[1]!.startsWith('activate') ? 'reset' : m[1]!.includes('Url') ? 'credit' : 'summary'));
      expect(at.length % 3, file).toBe(0);
      for (let i = 0; i < at.length; i += 3) expect(at.slice(i, i + 3), file).toEqual(['reset', 'credit', 'summary']);
      expect(at.length, file).toBeGreaterThan(0);
    }
  });
});
