import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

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
