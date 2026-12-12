/**
 * tests/helpers/analysePanelDom.ts
 *
 * Recording node stub the AnalysePanel tests mount against. Covers only the
 * DOM surface `src/ui/AnalysePanel.ts` touches: a flat class string, string
 * `textContent`, children and a handful of finder helpers each suite reads
 * its assertions through.
 *
 * `installAnalysePanelDom()` puts the stub on `globalThis` and is safe to
 * call from several suites in one worker.
 */

export class FakeEl {
  className = '';
  title = '';
  type = '';
  disabled = false;
  width = 0;
  height = 0;
  href = '';
  download = '';
  private _text = '';
  readonly children: FakeEl[] = [];
  parent: FakeEl | null = null;
  readonly attrs: Record<string, string> = {};
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> & { setProperty(k: string, v: string): void } = Object.assign(
    {} as Record<string, string>,
    {
      setProperty(this: Record<string, string>, k: string, v: string): void {
        this[k] = v;
      },
    },
  );
  readonly classList = {
    add(): void {
      /* no-op */
    },
    remove(): void {
      /* no-op */
    },
    toggle(): void {
      /* no-op */
    },
  };
  readonly tagName: string;
  constructor(tagName: string) {
    this.tagName = tagName;
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = String(value);
    if (name === 'class') this.className = String(value);
  }
  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name] : null;
  }
  /** Detach from the parent, as `Element.remove()` does. */
  remove(): void {
    const p = this.parent;
    if (!p) return;
    const i = p.children.indexOf(this);
    if (i >= 0) p.children.splice(i, 1);
    this.parent = null;
  }
  /** Only the `.class` form, which is all the panels use. */
  querySelectorAll(sel: string): FakeEl[] {
    return sel.startsWith('.') ? this.findByClass(sel.slice(1)).filter((n) => n !== this) : [];
  }
  removeAttribute(): void {
    /* no-op */
  }
  /** Canvas 2D context is unavailable in the stub — the tile path is null-safe. */
  getContext(): null {
    return null;
  }
  getBoundingClientRect(): { width: number; height: number; left: number; top: number } {
    return { width: 0, height: 0, left: 0, top: 0 };
  }
  set textContent(v: string) {
    this._text = v;
    // Setting textContent drops every child, as in the DOM.
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
  }
  get textContent(): string {
    return [this._text, ...this.children.map((c) => c.textContent)].filter(Boolean).join(' ');
  }
  /** This node's OWN text, ignoring descendants. */
  get ownText(): string {
    return this._text;
  }
  append(...kids: (FakeEl | string)[]): void {
    for (const k of kids) {
      if (!k) continue;
      const node = typeof k === 'string' ? FakeEl.text(k) : k;
      node.parent = this;
      this.children.push(node);
    }
  }
  replaceChildren(...kids: (FakeEl | string)[]): void {
    this._text = '';
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    this.append(...kids);
  }
  /** A text node: a childless '#text' carrying only its own text. */
  static text(v: string): FakeEl {
    const t = new FakeEl('#text');
    t._text = v;
    return t;
  }
  private readonly _listeners: Record<string, Array<(event?: unknown) => void>> = {};
  addEventListener(type?: string, fn?: (event?: unknown) => void): void {
    if (type && fn) (this._listeners[type] ??= []).push(fn);
  }
  /** Run the listeners added for `type`, as a user event would. */
  fire(type: string, event?: unknown): void {
    for (const fn of this._listeners[type] ?? []) fn(event);
  }
  blur(): void {
    /* no-op */
  }
  click(): void {
    /* no-op */
  }
  /** Recursively collect every descendant whose own text equals `label`. */
  findByText(label: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (this._text === label) out.push(this);
    for (const c of this.children) out.push(...c.findByText(label));
    return out;
  }
  /** Recursively collect every descendant whose own text CONTAINS `sub`. */
  findContaining(sub: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (this._text.includes(sub)) out.push(this);
    for (const c of this.children) out.push(...c.findContaining(sub));
    return out;
  }
  /** Every `title` attribute in the tree — the panel's hover hints. */
  hints(): string[] {
    const out: string[] = this.title === '' ? [] : [this.title];
    for (const c of this.children) out.push(...c.hints());
    return out;
  }
  /** Every descendant (incl. self) carrying `cls` as a WHOLE class token. */
  findByClass(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (this.className.split(/\s+/).includes(cls)) out.push(this);
    for (const c of this.children) out.push(...c.findByClass(cls));
    return out;
  }
  /** Every descendant (incl. self) whose className CONTAINS `cls` as a substring. */
  findByClassSubstring(cls: string): FakeEl[] {
    const out: FakeEl[] = [];
    if (this.className.includes(cls)) out.push(this);
    for (const c of this.children) out.push(...c.findByClassSubstring(cls));
    return out;
  }
}

export interface AnalysePanelDomOptions {
  /** `document.createElementNS`, for suites that mount SVG. */
  ns?: boolean;
  /** Force `globalThis.requestAnimationFrame` to `undefined` — some panels
   * branch on it being unavailable. */
  noRaf?: boolean;
}

/** Install the stub `document` (and optional `requestAnimationFrame`) the
 * AnalysePanel suites read at construction time. */
export function installAnalysePanelDom(options: AnalysePanelDomOptions = {}): void {
  const doc: Record<string, unknown> = { createElement: (tag: string) => new FakeEl(tag) };
  if (options.ns) doc.createElementNS = (_ns: string, tag: string) => new FakeEl(tag);
  (globalThis as unknown as { document: unknown }).document = doc;
  if (options.noRaf) {
    (globalThis as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame = undefined;
  }
}
