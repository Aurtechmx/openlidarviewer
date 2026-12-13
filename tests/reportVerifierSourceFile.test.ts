/**
 * reportVerifierSourceFile.test.ts: the verifier dialog's source-file check.
 *
 * Runs in the node environment through a small recording DOM stub (jsdom is
 * not installed here), the same style as reportVerifierFocusTrap.test.ts.
 * Hashes are released by hand, so the test picks the order they finish in.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import type { RecordedSource, VerifyReportResult } from '../src/export/verifyReport';

type Handler = (e: unknown) => void;

class FakeEl {
  id = '';
  type = '';
  accept = '';
  hidden = false;
  title = '';
  htmlFor = '';
  value = '';
  className = '';
  textContent = '';
  tabIndex = 0;
  disabled = false;
  files: unknown[] | null = null;
  clicks = 0;
  offsetParent: FakeEl | null = null;
  readonly children: FakeEl[] = [];
  readonly attrs: Record<string, string> = {};
  readonly style = { cssText: '' };
  readonly listeners = new Map<string, Handler[]>();
  readonly tagName: string;
  parent: FakeEl | null = null;
  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.offsetParent = this;
  }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  append(...kids: FakeEl[]): void {
    for (const k of kids) k.parent = this;
    this.children.push(...kids);
  }
  replaceChildren(...kids: FakeEl[]): void {
    this.children.length = 0;
    this.append(...kids);
  }
  remove(): void {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  get isConnected(): boolean { return doc.body.contains(this); }
  focus(): void { doc.activeElement = this; }
  click(): void { this.clicks += 1; this.fire('click'); }
  addEventListener(type: string, fn: Handler): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(): void { /* no-op */ }
  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn({ type, target: this });
  }
  querySelectorAll(_sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (n: FakeEl): void => {
      for (const c of n.children) {
        if (c.tagName === 'BUTTON' && !c.disabled) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  contains(n: unknown): boolean {
    if (n === this) return true;
    return this.children.some((c) => c.contains(n));
  }
  /** All text below this node, in order. */
  text(): string {
    return [this.textContent, ...this.children.map((c) => c.text())].filter(Boolean).join(' ');
  }
  byTestId(id: string): FakeEl | null {
    if (this.attrs['data-testid'] === id) return this;
    for (const c of this.children) {
      const hit = c.byTestId(id);
      if (hit) return hit;
    }
    return null;
  }
}

const doc = {
  activeElement: null as FakeEl | null,
  body: new FakeEl('body'),
  createElement: (tag: string): FakeEl => new FakeEl(tag),
  contains: (n: FakeEl | null): boolean => doc.body.contains(n),
};

const win = {
  listeners: new Map<string, Handler[]>(),
  addEventListener(type: string, fn: Handler): void {
    const list = win.listeners.get(type) ?? [];
    list.push(fn);
    win.listeners.set(type, list);
  },
  removeEventListener(type: string, fn: Handler): void {
    const list = win.listeners.get(type) ?? [];
    win.listeners.set(type, list.filter((f) => f !== fn));
  },
};

let showReportVerification: typeof import('../src/ui/reportVerifier')['showReportVerification'];

beforeAll(async () => {
  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = win;
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeEl;
  ({ showReportVerification } = await import('../src/ui/reportVerifier'));
});

afterEach(() => {
  doc.activeElement = null;
  win.listeners.clear();
  doc.body.children.length = 0;
});

const RECORDED = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);

const result: VerifyReportResult = {
  recognised: true,
  valid: true,
  cryptographic: true,
  algorithm: 'SHA-256',
  reason: 'The SHA-256 digest matches the contents.',
};

/** A hash call whose answer the test releases. */
interface Pending {
  file: { name: string };
  signal?: AbortSignal;
  resolve(sha: string | null): void;
}

function open(recorded: RecordedSource) {
  const calls: Pending[] = [];
  const hash = (file: File, signal?: AbortSignal): Promise<string | null> =>
    new Promise((resolve) => { calls.push({ file, signal, resolve }); });
  showReportVerification(result, undefined, { recorded, hash });
  const root = doc.body.children.at(-1)!;
  const section = root.byTestId('report-verify-source')!;
  const input = root.byTestId('report-verify-source-file');
  const pick = (name: string | null): void => {
    input!.files = name === null ? [] : [{ name, size: 10 }];
    input!.fire('change');
  };
  return { root, section, input, pick, calls };
}

const flush = async (): Promise<void> => { for (let i = 0; i < 5; i += 1) await Promise.resolve(); };

describe('verifier dialog source-file check', () => {
  it('starts unchecked and offers a file picker', () => {
    const { section, input, root } = open({ sha256: RECORDED });
    expect(section).not.toBeNull();
    expect(section.text()).toMatch(/not checked/i);
    expect(input?.type).toBe('file');
    const choose = root.byTestId('report-verify-source-choose')!;
    choose.click();
    expect(input!.clicks).toBe(1);
  });

  it('shows a match when the picked file hashes to the recorded digest', async () => {
    const { section, pick, calls } = open({ sha256: RECORDED });
    pick('renamed.las');
    expect(section.text()).toMatch(/hashing renamed\.las/i);
    calls[0].resolve(RECORDED);
    await flush();
    expect(section.byTestId('report-verify-source-match')).not.toBeNull();
    expect(section.text()).toMatch(/renamed\.las/);
  });

  it('shows a mismatch for different bytes', async () => {
    const { section, pick, calls } = open({ sha256: RECORDED });
    pick('site.las');
    calls[0].resolve(OTHER);
    await flush();
    expect(section.byTestId('report-verify-source-mismatch')).not.toBeNull();
  });

  it('reads source unverified when the file cannot be read', async () => {
    const { section, pick, calls } = open({ sha256: RECORDED });
    pick('site.las');
    calls[0].resolve(null);
    await flush();
    expect(section.byTestId('report-verify-source-unverified')).not.toBeNull();
    expect(section.text()).toMatch(/could not be read/i);
  });

  it('reads source unverified when the picker is cancelled', async () => {
    const { section, input, pick } = open({ sha256: RECORDED });
    input!.fire('cancel');
    expect(section.byTestId('report-verify-source-unverified')).not.toBeNull();
    expect(section.text()).toMatch(/no file was chosen/i);
    pick(null);
    expect(section.text()).toMatch(/no file was chosen/i);
  });

  it('a cancel while hashing retires the running hash', async () => {
    const { section, input, pick, calls } = open({ sha256: RECORDED });
    pick('a.las');
    input!.fire('cancel');
    expect(calls[0].signal?.aborted).toBe(true);
    calls[0].resolve(RECORDED);
    await flush();
    expect(section.byTestId('report-verify-source-match')).toBeNull();
    expect(section.byTestId('report-verify-source-unverified')).not.toBeNull();
  });

  it('ignores a stale result when another file is picked while hashing', async () => {
    const { section, pick, calls } = open({ sha256: RECORDED });
    pick('first.las');
    pick('second.las');
    expect(calls[0].signal?.aborted).toBe(true);
    calls[1].resolve(OTHER);
    await flush();
    calls[0].resolve(RECORDED);
    await flush();
    expect(section.byTestId('report-verify-source-mismatch')).not.toBeNull();
    expect(section.byTestId('report-verify-source-match')).toBeNull();
    expect(section.text()).toMatch(/second\.las/);
    expect(section.text()).not.toMatch(/first\.las/);
  });

  it('a report with no recorded digest reads source unverified without a picker', () => {
    const { section, input } = open({ sha256: null, reason: 'This report records no source digest, so no file can be compared with it.' });
    expect(section.byTestId('report-verify-source-unverified')).not.toBeNull();
    expect(section.text()).toMatch(/records no source digest/i);
    expect(input).toBeNull();
  });

  it('a result arriving after the dialog closed is dropped', async () => {
    const { root, pick, calls } = open({ sha256: RECORDED });
    pick('a.las');
    root.byTestId('report-verify-close')!.click();
    expect(calls[0].signal?.aborted).toBe(true);
    calls[0].resolve(RECORDED);
    await flush();
    expect(root.byTestId('report-verify-source-match')).toBeNull();
  });

  it('wording says only whether the bytes match the recorded digest', async () => {
    const { section, pick, calls } = open({ sha256: RECORDED });
    expect(section.text()).not.toMatch(/authentic|genuine|proves|accurate|correct|made by|signed/i);
    pick('a.las');
    calls[0].resolve(RECORDED);
    await flush();
    expect(section.text()).not.toMatch(/authentic|genuine|proves|accurate|correct|made by|signed/i);
    expect(section.text()).toMatch(/bytes/i);
  });

  it('the dialog without a source check shows no source section', () => {
    showReportVerification(result);
    expect(doc.body.children.at(-1)!.byTestId('report-verify-source')).toBeNull();
  });
});
