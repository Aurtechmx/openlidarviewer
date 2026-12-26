import { test, expect, type Page } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isBenignPageError } from './pageErrors';

/**
 * Framing policy for the viewer on a host that sends no `frame-ancestors`
 * header (GitHub Pages, a bucket). The page that frames the viewer chooses the
 * viewer's URL, so `?embedParent=` cannot authorise it: the viewer runs only
 * when framed by its own origin or by a build-time allow-listed origin, and
 * otherwise shows a notice and stays silent.
 *
 * The deploy-bytes leg serves the shipped `_headers`, whose `frame-ancestors
 * 'self'` stops the browser framing the page at all, so the cross-origin test
 * has nothing to observe there.
 */

const HOST_PAGE = (viewerUrl: string): string => `<!doctype html><meta charset="utf-8">
<iframe id="v" src="${viewerUrl}" style="width:900px;height:600px"></iframe>
<script>
  window.__msgs = [];
  addEventListener('message', (e) => window.__msgs.push(e.data));
</script>`;

test('a page that frames the viewer cannot authorise itself with ?embedParent', async ({ page, baseURL }) => {
  test.skip(!!process.env.OLV_DEPLOY_ROOT, 'the shipped headers already refuse cross-origin framing');
  // A real second origin on the same machine (127.0.0.1 against localhost): a
  // fulfilled route is treated as a public page and cannot frame a loopback one.
  let server: Server | undefined;
  try {
    let attacker = '';
    server = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(HOST_PAGE(`${baseURL}/?embed=1&embedParent=${encodeURIComponent(attacker)}`));
    });
    await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
    attacker = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // Runs in every frame before its own scripts: records that a sentinel
    // message arrived from the host page.
    await page.addInitScript((hostOrigin: string) => {
      addEventListener('message', (e: MessageEvent) => {
        if (e.origin !== hostOrigin) return;
        if ((e.data as { sentinel?: number } | null)?.sentinel === 1) (window as unknown as { __sentinelSeen?: boolean }).__sentinelSeen = true;
      }, true);
    }, attacker);
    await page.goto(attacker);
    const viewer = page.frameLocator('#v');

    // The viewer withholds its interface behind a notice with a link to its own tab.
    await expect(viewer.getByText('not shown inside this page')).toBeVisible({ timeout: 20_000 });
    const link = viewer.getByRole('link', { name: 'Open the viewer in its own tab' });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('href', `${baseURL}/`);
    await expect(viewer.locator('.olv-canvas')).toHaveCount(0);

    // It never announced itself, and a command from the framing page does nothing.
    // Messages to one window are delivered in the order they were posted, and a
    // capturing listener installed before the page's own scripts (see the init
    // script above) sees each one first. So once it has seen a sentinel posted
    // after the command, the command has already been delivered to, and ignored
    // by, the viewer; no sleep is needed.
    await page.evaluate(() => {
      const target = (document.getElementById('v') as HTMLIFrameElement).contentWindow!;
      target.postMessage({ type: 'load-file', name: 'x.ply', buffer: new ArrayBuffer(8) }, '*');
      target.postMessage({ sentinel: 1 }, '*');
    });
    await page.frames().find((f) => f !== page.mainFrame())!.waitForFunction(
      () => (window as unknown as { __sentinelSeen?: boolean }).__sentinelSeen === true,
    );
    expect(await page.evaluate(() => (window as unknown as { __msgs: unknown[] }).__msgs)).toEqual([]);
    await expect(viewer.locator('.olv-layer')).toHaveCount(0);
  } finally {
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  }
});

test('a same-origin page can still frame the viewer and receive its ready message', async ({ page, baseURL }) => {
  await page.route(`${baseURL}/__frame-host.html`, (route) =>
    route.fulfill({ contentType: 'text/html', body: HOST_PAGE('/?embed=1') }),
  );
  await page.goto('/__frame-host.html');
  const viewer = page.frameLocator('#v');
  await expect(viewer.locator('.olv-canvas')).toBeVisible({ timeout: 20_000 });
  await expect(viewer.getByText('not shown inside this page')).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __msgs: Array<{ type?: string }> }).__msgs.map((m) => m.type)))
    .toContain('ready');
});

test('a same-origin page that another site frames does not carry the viewer into that site', async ({ page, baseURL }) => {
  test.skip(!!process.env.OLV_DEPLOY_ROOT, 'the shipped headers already refuse cross-origin framing');
  // The viewer's direct parent is on its own origin, and the top page is not.
  await page.route(`${baseURL}/__frame-host.html`, (route) =>
    route.fulfill({ contentType: 'text/html', body: HOST_PAGE('/?embed=1') }),
  );
  let server: Server | undefined;
  try {
    server = createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(HOST_PAGE(`${baseURL}/__frame-host.html`));
    });
    await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
    const middle = page.frameLocator('#v');
    const viewer = middle.frameLocator('#v');
    await expect(viewer.getByText('not shown inside this page')).toBeVisible({ timeout: 20_000 });
    await expect(viewer.locator('.olv-canvas')).toHaveCount(0);
    // The notice replaced the page before the app started, so no `ready` reached the page between.
    const middleFrame = page.frames().find((f) => f.url().endsWith('/__frame-host.html'))!;
    expect(await middleFrame.evaluate(() => (window as unknown as { __msgs: unknown[] }).__msgs)).toEqual([]);
  } finally {
    await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  }
});

test.describe('the ready message waits for the renderer', () => {
  const CAMERA = { type: 'jump-camera', camera: { position: [1, 2, 3], target: [0, 0, 0] } };
  const VIEWER_CHUNK = /\/assets\/Viewer-[^/]+\.js(\?|$)|\/src\/render\/Viewer\.ts(\?|$)/;
  const readyCount = (page: Page): Promise<number> =>
    page.evaluate(() => (window as unknown as { __msgs: Array<{ type?: string }> }).__msgs.filter((m) => m?.type === 'ready').length);
  /** Post a camera command to the viewer, then a sentinel, and wait until the viewer's window has had both. */
  async function command(page: Page): Promise<void> {
    const frame = page.frames().find((f) => f !== page.mainFrame())!;
    const seen = frame.evaluate(() => new Promise<void>((done) => {
      addEventListener('message', function on(e) { if (e.origin === location.origin && e.data === 'sentinel') { removeEventListener('message', on); done(); } });
      (window as unknown as { __armed?: boolean }).__armed = true;
    }));
    await frame.waitForFunction(() => (window as unknown as { __armed?: boolean }).__armed === true);
    await page.evaluate((camera) => {
      const target = (document.getElementById('v') as HTMLIFrameElement).contentWindow!;
      target.postMessage(camera, '*');
      target.postMessage('sentinel', '*');
    }, CAMERA);
    await seen;
  }
  async function openHost(page: Page, baseURL: string | undefined): Promise<string[]> {
    const errors: string[] = [];
    page.on('pageerror', (e) => { if (!isBenignPageError(e.message)) errors.push(e.message); });
    await page.route(`${baseURL}/__frame-host.html`, (route) => route.fulfill({ contentType: 'text/html', body: HOST_PAGE('/?embed=1') }));
    await page.goto('/__frame-host.html', { waitUntil: 'commit' });
    return errors;
  }

  test('no ready and no error from an early command while the viewer loads, then one ready', async ({ page, baseURL }) => {
    let release!: () => void;
    const held = new Promise<void>((ok) => { release = ok; });
    let asked = false;
    await page.route(VIEWER_CHUNK, async (route) => { asked = true; await held; await route.continue(); });
    const bridge = page.waitForResponse(/embedBridge/);
    const errors = await openHost(page, baseURL);
    await bridge;
    await expect.poll(() => asked).toBe(true);
    await command(page);
    expect(await readyCount(page)).toBe(0);

    release();
    await expect.poll(() => readyCount(page), { timeout: 30_000 }).toBe(1);
    await command(page);
    expect(await readyCount(page)).toBe(1);
    expect(errors).toEqual([]);
  });

  test('no ready when the browser has no graphics backend', async ({ page, baseURL }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'gpu', { value: undefined, configurable: true });
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) {
        return kind.startsWith('webgl') ? null : (real as (...a: unknown[]) => unknown).call(this, kind, ...rest);
      } as typeof real;
    });
    const failed = page.waitForEvent('console', (m) => m.text().includes('[embed] the viewer did not start'));
    const errors = await openHost(page, baseURL);
    await failed;
    await command(page);
    expect(await readyCount(page)).toBe(0);
    expect(errors).toEqual([]);
  });
});

test('jump-camera sets the stated projection and the Ortho button follows it', async ({ page, baseURL }) => {
  await page.route(`${baseURL}/__frame-host.html`, (route) => route.fulfill({ contentType: 'text/html', body: HOST_PAGE('/?embed=1') }));
  await page.goto('/__frame-host.html');
  await expect.poll(() => page.evaluate(() => (window as unknown as { __msgs: Array<{ type?: string }> }).__msgs.map((m) => m?.type)), { timeout: 30_000 }).toContain('ready');
  await page.evaluate(() => {
    const points = Array.from({ length: 400 }, (_, i) => `${i % 20} ${Math.floor(i / 20)} ${(i % 7) / 7}`);
    const text = `ply\nformat ascii 1.0\nelement vertex ${points.length}\nproperty float x\nproperty float y\nproperty float z\nend_header\n${points.join('\n')}\n`;
    (document.getElementById('v') as HTMLIFrameElement).contentWindow!
      .postMessage({ type: 'load-file', name: 'grid.ply', buffer: new TextEncoder().encode(text).buffer }, '*');
  });
  const viewer = page.frameLocator('#v');
  await expect(viewer.locator('.olv-nav-panel-toggle')).toBeVisible({ timeout: 30_000 });
  const jump = (projection?: string): Promise<void> => page.evaluate((stated) => {
    (document.getElementById('v') as HTMLIFrameElement).contentWindow!
      .postMessage({ type: 'jump-camera', camera: { position: [10, -30, 25], target: [10, 10, 0], ...(stated === undefined ? {} : { projection: stated }) } }, '*');
  }, projection);
  const ortho = viewer.locator('.olv-ortho-toggle');
  await expect(ortho).toHaveAttribute('aria-pressed', 'false');
  await jump('orthographic');
  await expect(ortho).toHaveAttribute('aria-pressed', 'true');
  await jump('perspective');
  await expect(ortho).toHaveAttribute('aria-pressed', 'false');
  await jump('orthographic');
  await expect(ortho).toHaveAttribute('aria-pressed', 'true');
  await jump();
  await expect(ortho).toHaveAttribute('aria-pressed', 'false');
});
