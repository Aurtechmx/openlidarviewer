/**
 * annotationMarkerExport.test.ts: the markers a picture draws. Given a list of
 * annotations it draws those alone, numbered in the order of the list, and the
 * markers on screen keep their own numbers.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { FakeEl } from './support/measurePanelDom';
import { AnnotationOverlay } from '../src/render/annotate/AnnotationOverlay';

const g = globalThis as unknown as Record<string, unknown>;
const before = { document: g.document, XMLSerializer: g.XMLSerializer };
const drawn = (el: FakeEl): string => `[${(el as unknown as { dataset: { aid: string } }).dataset.aid}=${el.children.at(-1)!.textContent}]`;
beforeAll(() => {
  g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag) };
  g.XMLSerializer = class { serializeToString(el: FakeEl): string { return drawn(el); } };
});
afterAll(() => { Object.assign(g, before); });

function overlay() {
  const o = new AnnotationOverlay();
  o.sync(['a1', 'a2', 'a3'].map((id) => ({ id, title: id, type: 'note', localPosition: { x: 0, y: 0, z: 0 }, createdAt: 0, updatedAt: 0 })) as never, null);
  const markers = (o.element as unknown as FakeEl).children;
  // As once a frame has placed them.
  for (const m of markers) m.style.display = '';
  return { o, markers, picture: (ids?: readonly string[]) => o.toSVGString(ids).match(/\[[^\]]+\]/g) };
}

describe('the annotation markers of a picture', () => {
  it('are all of them, with their own numbers, when no list is given', () => {
    expect(overlay().picture()).toEqual(['[a1=1]', '[a2=2]', '[a3=3]']);
  });

  it('are those of the list, numbered in its order, and the screen keeps its numbers', () => {
    const { markers, picture } = overlay();
    expect(picture(['a3'])).toEqual(['[a3=1]']);
    expect(picture(['a1', 'a3'])).toEqual(['[a1=1]', '[a3=2]']);
    expect(markers.map(drawn)).toEqual(['[a1=1]', '[a2=2]', '[a3=3]']);
  });

  it('keep the number of the list when an earlier one is out of view', () => {
    const { markers, picture } = overlay();
    markers[1]!.style.display = 'none';
    expect(picture(['a2', 'a3'])).toEqual(['[a3=2]']);
  });
});
