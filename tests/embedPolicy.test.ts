/**
 * Who may frame the viewer and drive its embed bridge. The viewer's own URL is
 * chosen by whoever frames it, so it can request an embedding origin but never
 * authorise one.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decideFramePolicy,
  deployerEmbedOrigins,
  parseOriginList,
  readFrameFacts,
  type FrameFacts,
} from '../src/ui/embedPolicy';
import { enforceFramePolicy, renderFramedNotice } from '../src/ui/frameGuard';
import { FakeEl } from './support/measurePanelDom';

const OWN = 'https://viewer.example';
const facts = (over: Partial<FrameFacts> = {}): FrameFacts => ({
  framed: true,
  ownOrigin: OWN,
  ancestorOrigins: undefined,
  parentSameOrigin: false,
  outerAncestorsSameOrigin: false,
  ...over,
});

describe('decideFramePolicy', () => {
  it('does nothing about an unframed page', () => {
    expect(decideFramePolicy(facts({ framed: false }), { deployerOrigins: [] })).toEqual({ kind: 'top', origins: [OWN] });
  });

  it('refuses a cross-origin framer that requests itself when the deployer lists nothing', () => {
    for (const ancestorOrigins of [undefined, ['https://attacker.example']]) {
      const d = decideFramePolicy(facts({ ancestorOrigins }), {
        deployerOrigins: [],
        requestedOrigins: ['https://attacker.example'],
      });
      expect(d.kind).toBe('safe');
    }
  });

  it('refuses a framer the deployer did not list even when the URL asks for it', () => {
    const d = decideFramePolicy(facts({ ancestorOrigins: ['https://attacker.example'] }), {
      deployerOrigins: ['https://portal.example'],
      requestedOrigins: ['https://attacker.example'],
    });
    expect(d.kind).toBe('safe');
  });

  it('accepts a same-origin parent with no list, read from ancestorOrigins or from its location', () => {
    expect(decideFramePolicy(facts({ ancestorOrigins: [OWN] }), { deployerOrigins: [] })).toEqual({
      kind: 'bridge', origins: [OWN], parentVerified: true,
    });
    expect(decideFramePolicy(facts({ parentSameOrigin: true, outerAncestorsSameOrigin: true }), { deployerOrigins: [] })).toEqual({
      kind: 'bridge', origins: [OWN], parentVerified: true,
    });
  });

  it('accepts a listed framer verified by ancestorOrigins, and talks to it alone', () => {
    const d = decideFramePolicy(facts({ ancestorOrigins: ['https://portal.example'] }), {
      deployerOrigins: ['https://portal.example', 'https://other.example'],
    });
    expect(d).toEqual({ kind: 'bridge', origins: ['https://portal.example'], parentVerified: true });
  });

  it('uses the immediate parent when the page is nested', () => {
    const d = decideFramePolicy(facts({ ancestorOrigins: ['https://attacker.example', 'https://portal.example'] }), {
      deployerOrigins: ['https://portal.example'],
    });
    expect(d.kind).toBe('safe');
  });

  it('a request narrows the deployer list and cannot extend it', () => {
    const rules = { deployerOrigins: ['https://a.example', 'https://b.example'] };
    const narrowed = decideFramePolicy(facts(), { ...rules, requestedOrigins: ['https://b.example', 'https://evil.example'] });
    expect(narrowed).toEqual({ kind: 'bridge', origins: [OWN, 'https://b.example'], parentVerified: false });
    const none = decideFramePolicy(facts(), { ...rules, requestedOrigins: ['https://evil.example'] });
    expect(none.kind).toBe('safe');
  });

  it('without ancestorOrigins, serves a listed cross-origin parent through the origin check on each message', () => {
    const d = decideFramePolicy(facts(), { deployerOrigins: ['https://portal.example'] });
    expect(d).toEqual({ kind: 'bridge', origins: [OWN, 'https://portal.example'], parentVerified: false });
  });
});

describe('parseOriginList and the build-time list', () => {
  it('keeps http(s) origins only, deduplicated', () => {
    expect(parseOriginList('https://a.example/x, *, null, javascript:alert(1), https://a.example, http://b.example:8080')).toEqual([
      'https://a.example',
      'http://b.example:8080',
    ]);
    expect(parseOriginList('')).toEqual([]);
  });

  it('is empty when the build did not define OLV_EMBED_ORIGINS', () => {
    expect(deployerEmbedOrigins()).toEqual([]);
  });

  it('reads the build-time constant when it is defined', () => {
    vi.stubGlobal('__OLV_EMBED_ORIGINS__', 'https://portal.example,*');
    try {
      expect(deployerEmbedOrigins()).toEqual(['https://portal.example']);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('decideFramePolicy with more than one ancestor', () => {
  const rules = { deployerOrigins: ['https://portal.example'] };

  it('refuses a same-origin parent that a page on another origin frames', () => {
    const d = decideFramePolicy(facts({ ancestorOrigins: [OWN, 'https://attacker.example'], parentSameOrigin: true }), rules);
    expect(d.kind).toBe('safe');
    expect((d as { reason: string }).reason).toContain('https://attacker.example');
  });

  it('refuses an allow-listed parent that a page on another origin frames', () => {
    const d = decideFramePolicy(facts({ ancestorOrigins: ['https://portal.example', 'https://attacker.example'] }), rules);
    expect(d.kind).toBe('safe');
  });

  it('allows a chain in which every ancestor is this origin or on the list', () => {
    expect(decideFramePolicy(facts({ ancestorOrigins: [OWN, 'https://portal.example'], parentSameOrigin: true }), rules)).toEqual({
      kind: 'bridge', origins: [OWN], parentVerified: true,
    });
    expect(decideFramePolicy(facts({ ancestorOrigins: ['https://portal.example', OWN, 'https://portal.example'] }), rules)).toEqual({
      kind: 'bridge', origins: ['https://portal.example'], parentVerified: true,
    });
  });

  it('holds every ancestor to the list as the URL narrowed it', () => {
    const two = { deployerOrigins: ['https://a.example', 'https://b.example'], requestedOrigins: ['https://a.example'] };
    expect(decideFramePolicy(facts({ ancestorOrigins: ['https://a.example', 'https://b.example'] }), two).kind).toBe('safe');
  });

  it('without ancestorOrigins, allows a same-origin parent only when every page above it is this origin too', () => {
    expect(decideFramePolicy(facts({ parentSameOrigin: true, outerAncestorsSameOrigin: true }), rules)).toEqual({
      kind: 'bridge', origins: [OWN, 'https://portal.example'], parentVerified: true,
    });
    const d = decideFramePolicy(facts({ parentSameOrigin: true, outerAncestorsSameOrigin: false }), rules);
    expect(d.kind).toBe('safe');
    expect(decideFramePolicy(facts({ parentSameOrigin: true, outerAncestorsSameOrigin: false }), { deployerOrigins: [] }).kind).toBe('safe');
  });
});

describe('readFrameFacts', () => {
  const fake = (over: Record<string, unknown>): Window => over as unknown as Window;

  it('reports an unframed window', () => {
    const win: Record<string, unknown> = { location: { origin: OWN } };
    win.top = win;
    expect(readFrameFacts(fake(win)).framed).toBe(false);
  });

  it('reads ancestorOrigins and a same-origin parent', () => {
    const win = fake({
      top: {},
      location: { origin: OWN, ancestorOrigins: [OWN] },
      parent: { location: { origin: OWN } },
    });
    expect(readFrameFacts(win)).toMatchObject({ framed: true, ownOrigin: OWN, ancestorOrigins: [OWN], parentSameOrigin: true });
  });

  /** A window `depth` same-origin frames below `top`; `top` is its own parent. */
  const under = (top: Record<string, unknown>, depth: number): Window => {
    top.parent = top;
    let w = top;
    for (let i = 0; i < depth; i++) w = { location: { origin: OWN }, parent: w };
    return fake({ top, location: { origin: OWN }, parent: w });
  };

  it('finds every page above a same-origin parent readable and on this origin', () => {
    expect(readFrameFacts(under({ location: { origin: OWN } }, 0))).toMatchObject({ parentSameOrigin: true, outerAncestorsSameOrigin: true });
    expect(readFrameFacts(under({ location: { origin: OWN } }, 2))).toMatchObject({ parentSameOrigin: true, outerAncestorsSameOrigin: true });
  });

  it('reports a grandparent whose location cannot be read', () => {
    const top = {};
    Object.defineProperty(top, 'location', { get: () => { throw new Error('SecurityError'); } });
    const facts1 = readFrameFacts(under(top, 1));
    expect(facts1).toMatchObject({ parentSameOrigin: true, outerAncestorsSameOrigin: false });
    expect(decideFramePolicy(facts1, { deployerOrigins: ['https://portal.example'] }).kind).toBe('safe');
  });

  it('reports a readable grandparent on another origin', () => {
    expect(readFrameFacts(under({ location: { origin: 'https://other.example' } }, 1))).toMatchObject({
      parentSameOrigin: true, outerAncestorsSameOrigin: false,
    });
  });

  it('gives up on a chain of frames with no top', () => {
    const loopA: Record<string, unknown> = { location: { origin: OWN } };
    const loopB: Record<string, unknown> = { location: { origin: OWN }, parent: loopA };
    loopA.parent = loopB;
    const win = fake({ top: {}, location: { origin: OWN }, parent: loopA });
    expect(readFrameFacts(win).outerAncestorsSameOrigin).toBe(false);
  });

  it('treats a parent whose location throws as cross-origin', () => {
    const parent = {};
    Object.defineProperty(parent, 'location', { get: () => { throw new Error('SecurityError'); } });
    const win = fake({ top: {}, location: { origin: OWN }, parent });
    expect(readFrameFacts(win)).toMatchObject({ framed: true, ancestorOrigins: undefined, parentSameOrigin: false });
  });

  it('treats a throwing window.top as framed', () => {
    const win = {};
    Object.defineProperty(win, 'top', { get: () => { throw new Error('SecurityError'); } });
    Object.assign(win, { location: { origin: OWN }, parent: {} });
    expect(readFrameFacts(win as Window).framed).toBe(true);
  });
});

describe('frame guard', () => {
  afterEach(() => vi.unstubAllGlobals());

  function fakeWindow(opts: { framed: boolean; ancestor?: string }) {
    const body = new FakeEl('body');
    const doc = { createElement: (t: string) => new FakeEl(t), body } as unknown as Document;
    const win: Record<string, unknown> = {
      document: doc,
      location: { origin: OWN, pathname: '/viewer/', ancestorOrigins: opts.ancestor ? [opts.ancestor] : undefined },
    };
    const parent = {};
    Object.defineProperty(parent, 'location', { get: () => { throw new Error('SecurityError'); } });
    win.parent = opts.framed ? parent : win;
    win.top = opts.framed ? parent : win;
    return { win: win as unknown as Window, body };
  }

  it('leaves an unframed page alone', () => {
    const { win, body } = fakeWindow({ framed: false });
    expect(enforceFramePolicy(win)).toBe(true);
    expect(body.children).toHaveLength(0);
  });

  it('replaces a page framed by an unlisted origin with a notice and a link to its own tab', () => {
    const { win, body } = fakeWindow({ framed: true, ancestor: 'https://attacker.example' });
    expect(enforceFramePolicy(win)).toBe(false);
    expect(body.children).toHaveLength(1);
    const link = body.querySelector('a') as unknown as { href: string; target: string; rel: string };
    expect(link.href).toBe(`${OWN}/viewer/`);
    expect(link.target).toBe('_blank');
    expect(link.rel).toContain('noopener');
    expect(body.textContent).toContain('not shown inside this page');
  });

  it('lets a page framed by a listed origin start', () => {
    vi.stubGlobal('__OLV_EMBED_ORIGINS__', 'https://portal.example');
    const { win, body } = fakeWindow({ framed: true, ancestor: 'https://portal.example' });
    expect(enforceFramePolicy(win)).toBe(true);
    expect(body.children).toHaveLength(0);
  });

  it('renders the notice without markup from the page', () => {
    const body = new FakeEl('body');
    const doc = { createElement: (t: string) => new FakeEl(t), body } as unknown as Document;
    renderFramedNotice(doc, 'https://viewer.example/');
    expect(body.innerHTML).toBe('');
  });
});
