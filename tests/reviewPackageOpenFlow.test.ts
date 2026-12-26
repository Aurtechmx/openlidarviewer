/**
 * reviewPackageOpenFlow.test.ts: opening a review package in the app.
 *
 * A same-named copy with different bytes is refused before it reaches the
 * scan loader. The included scan, and a copy with the same bytes, open, and
 * the packaged session is then restored with its attachment bytes.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, findContaining } from './support/measurePanelDom';
import { serializeSession, type InspectionSession } from '../src/io/session';
import { assembleReviewPackage } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';
import { rememberCloudFile } from '../src/io/sourceFiles';
import type { AttachmentRef } from '../src/model/annotationAttachments';
import { openScene, stockpileBytes } from './helpers/repeatScene';
import type { ReviewShell } from '../src/app/reviewPackageWiring';

const body = new FakeEl('body');
beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag), body };
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
});

const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5)); };
const photo = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9, 9]);
const scanBytes = new Uint8Array(4096).map((_, i) => (i * 7) % 251);

async function packageFile(): Promise<File> {
  const ref: AttachmentRef = { id: 'att-1', name: 'crack.png', mediaType: 'image/png', bytes: photo.length, sha256: await sha256OfBytes(photo) };
  const json = serializeSession({
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [],
    annotations: [{ id: 'a1', title: 'Crack', type: 'issue', createdAt: 1, updatedAt: 1, localPosition: { x: 1, y: 2, z: 3 }, layerId: 'L1', cameraState: { position: [0, 0, 9], target: [0, 0, 0] }, attachments: [ref] }],
  } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
  const { input } = await assembleReviewPackage({
    title: 'North wall', project: {}, createdAt: '2026-12-14T12:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sessionJson: json, findings: [{ id: 'a1', choice: { kind: 'snapshot' } }],
    sources: [{ id: 'L1', name: 'north.laz', sha256: await sha256OfBytes(scanBytes), file: new File([scanBytes], 'north.laz') }],
    includeScans: true, report: null, overview: null, attachmentBlob: () => new Blob([photo]),
  });
  const { blob } = await buildReviewPackage(input);
  return new File([blob], 'north.olvreview');
}

function shell() {
  const opened: File[] = [];
  const imported: File[] = [];
  const stored: string[] = [];
  const clouds = new Map<string, object>();
  const s: ReviewShell = {
    viewer: {
      clouds: () => [...clouds.keys()],
      getCloud: (id: string) => clouds.get(id),
      annotate: { attachments: { put: (ref: AttachmentRef) => stored.push(ref.sha256), get: () => undefined }, select: () => {} },
    } as unknown as ReviewShell['viewer'],
    stableIdFor: () => 'L1',
    sessionJson: async () => ({ refused: 'unused' }),
    report: async () => [],
    measurementFigure: async () => [],
    heldComparison: () => null,
    handleFile: async (f: File) => {
      opened.push(f);
      const cloud = { name: f.name };
      rememberCloudFile(cloud, f);
      clouds.set(`c${clouds.size}`, cloud);
    },
    importSession: async (f: File) => { imported.push(f); return true; },
    applyView: () => {},
    savedViewFrom: (_file: File, i: number) => i,
    toast: () => {},
    setBusy: () => {},
  };
  return { s, opened, imported, stored };
}

describe('opening a review package', () => {
  it('refuses a same-named copy with different bytes, then opens the included scan and restores the findings', async () => {
    const { openReviewPackageFile } = await import('../src/app/reviewPackageWiring');
    const { s, opened, imported, stored } = shell();
    await openReviewPackageFile(await packageFile(), s);
    const root = body.children.at(-1)!;
    expect(findContaining(root, 'All 2 files match the SHA-256 recorded when the package was made. An included scan is checked when you open it.')).toBeTruthy();

    const pick = root.querySelectorAll('input').find((i) => i.getAttribute('aria-label') === 'Choose your copy of north.laz')! as unknown as FakeEl & { files: File[]; value: string };
    const wrong = new Uint8Array(scanBytes);
    wrong[100] ^= 1;
    pick.files = [new File([wrong], 'north.laz')];
    pick.dispatchEvent({ type: 'change' });
    await settle();
    expect(opened).toHaveLength(0);
    expect(findContaining(root, 'Different file: the SHA-256 does not match the package.')).toBeTruthy();
    expect(imported).toHaveLength(0);

    root.querySelectorAll('button').find((b) => b.textContent === 'Open included scan')!.click();
    await settle();
    expect(opened.map((f) => f.name)).toEqual(['north.laz']);
    expect(new Uint8Array(await opened[0]!.arrayBuffer())).toEqual(scanBytes);
    expect(findContaining(root, 'Same file: the SHA-256 matches the package. Opened.')).toBeTruthy();
    expect(imported).toHaveLength(1);
    expect(stored).toEqual([await sha256OfBytes(photo)]);
    expect(findContaining(root, 'Restore findings again')).toBeTruthy();
  });

  it('reads nothing from the open scan, and opens nothing, until a choice is made', async () => {
    const { openReviewPackageFile } = await import('../src/app/reviewPackageWiring');
    const { s, opened, imported } = shell();
    const cloud = await openScene(await stockpileBytes());
    const reads: string[] = [];
    for (const name of ['readNodeChunk', 'loadChildPage', 'rereadDigest'] as const) {
      (cloud.source as unknown as Record<string, unknown>)[name] = () => { reads.push(name); return Promise.reject(new Error('read')); };
    }
    Object.assign(cloud.source.localFile!, { slice: () => { reads.push('file'); throw new Error('read'); } });
    Object.assign(s.viewer, { streamingCloud: cloud });
    await openReviewPackageFile(await packageFile(), s);
    await settle();
    expect(findContaining(body.children.at(-1)!, 'All 2 files match the SHA-256')).toBeTruthy();
    expect({ reads, opened, imported }).toEqual({ reads: [], opened: [], imported: [] });
  });
});
