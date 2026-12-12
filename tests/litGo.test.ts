/**
 * litGo.test.ts
 *
 * The round mark at the left of a go pill (src/ui/litGo.ts), the one helper
 * every panel uses for it: decoration only, one glyph per meaning, drawn node
 * by node, and helpers that turn a text button into a go pill without changing
 * its name.
 */

import { afterEach, describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';

/** An SVG node of the stub document: its tag, attributes and children. */
class N {
  readonly attrs: Record<string, string> = {};
  readonly children: N[] = [];
  readonly tagName: string;
  constructor(tagName: string) { this.tagName = tagName; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  append(...kids: N[]): void { this.children.push(...kids); }
  /** The live fake asks a node to leave its old parent before it takes it. */
  _detach(): void {}
  parent: unknown = null;
}

const g = globalThis as unknown as { document: Record<string, unknown> };
/** The live fake document, which can also make SVG nodes. */
function withSvg(): void {
  installLiveFakeDom();
  g.document.createElementNS = (_ns: string, tag: string) => new N(tag);
}
afterEach(() => { delete g.document.createElementNS; });

const load = () => import('../src/ui/litGo');
const svgOf = (mark: unknown): N => (mark as FakeEl).children[0] as unknown as N;
const shape = (n: N): string => `${n.tagName} ${JSON.stringify(n.attrs)}`;

describe('goMark', () => {
  it('is hidden from assistive tech and holds one icon built from nodes', async () => {
    withSvg();
    const { goMark } = await load();
    const mark = goMark('open') as unknown as FakeEl;
    expect(mark.className).toBe('olv-lt-go-mark');
    expect(mark.attrs['aria-hidden']).toBe('true');
    expect(mark.children).toHaveLength(1);
    const svg = svgOf(mark);
    expect(svg.tagName).toBe('svg');
    expect(svg.attrs.viewBox).toBe('0 0 24 24');
    expect(svg.attrs['aria-hidden']).toBe('true');
    expect(svg.children.map((p) => p.attrs.d)).toEqual(['M12 19V6', 'm7 11 5-5 5 5']);
  });

  it('draws a different glyph for each meaning, and play when none is named', async () => {
    withSvg();
    const { goMark } = await load();
    const drawn = (['play', 'tick', 'arrow', 'down', 'look', 'open'] as const).map((glyph) => svgOf(goMark(glyph)).children.map(shape).join());
    expect(new Set(drawn).size).toBe(6);
    expect(svgOf(goMark()).children.map(shape).join()).toBe(drawn[0]);
    // The play triangle is filled; the circle of "look" is a circle, not a path.
    expect(svgOf(goMark('play')).children[0].attrs.fill).toBe('currentColor');
    expect(svgOf(goMark('look')).children[0].tagName).toBe('circle');
  });

  it('is an empty mark where the document cannot make SVG', async () => {
    installLiveFakeDom();
    const { goMark } = await load();
    const mark = goMark('play') as unknown as FakeEl;
    expect(mark.className).toBe('olv-lt-go-mark');
    expect(mark.children).toHaveLength(0);
  });
});

describe('goLabel', () => {
  it('fills a button with the mark and a label span, and the label keeps the text', async () => {
    installLiveFakeDom();
    const { goLabel } = await load();
    const button = new FakeEl('button');
    const label = goLabel(button as unknown as HTMLElement, 'Save', 'tick') as unknown as FakeEl;
    expect(button.children).toHaveLength(2);
    expect(button.children[0].hasClass('olv-lt-go-mark')).toBe(true);
    expect(button.children[1]).toBe(label);
    expect(label.ownText).toBe('Save');
    expect(button.textContent).toBe('Save');
  });
});

describe('asGoPill', () => {
  it('adds the class and leads the button with the mark, and leaves the text as the name', async () => {
    installLiveFakeDom();
    const { asGoPill } = await load();
    const button = new FakeEl('button');
    button.className = 'x-run';
    button.textContent = 'Find route';
    button.append(new FakeEl('kbd'));
    asGoPill(button as unknown as HTMLElement, 'play');
    expect(button.hasClass('x-run')).toBe(true);
    expect(button.hasClass('olv-lt-go')).toBe(true);
    expect(button.children).toHaveLength(2);
    expect(button.children[0].hasClass('olv-lt-go-mark')).toBe(true);
    expect(button.children[0].attrs['aria-hidden']).toBe('true');
    expect(button.textContent).toBe('Find route');
  });
});

describe('the go mark has one maker', () => {
  const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : path.endsWith('.ts') ? [path] : [];
  });
  it('no other module writes the mark class or exports a goMark', () => {
    const src = join(__dirname, '..', 'src');
    const others = files(src).filter((f) => !f.endsWith(join('ui', 'litGo.ts')));
    const offenders = others.filter((f) => {
      const text = readFileSync(f, 'utf8');
      return text.includes('olv-lt-go-mark') || /export (function|const) goMark\b/.test(text);
    });
    expect(offenders.map((f) => f.slice(src.length + 1))).toEqual([]);
  });
});
