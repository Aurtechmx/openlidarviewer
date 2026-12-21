import { expect, test } from '@playwright/test';
import { dropBytes } from './geomFixtures';
import { KHR, MeshoptFile } from '../helpers/meshoptGlb';

/**
 * A meshopt-compressed GLB opens with the decoder that ships in the app. The
 * page runs under its real Content-Security-Policy here (the production
 * preview), so this also shows the decoder compiles and runs under it, starts
 * no blob worker, and asks nothing of any other origin.
 */

/** 400 points on a 10 x 5 x 2 m block, stored as 12-bit unsigned shorts under a node scale. */
async function block(): Promise<Uint8Array> {
  const file = await MeshoptFile.create(KHR);
  const stored = new Uint16Array(400 * 4);
  for (let i = 0; i < 400; i++) stored.set([Math.round(((i % 20) / 19) * 4095), Math.round((Math.floor(i / 20) / 19) * 2048), (i * 37) % 820], i * 4);
  const view = file.view({ stored, count: 400, stride: 8 });
  const POSITION = file.accessor(view, 5123, 'VEC3', 400);
  file.extra.extensionsRequired = [KHR, 'KHR_mesh_quantization'];
  const s = 10 / 4095;
  return new Uint8Array(file.build({ meshes: [{ primitives: [{ attributes: { POSITION }, mode: 0 }] }], nodes: [{ mesh: 0, scale: [s, s, s] }] }));
}

test('a meshopt-compressed GLB opens under the page policy and requests nothing from another origin', async ({ page, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  const foreign: string[] = [];
  const blobWorkers: string[] = [];
  const policy: string[] = [];
  const decoderChunks: string[] = [];
  page.on('request', (r) => {
    const url = r.url();
    if (/^(data|blob):/.test(url)) return;
    if (/gltfMeshoptDecode/.test(url)) decoderChunks.push(url);
    if (new URL(url).origin !== origin) foreign.push(url);
  });
  page.on('worker', (w) => { if (w.url().startsWith('blob:')) blobWorkers.push(w.url()); });
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) policy.push(m.text()); });
  await page.goto('/?test=1');
  expect(decoderChunks).toEqual([]);
  await dropBytes(page, await block(), 'block.glb');
  await expect(page.locator('.olv-layer')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.olv-empty')).toBeHidden();
  await expect(page.locator('.olv-toast-error')).toHaveCount(0);
  // The card states the decoded cloud: its count, its size in metres and its stored step (10 m / 4095).
  const row = (label: string) => page.locator('.olv-pc-row', { has: page.locator('.olv-pc-label', { hasText: new RegExp(`^${label}$`) }) }).locator('.olv-pc-value');
  await expect(row('Points')).toHaveText('400');
  await expect(row('Size')).toHaveText(/^(?=.*\b10\.0\b)(?=.*\b5\.0\b)(?=.*\b2\.0\b).* m$/);
  await expect(row('Stored position step')).toHaveText('0.00244 m');
  expect(foreign).toEqual([]);
  expect(blobWorkers).toEqual([]);
  expect(policy).toEqual([]);
});
