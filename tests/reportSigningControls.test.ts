/**
 * reportSigningControls.test.ts
 *
 * The "Sign this report" controls in the Export panel. What these would catch:
 *  - a browser that refuses to store the key leaving only a generic failure
 *    on the status line, so neither the user nor a test can tell why;
 *  - the toggle reading on after the key could not be created.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeEl, installFakeDom, uninstallFakeDom } from './support/measurePanelDom';
import type { SigningKeyBackend } from '../src/export/reportSigningKeyStore';
import { setReportSigningRequested } from '../src/export/reportSigningState';

beforeAll(() => { installFakeDom({ textarea: true }); });
afterAll(() => { uninstallFakeDom(); setReportSigningRequested(false); });

function byTestId(root: FakeEl, id: string): FakeEl | undefined {
  if (root.getAttribute('data-testid') === id) return root;
  for (const c of root.children) {
    const hit = byTestId(c, id);
    if (hit) return hit;
  }
  return undefined;
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
}

describe('creating the key', () => {
  it('names the cause when the browser will not store the key', async () => {
    const { buildReportSigningControls } = await import('../src/ui/reportSigningControls');
    // What WebKit on macOS does when asked to store a CryptoKey in IndexedDB.
    const backend: SigningKeyBackend = {
      load: async () => null,
      add: async () => { throw new DOMException('The object can not be cloned.', 'DataCloneError'); },
      clear: async () => undefined,
    };
    const root = buildReportSigningControls(backend) as unknown as FakeEl;
    const box = byTestId(root, 'report-sign-toggle')!;
    const status = byTestId(root, 'report-sign-status')!;

    box.checked = true;
    box.dispatchEvent({ type: 'change' });
    await until(() => byTestId(root, 'report-sign-create') !== undefined);
    byTestId(root, 'report-sign-create')!.click();
    await until(() => status.textContent !== 'Create a signing key to sign reports.');

    expect(status.textContent).toBe('This browser cannot keep a signing key: its storage refused the key. Reports stay unsigned.');
    expect(box.checked).toBe(false);
    expect(byTestId(root, 'report-sign-key-id')).toBeUndefined();
  });
});

describe('a panel refresh after the key is created', () => {
  it('keeps the creation notice on the rebuilt block', async () => {
    const { buildReportSigningControls } = await import('../src/ui/reportSigningControls');
    let stored: unknown = null;
    const backend: SigningKeyBackend = {
      load: async () => stored as never,
      add: async (record) => { stored = record; return true; },
      clear: async () => { stored = null; },
    };
    const first = buildReportSigningControls(backend) as unknown as FakeEl;
    const box = byTestId(first, 'report-sign-toggle')!;
    box.checked = true;
    box.dispatchEvent({ type: 'change' });
    await until(() => byTestId(first, 'report-sign-create') !== undefined);
    byTestId(first, 'report-sign-create')!.click();
    const firstStatus = byTestId(first, 'report-sign-status')!;
    await until(() => firstStatus.textContent === 'Signing key created. Reports will be signed.');
    expect(firstStatus.textContent).toBe('Signing key created. Reports will be signed.');

    // The Export panel rebuilds the block on refresh.
    const rebuilt = buildReportSigningControls(backend) as unknown as FakeEl;
    const status = byTestId(rebuilt, 'report-sign-status')!;
    await until(() => byTestId(rebuilt, 'report-sign-key-id') !== undefined);
    expect(status.textContent).toBe('Signing key created. Reports will be signed.');
    expect(byTestId(rebuilt, 'report-sign-toggle')!.checked).toBe(true);
    setReportSigningRequested(false);
  });
});

describe('a panel refresh while the key is being created', () => {
  it('shows the new key on the rebuilt block, with its box on', async () => {
    const { buildReportSigningControls } = await import('../src/ui/reportSigningControls');
    setReportSigningRequested(false);
    let stored: unknown = null;
    const backend: SigningKeyBackend = {
      load: async () => stored as never,
      add: async (record) => { stored = record; return true; },
      clear: async () => { stored = null; },
    };
    const first = buildReportSigningControls(backend) as unknown as FakeEl;
    const box = byTestId(first, 'report-sign-toggle')!;
    box.checked = true;
    box.dispatchEvent({ type: 'change' });
    await until(() => byTestId(first, 'report-sign-create') !== undefined);
    const create = byTestId(first, 'report-sign-create')!;

    // The panel refreshes before the key is made: the new block reads signing off.
    const rebuilt = buildReportSigningControls(backend) as unknown as FakeEl;
    expect(byTestId(rebuilt, 'report-sign-toggle')!.checked).toBe(false);

    create.click();
    const status = byTestId(rebuilt, 'report-sign-status')!;
    await until(() => byTestId(rebuilt, 'report-sign-key-id') !== undefined);
    expect(byTestId(rebuilt, 'report-sign-toggle')!.checked).toBe(true);
    expect(status.textContent).toBe('Signing key created. Reports will be signed.');
    setReportSigningRequested(false);
  });
});
