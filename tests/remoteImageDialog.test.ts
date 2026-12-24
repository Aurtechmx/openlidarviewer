/**
 * remoteImageDialog.test.ts: the web address of an image is requested only
 * when Open is chosen, a refused address stays in the dialog with its reason,
 * and closing the dialog stops an open in progress.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';

const h = vi.hoisted(() => ({ modals: [] as Array<{ title: string; body: unknown; footer: unknown }>, closed: 0 }));
vi.mock('../src/ui/Modal', () => ({
  openModal: (o: { title: string; body: unknown; footer: unknown; onClose?: () => void }) => {
    h.modals.push(o);
    let open = true;
    return { element: {}, close: () => { if (open) { open = false; h.closed++; o.onClose?.(); } } };
  },
}));

import { FakeEl, installLiveFakeDom } from './helpers/liveFakeDom';
import { openRemoteImageDialog, type RemoteImageDialogDeps } from '../src/ui/remoteImageDialog';
import { validateRemoteCopcUrl } from '../src/io/range/RangeSource';

type Input = FakeEl & { value: string };

function dialog(open: RemoteImageDialogDeps['open']) {
  const handle = openRemoteImageDialog({ validate: (raw) => validateRemoteCopcUrl(raw), open });
  const m = h.modals.at(-1)!;
  const [body, footer] = [m.body as FakeEl, m.footer as FakeEl];
  const byText = (text: string): FakeEl => footer.find((e) => e.ownText === text)!;
  return {
    handle,
    body,
    input: body.find((e) => e.tagName === 'input') as Input,
    status: body.querySelector('[role="status"]')!,
    go: byText('Open'),
    cancel: byText('Cancel'),
  };
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  installLiveFakeDom();
  h.modals.length = 0;
  h.closed = 0;
});

describe('openRemoteImageDialog', () => {
  it('requests nothing until Open, then opens the address and closes', async () => {
    const open = vi.fn(async () => null);
    const d = dialog(open);
    expect(d.input.focused).toBe(true);
    expect(d.body.textContent).toContain('Nothing is requested until you choose Open.');
    d.input.value = ' https://data.example.org/a.tif ';
    d.input.fire('input');
    await settle();
    expect(open).not.toHaveBeenCalled();
    d.go.fire('click');
    expect(d.status.textContent).toBe('Opening the image…');
    expect(d.go.disabled).toBe(true);
    await settle();
    expect(open).toHaveBeenCalledExactlyOnceWith('https://data.example.org/a.tif', expect.any(AbortSignal));
    expect(h.closed).toBe(1);
  });

  it('keeps a refused address, says why, and returns to the field', async () => {
    const open = vi.fn(async () => 'data.example.org did not answer in time.');
    const d = dialog(open);
    for (const bad of ['', 'http://data.example.org/a.tif', 'https://user:pw@data.example.org/a.tif', 'https://192.168.0.1/a.tif', 'nonsense']) {
      d.input.value = bad;
      d.go.fire('click');
      await settle();
      expect(d.status.textContent).not.toBe('');
      expect(d.input.attrs['aria-invalid']).toBe('true');
    }
    expect(open).not.toHaveBeenCalled();
    d.input.value = 'https://data.example.org/a.tif';
    d.input.focused = false;
    d.input.fire('keydown', { key: 'Enter', preventDefault: () => undefined });
    await settle();
    expect(d.status.textContent).toBe('data.example.org did not answer in time.');
    expect(d.go.disabled).toBe(false);
    expect(d.input.focused).toBe(true);
    expect(h.closed).toBe(0);
  });

  it('stops the open when it is closed, and asks once while one runs', async () => {
    const signals: AbortSignal[] = [];
    const d = dialog((_url, signal) => {
      signals.push(signal);
      return new Promise(() => undefined);
    });
    d.input.value = 'https://data.example.org/a.tif';
    d.go.fire('click');
    d.go.fire('click');
    await settle();
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(false);
    d.cancel.fire('click');
    expect(signals[0]!.aborted).toBe(true);
    expect(h.closed).toBe(1);
  });
});
