/**
 * tests/annotationEditorClamp.test.ts
 *
 * Where the annotation editor card is placed on one axis. The card's far edge
 * stays inside the window, and its near edge never leaves it, including when
 * the card is as long as the window or longer.
 */
import { describe, it, expect } from 'vitest';
import { clampCardEdge } from '../src/ui/AnnotationEditor';

describe('clampCardEdge', () => {
  it('keeps the wanted position when the card fits there', () => {
    expect(clampCardEdge(100, 300, 720)).toBe(100);
  });

  it('pulls the card back so its far edge keeps the margin', () => {
    expect(clampCardEdge(500, 300, 720)).toBe(412);
  });

  it('never starts before the margin', () => {
    expect(clampCardEdge(-40, 300, 720)).toBe(8);
  });

  it('keeps the near edge on screen when the card is as long as the window allows', () => {
    // A 390px window caps the card at 374px: it must sit at 8, ending at 382.
    expect(clampCardEdge(200, 374, 390)).toBe(8);
  });

  it('keeps the near edge on screen when the card is longer than the window', () => {
    expect(clampCardEdge(200, 420, 390)).toBe(8);
  });
});
