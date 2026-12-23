import { test, expect, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { isBenignPageError } from './pageErrors';
import { closeScanFromDock } from './helpers';
import { tarOf } from '../helpers/tarBuild';

/**
 * An archive past the in-memory limit unpacks into browser storage and opens
 * from there, as a stream or as a layer, and its stored file is deleted when
 * the scan closes. The limit is 1 GiB in the build; the served scripts are
 * rewritten in flight to one megabyte, so the build itself carries no switch
 * for it.
 */

const LIMIT_IN_BUILD = '0x40000000';
const TEST_LIMIT = '1000000';

async function lasBytes(n: number): Promise<Uint8Array> {
  (globalThis as Record<string, unknown>).__BUILD_IDENTITY__ ??= {
    version: '0.0.0-test', commit: 'unknown', dirty: false, builtAt: '1970-01-01T00:00:00.000Z',
  };
  const { writeLas14 } = await import('../../src/convert/writeLas');
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  const intensity = new Uint16Array(n);
  const classification = new Uint8Array(n).fill(2);
  for (let i = 0; i < n; i++) {
    x[i] = 400000 + (i % 1000) * 1.5;
    y[i] = 5200000 + Math.floor(i / 1000) * 1.5;
    z[i] = 55 + (i % 13) * 0.4;
    intensity[i] = i & 0xffff;
  }
  return writeLas14({ count: n, x, y, z, intensity, classification });
}

async function drop(page: Page, bytes: Uint8Array, name: string): Promise<void> {
  const dt = await page.evaluateHandle(({ b, n }) => {
    const d = new DataTransfer();
    d.items.add(new File([Uint8Array.from(atob(b), (c) => c.charCodeAt(0))], n));
    return d;
  }, { b: Buffer.from(bytes).toString('base64'), n: name });
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

/** File sizes of the unpacked scans in browser storage; 0 for a folder whose file is deleted and that is not deleted yet. */
const storedScans = (page: Page): Promise<number[]> => page.evaluate(async () => {
  const root = await navigator.storage.getDirectory();
  const sizes: number[] = [];
  for await (const [name, handle] of (root as unknown as { entries(): AsyncIterable<[string, FileSystemDirectoryHandle]> }).entries()) {
    if (!name.startsWith('olv-scan-')) continue;
    try {
      sizes.push((await (await handle.getFileHandle('scan')).getFile()).size);
    } catch (e) {
      if ((e as DOMException).name !== 'NotFoundError') throw e;
      sizes.push(0);
    }
  }
  return sizes;
});

/** Whether this browser context gives the page a storage directory and Web Locks. */
const hasBrowserStorage = (page: Page): Promise<boolean> => page.evaluate(async () => {
  try {
    await navigator.storage.getDirectory();
    return typeof navigator.locks?.request === 'function';
  } catch {
    return false;
  }
});

/** Serve the build with the small limit. Returns how many scripts carried the limit. */
async function serveSmallLimit(page: Page): Promise<() => number> {
  let rewritten = 0;
  // The limit is inlined in the two chunks that read a gzip.
  await page.route(/\/(gunzipFile|untarScan)-[^/]*\.js(\?|$)/, async (route) => {
    // The preview server can reset a connection under load.
    const response = await route.fetch().catch(() => route.fetch()).catch(() => route.fetch());
    const body = await response.text();
    if (body.includes(LIMIT_IN_BUILD)) rewritten++;
    await route.fulfill({ response, body: body.replaceAll(LIMIT_IN_BUILD, TEST_LIMIT) });
  });
  return () => rewritten;
}

async function openArchive(page: Page, bytes: Uint8Array, name: string): Promise<void> {
  const rewritten = await serveSmallLimit(page);
  await page.goto('/');
  await expect(page.locator('.olv-empty-title')).toBeVisible();
  test.skip(!(await hasBrowserStorage(page)), 'This browser context has no storage directory for the page.');
  await drop(page, bytes, name);
  await expect(page.getByRole('button', { name: /Dataset: site\.las/ })).toBeVisible({ timeout: 60_000 });
  expect(rewritten()).toBeGreaterThan(0);
}

for (const { title, points, archive, name, memory } of [
  {
    title: 'a .las.gz past the in-memory limit streams from browser storage and is deleted on close',
    points: 120_000,
    archive: (las: Uint8Array) => gzipSync(las),
    name: 'site.las.gz',
    // Almost no device memory, so the plan routes the LAS through the index.
    memory: 0.001,
  },
  {
    title: 'a scan under the limit in a .tar.gz past it opens as a layer over browser storage and is deleted on close',
    points: 20_000,
    archive: (las: Uint8Array) => gzipSync(tarOf([{ name: 'photo.jpg', data: randomBytes(1_200_000) }, { name: 'job/site.las', data: las }])),
    name: 'job.tar.gz',
    memory: 8,
  },
]) {
  test(title, async ({ page }) => {
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on('pageerror', (e) => { if (!isBenignPageError(String(e))) errors.push(String(e)); });
    await page.addInitScript((gib) => Object.defineProperty(navigator, 'deviceMemory', { value: gib, configurable: true }), memory);
    const las = await lasBytes(points);
    await openArchive(page, archive(las), name);
    expect(await storedScans(page)).toEqual([las.byteLength]);
    await closeScanFromDock(page);
    await expect.poll(() => storedScans(page), { timeout: 20_000 }).toEqual([]);
    expect(errors).toEqual([]);
  });
}
