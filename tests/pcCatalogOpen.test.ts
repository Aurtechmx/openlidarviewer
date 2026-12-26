/**
 * pcCatalogOpen.test.ts
 *
 * A Planetary Computer pick signs the asset URL, then opens it. A newer open
 * (another catalog row, a local file or a direct URL) takes ownership while
 * the signing is pending. The older pick then never opens and never reports:
 * its signing request is aborted, a late signed URL is dropped, and a late
 * signing failure neither toasts nor takes over the running open's progress.
 */
import { describe, expect, it, vi } from 'vitest';
import { createPcCatalogOpener } from '../src/app/pcCatalogOpen';

const tick = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

interface HeldSign { href: string; signal: AbortSignal; resolve: (url: string) => void; reject: (e: Error) => void }

function host() {
  const signs: HeldSign[] = [];
  let loading = false;
  const deps = {
    sign: vi.fn((href: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
      signs.push({ href, signal, resolve, reject });
      signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })),
    isLoading: () => loading,
    openUrl: vi.fn(async (_url: string) => {}),
    markLoaded: vi.fn(),
    showError: vi.fn(),
  };
  const opener = createPcCatalogOpener(deps);
  /** What every accepted open does as it starts: a local file, a direct URL or a stream. */
  const startOtherOpen = (): void => { loading = true; opener.claimOpen(); };
  const finishOtherOpen = (): void => { loading = false; };
  return { signs, deps, opener, startOtherOpen, finishOtherOpen, setLoading: (v: boolean) => { loading = v; } };
}

const A = 'https://pc.test/tiles/0.copc.laz';
const B = 'https://pc.test/tiles/1.copc.laz';
const itemOf = (assetUrl: string) => ({ id: assetUrl, title: assetUrl, source: 'copc', assetUrl, bbox: [-105, 39.7, -104.9, 39.8], footprint: [] }) as never;

describe('createPcCatalogOpener', () => {
  it('signs with an abort signal, then opens the signed URL and marks the panel loaded', async () => {
    const h = host();
    const open = h.opener.pick(itemOf(A));
    await tick();
    expect(h.deps.sign).toHaveBeenCalledWith(A, expect.any(AbortSignal));
    h.signs[0]!.resolve(`${A}?sig=a`);
    await open;
    expect(h.deps.openUrl).toHaveBeenCalledWith(`${A}?sig=a`);
    expect(h.deps.markLoaded).toHaveBeenCalledTimes(1);
    expect(h.deps.showError).not.toHaveBeenCalled();
  });

  it('a newer catalog pick aborts the older signing; the older pick never opens or reports', async () => {
    const h = host();
    const openA = h.opener.pick(itemOf(A));
    await tick();
    const openB = h.opener.pick(itemOf(B));
    await tick();
    expect(h.signs[0]!.signal.aborted).toBe(true);
    const errA = await openA.then(() => null, (e: unknown) => e as Error);
    expect(errA?.name).toBe('AbortError');
    h.signs[1]!.resolve(`${B}?sig=b`);
    await openB;
    expect(h.deps.openUrl).toHaveBeenCalledTimes(1);
    expect(h.deps.openUrl).toHaveBeenCalledWith(`${B}?sig=b`);
    expect(h.deps.showError).not.toHaveBeenCalled();
  });

  it('a late signing success for A after a local file or URL B finished does not replace B', async () => {
    const h = host();
    // A sign that ignores its signal, as a response already on the way does.
    h.deps.sign.mockImplementationOnce((href: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
      h.signs.push({ href, signal, resolve, reject });
    }));
    const openA = h.opener.pick(itemOf(A));
    await tick();
    h.startOtherOpen();
    h.finishOtherOpen();
    h.signs[0]!.resolve(`${A}?sig=a`);
    const errA = await openA.then(() => null, (e: unknown) => e as Error);
    expect(errA?.name).toBe('AbortError');
    expect(h.deps.openUrl).not.toHaveBeenCalled();
    expect(h.deps.markLoaded).not.toHaveBeenCalled();
    expect(h.deps.showError).not.toHaveBeenCalled();
  });

  it('a late signing failure for A after B took over shows nothing', async () => {
    const h = host();
    h.deps.sign.mockImplementationOnce((href: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
      h.signs.push({ href, signal, resolve, reject });
    }));
    const openA = h.opener.pick(itemOf(A));
    await tick();
    h.startOtherOpen();
    h.finishOtherOpen();
    h.signs[0]!.reject(new Error('SAS sign returned HTTP 503'));
    const errA = await openA.then(() => null, (e: unknown) => e as Error);
    expect(errA?.name).toBe('AbortError');
    expect(h.deps.showError).not.toHaveBeenCalled();
  });

  it('A failing while B still streams leaves B’s progress alone', async () => {
    const h = host();
    h.deps.sign.mockImplementationOnce((href: string, signal: AbortSignal) => new Promise<string>((resolve, reject) => {
      h.signs.push({ href, signal, resolve, reject });
    }));
    const openA = h.opener.pick(itemOf(A));
    await tick();
    h.startOtherOpen(); // B is still streaming
    h.signs[0]!.reject(new Error('SAS sign returned HTTP 503'));
    await openA.catch(() => {});
    expect(h.deps.showError).not.toHaveBeenCalled();
  });

  it('a pick made while another open streams reports its own failure to the panel only', async () => {
    const h = host();
    h.setLoading(true); // an earlier open is still streaming
    const open = h.opener.pick(itemOf(A));
    await tick();
    h.signs[0]!.reject(new Error('SAS sign returned HTTP 503'));
    const err = await open.then(() => null, (e: unknown) => e as Error);
    expect(err?.message).toContain('Couldn\'t authorise the Planetary Computer asset');
    expect(h.deps.showError).not.toHaveBeenCalled();
  });

  it('a pick that still owns the open reports a signing failure', async () => {
    const h = host();
    const open = h.opener.pick(itemOf(A));
    await tick();
    h.signs[0]!.reject(new Error('SAS sign returned HTTP 503'));
    const err = await open.then(() => null, (e: unknown) => e as Error);
    expect(err?.message).toBe('Couldn\'t authorise the Planetary Computer asset (SAS sign returned HTTP 503). The host may be temporarily unavailable.');
    expect(h.deps.showError).toHaveBeenCalledWith(err?.message);
  });

  it('a signed URL that arrives while another open is loading is refused without a toast', async () => {
    const h = host();
    const open = h.opener.pick(itemOf(A));
    await tick();
    h.setLoading(true); // an open this pick did not take over from, such as a session restore still running
    h.signs[0]!.resolve(`${A}?sig=a`);
    const err = await open.then(() => null, (e: unknown) => e as Error);
    expect(err?.message).toBe('Already loading. Cancel the current load first.');
    expect(h.deps.openUrl).not.toHaveBeenCalled();
    expect(h.deps.showError).not.toHaveBeenCalled();
  });

  it('a streaming failure of the pick’s own open is still reported', async () => {
    const h = host();
    h.deps.openUrl.mockImplementationOnce(async () => { h.opener.claimOpen(); throw new Error('The host does not serve byte ranges.'); });
    const open = h.opener.pick(itemOf(A));
    await tick();
    h.signs[0]!.resolve(`${A}?sig=a`);
    const err = await open.then(() => null, (e: unknown) => e as Error);
    expect(err?.message).toBe('The host does not serve byte ranges.');
    expect(h.deps.showError).toHaveBeenCalledWith('The host does not serve byte ranges.');
  });

  it('an open the user cancelled reports nothing and the same pick opens on another try', async () => {
    const h = host();
    // The URL open resolves without a scan when it is cancelled.
    h.deps.openUrl.mockImplementationOnce(async () => { h.opener.claimOpen(); });
    const first = h.opener.pick(itemOf(A));
    await tick();
    h.signs[0]!.resolve(`${A}?sig=a`);
    await first;
    expect(h.deps.showError).not.toHaveBeenCalled();
    const again = h.opener.pick(itemOf(A));
    await tick();
    h.signs[1]!.resolve(`${A}?sig=b`);
    await again;
    expect(h.deps.openUrl).toHaveBeenLastCalledWith(`${A}?sig=b`);
  });

  it('the same pick can be tried again after its signing failed', async () => {
    const h = host();
    const first = h.opener.pick(itemOf(A));
    await tick();
    h.signs[0]!.reject(new Error('SAS sign returned HTTP 503'));
    await first.catch(() => {});
    const again = h.opener.pick(itemOf(A));
    await tick();
    expect(h.signs).toHaveLength(2);
    h.signs[1]!.resolve(`${A}?sig=b`);
    await again;
    expect(h.deps.openUrl).toHaveBeenCalledTimes(1);
    expect(h.deps.openUrl).toHaveBeenCalledWith(`${A}?sig=b`);
  });
});
