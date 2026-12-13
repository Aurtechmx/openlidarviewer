import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { gotoSettled, openToolPage, waitForLoadIdle } from './helpers';
import { COPC_FIXTURE } from './streamingFixtures';

/**
 * A session saved on a remote stream restores onto that stream without a
 * question only when the address, the head fingerprint and a strong ETag all
 * match; otherwise it asks and says what was compared.
 */

test.setTimeout(120_000);

const ORIGIN = 'https://streams.olv.example';
const URL_A = `${ORIGIN}/survey.copc.laz`;
const BYTES = readFileSync(COPC_FIXTURE);

type Saved = Record<string, unknown> & { origin: number[]; scanSummary: { sourceAddress?: string; strongEtag?: string }; annotations: unknown[] };

/** Serve the fixture with byte ranges and the given ETag header. */
async function serve(page: Page, etag: string | null): Promise<void> {
  await page.route(`${ORIGIN}/**`, async (route) => {
    const headers: Record<string, string> = {
      'access-control-allow-origin': '*',
      'access-control-expose-headers': 'etag, content-range, content-length, accept-ranges',
      'accept-ranges': 'bytes',
      'content-type': 'application/octet-stream',
      ...(etag ? { etag } : {}),
    };
    if (route.request().method() === 'HEAD') {
      await route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(BYTES.length) } });
      return;
    }
    const m = /bytes=(\d+)-(\d*)/.exec(route.request().headers()['range'] ?? '');
    if (!m) {
      await route.fulfill({ status: 200, body: BYTES, headers });
      return;
    }
    const from = Number(m[1]);
    const to = m[2] ? Math.min(Number(m[2]), BYTES.length - 1) : BYTES.length - 1;
    await route.fulfill({
      status: 206,
      body: BYTES.subarray(from, to + 1),
      headers: { ...headers, 'content-range': `bytes ${from}-${to}/${BYTES.length}` },
    });
  });
}

async function openStream(page: Page, etag: string | null): Promise<void> {
  await serve(page, etag);
  await gotoSettled(page, '/?test=1');
  await page.locator('.olv-url-input').fill(URL_A);
  await page.locator('.olv-url-btn').click();
  await expect(page.locator('.olv-empty')).toBeHidden({ timeout: 40_000 });
  await waitForLoadIdle(page);
}

async function save(page: Page): Promise<Saved> {
  await openToolPage(page, 'Measure');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('.olv-mp-action', { hasText: 'Save session' }).click(),
  ]);
  return JSON.parse(readFileSync((await download.path())!, 'utf8')) as Saved;
}

async function drop(page: Page, session: object): Promise<void> {
  await waitForLoadIdle(page);
  const dt = await page.evaluateHandle((t) => {
    const d = new DataTransfer();
    d.items.add(new File([t], 'notes.olvsession'));
    return d;
  }, JSON.stringify(session));
  await page.dispatchEvent('body', 'drop', { dataTransfer: dt });
}

const dialog = (page: Page) => page.locator('.olv-confirm-body');

test('a remote stream restores directly only on a matching strong ETag', async ({ browser, baseURL }) => {
  const fresh = async (): Promise<Page> => (await browser.newContext({ baseURL, acceptDownloads: true })).newPage();
  const author = await fresh();
  await openStream(author, '"v1"');
  const session = await save(author);
  expect(session.scanSummary).toMatchObject({ sourceAddress: URL_A, strongEtag: '"v1"' });
  const [ox, oy, oz] = session.origin;
  session.annotations = [{
    id: 'note-1', title: 'Stream note', type: 'note', createdAt: 1, updatedAt: 1,
    localPosition: { x: 1, y: 1, z: 1 }, worldPosition: { x: ox + 1, y: oy + 1, z: oz + 1 },
  }];
  await author.context().close();

  const same = await fresh();
  await openStream(same, '"v1"');
  await drop(same, session);
  await expect(same.getByText(/Source confirmed without asking: the address, the fingerprint of the header and root hierarchy page, and the server.s strong ETag match/).first()).toBeVisible({ timeout: 20_000 });
  await expect(dialog(same)).toHaveCount(0);
  await same.context().close();

  const changed = await fresh();
  await openStream(changed, '"v2"');
  await drop(changed, session);
  await expect(dialog(changed)).toContainText('the address and header fingerprint match, but the server’s ETag differs', { timeout: 20_000 });
  await changed.context().close();

  const old = await fresh();
  await openStream(old, '"v1"');
  const { sourceAddress: _a, strongEtag: _e, ...summary } = session.scanSummary;
  await drop(old, { ...session, scanSummary: summary });
  await expect(dialog(old)).toContainText('the session holds no whole-file SHA-256 of its source', { timeout: 20_000 });
  await old.context().close();
});
