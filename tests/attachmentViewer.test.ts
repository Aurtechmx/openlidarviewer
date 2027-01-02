/**
 * attachmentViewer.test.ts: opening an attached file, from a review package and
 * from the annotation card.
 *
 * A package states a name and a type for each file. The first bytes decide
 * whether the file is of that type, and a PDF saved because the browser blocked
 * the tab gets a plain name that ends in .pdf.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ReviewPanelOptions } from '../src/ui/reviewPanel';
import { FakeEl } from './support/measurePanelDom';

const panels = vi.hoisted(() => [] as unknown[]);
vi.mock('../src/ui/reviewPanel', () => ({
  createReviewPanel: (opts: unknown) => {
    panels.push(opts);
    return { element: {}, setSource() {}, setRestore() {}, dispose() {} };
  },
}));

import { openAttachmentBlob } from '../src/ui/attachmentViewer';
import { openReviewPackageFile, type ReviewShell } from '../src/app/reviewPackageWiring';
import { buildReviewPackage } from '../src/review/buildPackage';
import { cleanAttachmentName, parseAttachmentRefs, type AttachmentMediaType } from '../src/model/annotationAttachments';
import { createAnnotation, editAnnotation } from '../src/render/annotate/types';
import { buildAttachmentRow, type AttachmentRowSource } from '../src/ui/annotationAttachmentRow';
import { sha256OfBytes } from '../src/io/heavy/sha256OfBytes';

const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const PROGRAM = Uint8Array.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0, 4, 0, 0, 0, 0xff, 0xff, 0, 0, 0xb8]);

let blocked = false;
let tabs: string[] = [];
let saved: string[] = [];
let body: FakeEl;

beforeEach(() => {
  blocked = false;
  tabs = [];
  saved = [];
  body = new FakeEl('body');
  const create = (tag: string): FakeEl => {
    const node = new FakeEl(tag);
    if (tag === 'a') node.addEventListener('click', () => saved.push((node as unknown as { download: string }).download));
    return node;
  };
  vi.stubGlobal('document', {
    body, activeElement: null, createElement: create, createElementNS: (_ns: string, tag: string) => create(tag),
    querySelector: () => null, contains: () => true, addEventListener() {}, removeEventListener() {},
  });
  vi.stubGlobal('window', {
    innerWidth: 1280, innerHeight: 800, addEventListener() {}, removeEventListener() {},
    open: (url: string) => { tabs.push(url); return blocked ? null : { opener: 'page' }; },
  });
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('HTMLInputElement', class {});
  vi.stubGlobal('HTMLAnchorElement', class {});
  vi.stubGlobal('HTMLTextAreaElement', class {});
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} });
});
afterEach(() => vi.unstubAllGlobals());

describe('a PDF the browser does not open in a tab', () => {
  const save = (name: string): string | undefined => {
    blocked = true;
    openAttachmentBlob(name, 'application/pdf', new Blob([PDF]), PDF);
    return saved.at(-1);
  };

  it.each([
    ['survey.exe', 'survey.exe.pdf'],
    ['run.command', 'run.command.pdf'],
    ['photo\u202efdp.exe', 'photofdp.exe.pdf'],
    ['report.pdf\u200b', 'report.pdf'],
    ['../../x\u0007.html', 'x_.html.pdf'],
    ['a.pdf:b.exe', 'a.pdf_b.exe.pdf'],
    ['a.pdf\u3164', 'a.pdf\u3164.pdf'],
    ['', 'attachment.pdf'],
  ])('is saved from %j as %j', (name, file) => {
    expect(save(name)).toBe(file);
  });

  it.each(['report.pdf', 'Informe de campaña 2026.PDF', '点云报告.pdf'])('keeps the name %s', (name) => {
    expect(save(name)).toBe(name);
  });

  it('ends in .pdf when the name is as long as a name can be', () => {
    for (const name of ['a'.repeat(300), `${'a'.repeat(198)}.exe`, `${'é'.repeat(200)}.pdf`]) expect(save(name)).toMatch(/\.pdf$/);
  });
});

describe('an attachment that opens', () => {
  it('opens a PDF in a tab in the same turn and saves nothing', () => {
    openAttachmentBlob('report.pdf', 'application/pdf', new Blob([PDF]), PDF);
    expect(tabs).toHaveLength(1);
    expect(saved).toEqual([]);
  });

  it('shows a photo under its name without the invisible characters', () => {
    openAttachmentBlob('wall\u202egnp.png', 'image/png', new Blob([PNG]), PNG);
    expect(tabs).toEqual([]);
    expect((body.querySelectorAll('img')[0] as unknown as { alt: string }).alt).toBe('wallgnp.png');
    expect(body.querySelectorAll('.olv-modal-title')[0]!.textContent).toBe('wallgnp.png');
  });
});

describe('a file that is not the type it is listed as', () => {
  /** Click the attachment of a package that holds one file, as the recipient does. */
  const fromPackage = async (name: string, mediaType: string, bytes: Uint8Array): Promise<string[]> => {
    const { blob } = await buildReviewPackage({
      title: 'Wall', createdAt: '2026-12-14T10:00:00.000Z', generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' }, project: {},
      files: [{ path: 'attachments/1-survey.pdf', type: 'attachment', mediaType, name, bytes }],
      scans: [], sources: [], views: [], findings: [{ id: 'f1', title: 'Crack', attachments: ['attachments/1-survey.pdf'] }],
    });
    const toasts: string[] = [];
    await openReviewPackageFile(new File([blob], 'wall.olvreview'), {
      viewer: { clouds: () => [], getCloud: () => undefined, annotate: { attachments: { put() {}, get() {} }, select() {} } },
      stableIdFor: () => 'L1', toast: (m: string) => toasts.push(m), setBusy() {},
    } as unknown as ReviewShell);
    (panels.at(-1) as ReviewPanelOptions).openArtifact('attachments/1-survey.pdf');
    await vi.waitFor(() => expect(toasts.length + tabs.length + saved.length).toBeGreaterThan(0), 2000);
    return toasts;
  };

  it('is refused from a package, with a message', async () => {
    for (const tabBlocked of [false, true]) {
      blocked = tabBlocked;
      expect(await fromPackage('survey\u202efdp.exe', 'application/pdf', PROGRAM)).toEqual(['"surveyfdp.exe" is not the file type it is listed as and is not opened.']);
      expect(tabs).toEqual([]);
      expect(saved).toEqual([]);
    }
  });

  it('is refused from a package when it is a PDF listed as another type', async () => {
    expect(await fromPackage('a.html', 'text/html', PDF)).toEqual(['"a.html" is not the file type it is listed as and is not opened.']);
  });

  it('opens from a package when its bytes are a PDF', async () => {
    expect(await fromPackage('survey.pdf', 'application/pdf', PDF)).toEqual([]);
    expect(tabs).toHaveLength(1);
  });

  /** The annotation card of a finding restored from a package, with its attachment clicked. */
  const fromCard = async (name: string, bytes: Uint8Array, mediaType: AttachmentMediaType = 'application/pdf', beforeClick = (): void => {}): Promise<FakeEl> => {
    const { AnnotationController } = await import('../src/render/annotate/AnnotationController');
    const c = new AnnotationController();
    await c.ensureEditor();
    const [ref] = parseAttachmentRefs([{ id: 'x', name, mediaType, bytes: bytes.length, sha256: await sha256OfBytes(bytes) }]);
    c.attachments.put(ref!, new Blob([bytes as BlobPart]));
    const a = editAnnotation(createAnnotation({ title: 'Crack', type: 'issue', localPosition: { x: 0, y: 0, z: 0 } }, 1), { attachments: [ref!] }, 2);
    c.loadAnnotations([a]);
    c.beginEdit(a.id, 0, 0);
    const card = c.editorElement as unknown as FakeEl;
    beforeClick();
    card.querySelectorAll('.olv-anno-attach-name')[0]!.click();
    return card.querySelectorAll('.olv-anno-attach-note')[0]!;
  };

  it('is refused from the annotation card, with a message in the card', async () => {
    blocked = true;
    const note = await fromCard('survey\u202efdp.exe', PROGRAM);
    await vi.waitFor(() => expect(note.textContent).toBe('"surveyfdp.exe" is not the file type it is listed as and is not opened.'), 2000);
    expect((note as unknown as { hidden: boolean }).hidden).toBe(false);
    expect(tabs).toEqual([]);
    expect(saved).toEqual([]);
  });

  it('opens from the annotation card when its bytes are a PDF', async () => {
    const note = await fromCard('survey.pdf', PDF);
    await vi.waitFor(() => expect(tabs).toHaveLength(1), 2000);
    expect(note.textContent).toBe('');
  });

  it('waits for no read of the file between the click on the card and the tab', async () => {
    const reads = vi.spyOn(Blob.prototype, 'arrayBuffer');
    try {
      await fromCard('survey.pdf', PDF, 'application/pdf', () => reads.mockClear());
      await vi.waitFor(() => expect(tabs).toHaveLength(1), 2000);
      expect(reads).not.toHaveBeenCalled();
    } finally {
      reads.mockRestore();
    }
  });
});

it('a card says nothing of a file opened from the card before it', async () => {
  const row = buildAttachmentRow(() => {});
  const card = row.element as unknown as FakeEl;
  const note = card.querySelectorAll('.olv-anno-attach-note')[0]!;
  let answer: (refused: string | null) => void = () => {};
  const source = (): AttachmentRowSource => ({
    list: [{ id: 'x', name: 'a.pdf', mediaType: 'application/pdf', bytes: 1, sha256: 'a'.repeat(64) }],
    add: async () => '', held: () => true, open: () => new Promise((done) => { answer = done; }),
  });
  for (const other of [false, true]) {
    row.reset(source());
    card.querySelectorAll('.olv-anno-attach-name')[0]!.click();
    if (other) row.reset(source());
    answer('a.pdf could not be opened.');
    await new Promise((done) => setTimeout(done));
    expect(note.textContent).toBe(other ? '' : 'a.pdf could not be opened.');
  }
});

it('a name kept for an attachment holds no invisible characters', () => {
  expect(cleanAttachmentName('photo\u202efdp.exe')).toBe('photofdp.exe');
  expect(cleanAttachmentName('\ufeffreport\u200b.pdf')).toBe('report.pdf');
  expect(cleanAttachmentName('\u200b')).toBe('attachment');
});
