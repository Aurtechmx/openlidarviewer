/**
 * projectCardInert.test.ts
 *
 * The "Project ready" card fades to opacity 0 rather than leaving the layout,
 * so its Dismiss button stayed focusable by Tab after the card had gone. The
 * card is inert whenever it is not showing and takes focus again on each show.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { installManualTimerDom } from './helpers/manualTimerDom';

let runTimers: () => void;

beforeAll(() => {
  ({ runTimers } = installManualTimerDom());
});

const INFO = {
  name: 'scan.laz',
  format: 'laz',
  shownCount: 10,
  totalCount: 10,
  width: 1, depth: 1, height: 1,
  sizeUnit: 'm' as const,
  maxPhysicalDimM: 1,
  hasRgb: false,
  hasIntensity: false,
  hasClassification: false,
};

async function makeCard() {
  const { ProjectCard } = await import('../src/ui/ProjectCard');
  return new ProjectCard();
}

describe('the project card is inert while hidden', () => {
  it('starts inert before it is first shown', async () => {
    const card = await makeCard();
    expect(card.element.inert).toBe(true);
  });

  it('is focusable while shown and inert again after hide()', async () => {
    const card = await makeCard();
    card.show(INFO);
    expect(card.element.inert).toBe(false);
    card.hide();
    expect(card.element.inert).toBe(true);
  });

  it('is inert after its own timer fades it out, and clears on the next show', async () => {
    const card = await makeCard();
    card.show(INFO);
    runTimers();
    expect(card.element.classList.contains('olv-visible')).toBe(false);
    expect(card.element.inert).toBe(true);
    card.show(INFO);
    expect(card.element.inert).toBe(false);
  });
});
