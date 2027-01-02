/**
 * reviewPanel.test.ts: the review package side panel.
 *
 * Findings show their note, figure and caveats before any scan is open. A
 * saved view opens only after the findings are restored, and never on a scan
 * whose SHA-256 differs from the package. A changed file is named and not
 * shown. The author's preview offers no actions that would change the
 * author's own session. An unquantified comparison says so.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { FakeEl, findContaining } from './support/measurePanelDom';
import type { ReviewManifest } from '../src/review/packageManifest';
import type { ComparisonSummary } from '../src/review/packageComparison';
import type { ReviewPanelOptions } from '../src/ui/reviewPanel';
import { analysisRecordFile } from '../src/review/analysisRecords';
import { checkpointRecord, terrainFindingRecord, zoneRecord } from './helpers/analysisRecords';

beforeAll(() => {
  const g = globalThis as unknown as Record<string, unknown>;
  g.document = { createElement: (tag: string) => new FakeEl(tag), createElementNS: (_ns: string, tag: string) => new FakeEl(tag) };
  g.HTMLInputElement = class HTMLInputElement {};
  g.HTMLAnchorElement = class HTMLAnchorElement {};
  g.URL = Object.assign(URL, { revokeObjectURL: () => {} });
});

const sha = (c: string) => c.repeat(64);

function manifest(extra: Partial<ReviewManifest> = {}): ReviewManifest {
  return {
    format: 'olv-review-package',
    version: 1,
    title: 'North wall',
    createdAt: '2026-12-14T10:00:00.000Z',
    generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abcdef1234567' },
    project: { 'Prepared by': 'Survey team' },
    session: 'session/review.olvsession',
    reports: ['report/scan-report.pdf'],
    sources: [{ id: 'L1', name: 'north.laz', sha256: sha('a') }],
    views: [{ id: 'v1', title: 'Crack', sourceIds: ['L1'], sessionView: 0 }],
    findings: [
      {
        id: 'a1',
        title: 'Crack',
        sourceId: 'L1',
        viewId: 'v1',
        note: 'Runs along the joint.',
        measurement: { label: 'Crack length', value: 2.04, unit: 'm', sigma: 0.03, caveats: ['Support grade: Good'] },
        attachments: ['attachments/photo.png'],
      },
    ],
    artifacts: [
      { path: 'session/review.olvsession', type: 'session', mediaType: 'application/json', bytes: 10, sha256: sha('b') },
      { path: 'report/scan-report.pdf', type: 'report', mediaType: 'application/pdf', bytes: 10, sha256: sha('c'), name: 'scan-report.pdf' },
      { path: 'attachments/photo.png', type: 'attachment', mediaType: 'image/png', bytes: 10, sha256: sha('d'), name: 'photo.png' },
    ],
    ...extra,
  };
}

async function make(opts: { mode?: 'preview' | 'review'; failed?: { path: string; message: string }[]; comparison?: ComparisonSummary | null; m?: ReviewManifest; analysis?: ReviewPanelOptions['analysis']; formatOne?: readonly string[]; replay?: boolean; unsavedCopies?: ReviewPanelOptions['unsavedCopies'] } = {}) {
  const { createReviewPanel } = await import('../src/ui/reviewPanel');
  const calls: string[] = [];
  const p = createReviewPanel({
    manifest: opts.m ?? manifest(),
    fileName: 'north.olvreview',
    mode: opts.mode ?? 'review',
    failedFiles: opts.failed ?? [],
    comparison: opts.comparison ?? null,
    ...(opts.analysis ? { analysis: opts.analysis } : {}),
    ...(opts.formatOne ? { formatOne: { omitted: opts.formatOne, download: () => calls.push('format 1') } } : {}),
    ...(opts.replay ? { replay: { run: (check) => calls.push(`replay ${check}`), cancel: () => calls.push('replay cancel') } } : {}),
    ...(opts.unsavedCopies ? { unsavedCopies: opts.unsavedCopies } : {}),
    imageUrl: async () => null,
    openArtifact: (path) => calls.push(`open ${path}`),
    openIncludedScan: (id) => calls.push(`scan ${id}`),
    checkMyCopy: (id) => calls.push(`copy ${id}`),
    restoreFindings: () => calls.push('restore'),
    openSavedView: (v, f) => calls.push(`view ${v} ${f}`),
    ...(opts.mode === 'preview' ? { download: () => calls.push('download') } : {}),
    onClose: () => calls.push('close'),
  });
  const root = p.element as unknown as FakeEl;
  const buttons = () => root.querySelectorAll('button');
  const button = (text: string) => buttons().find((b) => b.textContent === text);
  return { p, root, calls, button, buttons };
}

describe('a scan that was held only in memory', () => {
  const status = async (o: Parameters<typeof make>[0]): Promise<string> => (await make(o)).root.querySelector('.olv-review-status')!.textContent;
  const unsavedCopies = new Map([['L1', 'How to get it.']]);

  it.each(['preview', 'review'] as const)('is described by its own text while it is not in the package (%s)', async (mode) => {
    expect(await status({ mode, unsavedCopies })).toBe('Not included. How to get it.');
    expect(await status({ mode, unsavedCopies: new Map([['L2', 'Other.']]) })).toMatch(/own copy|your copy/);
  });

  it('is said to be included when its file is in the package, and by its state once a copy was checked', async () => {
    const m = manifest({ sources: [{ id: 'L1', name: 'north.laz', sha256: sha('a'), path: 'sources/north.laz' }] });
    expect(await status({ mode: 'preview', unsavedCopies, m })).toBe('Included in the package.');
    const { p, root } = await make({ unsavedCopies });
    p.setSource('L1', { kind: 'different' });
    expect(root.querySelector('.olv-review-status')!.textContent).toContain('Different file');
  });
});

describe('review panel', () => {
  it('shows each finding before a scan is open, and opens its view only after restore on a matching scan', async () => {
    const { p, root, calls, button } = await make();
    expect(findContaining(root, 'All 3 files match the SHA-256 recorded')).toBeTruthy();
    expect(findContaining(root, 'Runs along the joint.')).toBeTruthy();
    expect(findContaining(root, 'Crack length: 2.040 m ± 0.030 m (1σ)')).toBeTruthy();
    expect(findContaining(root, 'Support grade: Good')).toBeTruthy();
    const view = button('Open saved view')!;
    expect(view.disabled).toBe(true);
    expect(findContaining(root, 'Opens after Restore findings.')).toBeTruthy();
    p.setRestore('restored');
    expect(view.disabled).toBe(false);
    view.click();
    expect(calls).toContain('view v1 a1');
    p.setSource('L1', { kind: 'different' });
    expect(view.disabled).toBe(true);
    expect(findContaining(root, 'Different file: the SHA-256 does not match the package.')).toBeTruthy();
    expect(findContaining(root, 'does not match the package, so the view is not opened')).toBeTruthy();
    p.setSource('L1', { kind: 'unchecked', reason: 'the package records no whole-file SHA-256 for north.laz.' });
    expect(findContaining(root, 'Its scan was opened without a hash check.')).toBeTruthy();
  });

  it('says when a remote address leaves out part of the URL, and does not send the reader to it', async () => {
    const remote = { address: 'https://h.test/download', headFingerprint: 'copc:v1:abc' };
    const withRemote = (r: object) => manifest({ sources: [{ id: 'L1', name: 'north.copc.laz', sha256: null, sha256Note: 'streamed', remote: { ...remote, ...r } }] } as never);
    const whole = await make({ m: withRemote({}) });
    expect(findContaining(whole.root, 'Not included. Open it from its address.')).toBeTruthy();
    const partial = await make({ m: withRemote({ addressPartial: true }) });
    expect(findContaining(partial.root, 'https://h.test/download, shown without the query string or sign-in it was opened with.')).toBeTruthy();
    expect(findContaining(partial.root, 'ask the sender for the full URL')).toBeTruthy();
    expect(findContaining(partial.root, 'Open it from its address.')).toBeFalsy();
    const preview = await make({ mode: 'preview', m: withRemote({ addressPartial: true }) });
    expect(findContaining(preview.root, 'The recipient needs the full URL from you')).toBeTruthy();
  });

  it('gives the address of a scan with no fingerprint, says that nothing confirms its data, and offers no file picker', async () => {
    const rowOf = async (mode: 'preview' | 'review', partial: object = {}) => {
      const remote = { address: 'https://h.test/quay/tileset.json', ...partial };
      const { root } = await make({ mode, m: manifest({ sources: [{ id: 'L1', name: 'tileset.json', sha256: null, sha256Note: 'not available for streamed sources', remote }] }) });
      const row = root.querySelector('.olv-review-source')!;
      expect([...row.querySelectorAll('input'), ...row.querySelectorAll('button')]).toEqual([]);
      return [row.querySelector('.olv-review-basis')!.textContent, row.querySelector('.olv-review-status')!.textContent];
    };
    const unconfirmed = 'The package records no fingerprint of its data, so nothing in the package can confirm that it is the same data.';
    const whole = `Remote scan at https://h.test/quay/tileset.json. ${unconfirmed}`;
    const partial = `Remote scan at https://h.test/quay/tileset.json, shown without the query string or sign-in it was opened with. ${unconfirmed}`;
    expect(await rowOf('review')).toEqual([whole, 'Not included. Open it from its address.']);
    expect(await rowOf('preview')).toEqual([whole, 'Not included. The recipient opens it from its address.']);
    expect(await rowOf('review', { addressPartial: true })).toEqual([partial, 'Not included. The address shown may not open it: ask the sender for the full URL.']);
    expect(await rowOf('preview', { addressPartial: true })).toEqual([partial, 'Not included. The recipient needs the full URL from you, because the package leaves out its query string or sign-in.']);
  });

  it.each([
    {
      recorded: 'a whole-file SHA-256', source: { sha256: sha('a') },
      idle: 'Not included. Open your copy to check it against the package.',
      title: 'Choose your copy of north.laz; it is checked against the package before it opens',
      opening: 'Same file: the SHA-256 matches the package. Opening…',
      preview: 'Not included. The recipient opens their own copy, which is checked against the package.',
    },
    {
      recorded: 'no whole-file SHA-256', source: { sha256: null, sha256Note: 'not computed: the hash was cancelled' },
      idle: 'Not included. Open your copy. It cannot be checked against the package and opens as it is.',
      title: 'Choose your copy of north.laz; it cannot be checked against the package and opens as it is',
      opening: 'Opening without a hash check…',
      preview: 'Not included. The recipient opens their own copy, which cannot be checked against the package and opens as it is.',
    },
  ])('says whether a copy is checked by what the package records: $recorded', async ({ source, idle, title, opening, preview }) => {
    const m = manifest({ sources: [{ id: 'L1', name: 'north.laz', ...source }] });
    const { p, root, button } = await make({ m });
    const status = (el: FakeEl): string => el.querySelector('.olv-review-status')!.textContent;
    expect(status(root)).toBe(idle);
    expect(button('Open my copy')!.title).toBe(title);
    p.setSource('L1', { kind: 'opening' });
    expect(status(root)).toBe(opening);
    expect(button('Open my copy')!.disabled).toBe(true);
    expect(status((await make({ mode: 'preview', m })).root)).toBe(preview);
  });

  it('names a packaged file without its invisible characters', async () => {
    const m = manifest();
    const named = m.artifacts.map((a) => (a.type === 'session' ? a : { ...a, name: 'site\u202efdp.exe' }));
    const labels = (await make({ m: { ...m, artifacts: named } })).buttons().map((b) => b.textContent);
    expect(labels).toEqual(expect.arrayContaining(['Open sitefdp.exe', 'sitefdp.exe']));
    expect(labels.join()).not.toContain('\u202e');
  });

  it('names a changed file and does not offer it', async () => {
    const { root, button } = await make({ failed: [{ path: 'attachments/photo.png', message: '"attachments/photo.png" does not match its recorded SHA-256.' }] });
    expect(findContaining(root, '2 of 3 files match their recorded SHA-256')).toBeTruthy();
    expect(findContaining(root, 'photo.png (changed, not shown)')).toBeTruthy();
    expect(button('photo.png')).toBeUndefined();
    expect(button('Open scan-report.pdf')).toBeTruthy();
  });

  it('names attachments the package does not carry', async () => {
    const base = manifest();
    const m = { ...base, findings: [{ ...base.findings[0]!, attachmentsLeftOut: ['site\u202e photo.jpg', 'field note.pdf'] }] };
    const { root } = await make({ m });
    expect(findContaining(root, 'Attached but not in the package: site photo.jpg, field note.pdf.')).toBeTruthy();
  });

  it('names each packaged image layer and its opacity, bottom first', async () => {
    const { root } = await make({ m: manifest({ imageLayers: [{ path: 'image/ortho.tif', name: 'ortho.tif', opacity: 0.5 }] }) });
    expect(findContaining(root, 'Image layer: ortho.tif, at 50 % opacity. It is drawn under the scan once a scan from the package is open.')).toBeTruthy();
    const two = await make({ m: manifest({ imageLayers: [{ path: 'image/ortho.tif', name: 'ortho.tif', opacity: 0.5 }, { path: 'image/hs.tif', name: 'hs.tif', opacity: 1 }] }) });
    expect(findContaining(two.root, 'Image layers, bottom to top: ortho.tif at 50 % opacity, hs.tif at 100 % opacity. They are drawn under the scan once a scan from the package is open.')).toBeTruthy();
    const plain = await make();
    expect(findContaining(plain.root, 'Image layer:')).toBeFalsy();
  });

  it('offers no scan, restore or view actions in the author preview, and offers the download', async () => {
    const { root, calls, button } = await make({ mode: 'preview' });
    expect((button('Restore findings') as unknown as { hidden: boolean }).hidden).toBe(true);
    expect(button('Open saved view')).toBeUndefined();
    expect(button('Open my copy')).toBeUndefined();
    expect(findContaining(root, 'The recipient opens their own copy')).toBeTruthy();
    expect(findContaining(root, 'Saved view: Crack')).toBeTruthy();
    button('Download package')!.click();
    expect(calls).toContain('download');
  });

  it('states an unquantified comparison and withheld quantities as such', async () => {
    const comparison: ComparisonSummary = {
      format: 'olv-review-comparison',
      version: 1,
      signConvention: 'Positive values are gains from before to after.',
      before: { sourceId: 'L1', name: 'north.laz', acquired: '2026-01-10' },
      after: { sourceId: 'L2', name: 'north-2.laz', acquired: null },
      coregistered: true,
      notes: [],
      levelOfDetection: { valueM: 0.05, basis: 'surface roughness', missingTerms: ['registration'], defaultFloor: false },
      coverage: { cells: 1000, comparable: 800, comparableFraction: 0.8, comparableAreaM2: 800, cellSizeM: 1 },
      quantities: null,
      quantitiesWithheld: 'too few comparable cells',
      uncertainty: { status: 'unquantified', missingTerms: ['registration'] },
      changeMap: { path: 'comparison/change.png', legend: [] },
      differenceRaster: null,
      beforeViewId: null,
      afterViewId: null,
      resultLines: [],
    };
    const { root } = await make({ comparison });
    expect(findContaining(root, 'Uncertainty: Unquantified (missing registration).')).toBeTruthy();
    expect(findContaining(root, 'Quantities withheld: too few comparable cells')).toBeTruthy();
    expect(findContaining(root, 'acquisition date not given')).toBeTruthy();
    expect(findContaining(root, 'The quantities apply to these cells only.')).toBeTruthy();
    expect(findContaining(root, '1,000 cells of 1.00 m, 800 m²')).toBeTruthy();
    const { root: degrees } = await make({ comparison: { ...comparison, coverage: { ...comparison.coverage, comparableAreaM2: null, cellSizeM: null } } });
    expect(findContaining(degrees, '80.0% of 1,000 cells. The quantities apply to these cells only.')).toBeTruthy();
    expect(findContaining(degrees, ' m.')).toBeFalsy();
  });
});

describe('analysis records in the panel', () => {
  const read = (r: Parameters<typeof analysisRecordFile>[0]) => ({ entry: analysisRecordFile(r).entry, record: r, problem: null });
  const withRecords = (): ReviewManifest => manifest({
    version: 2,
    sources: [{ id: 's1', name: 'north.laz', sha256: sha('a') }],
    views: [{ id: 'v1', title: 'Gap view', sourceIds: ['s1'], sessionView: 0 }],
    findings: [{ id: 'ann-1', title: 'Gap', sourceId: 's1', viewId: 'v1', attachments: [] }],
  });

  it('shows all three kinds as archived, with their scan and finding, and offers no action on them', async () => {
    const { root, buttons } = await make({ m: withRecords(), analysis: [terrainFindingRecord(), checkpointRecord(), zoneRecord()].map(read) });
    const t = root.textContent;
    expect(t).toContain('Analysis records (archived)');
    expect(t).toContain('They describe analyses run before the package was made. They are not recomputed from an open scan.');
    for (const label of ['Terrain record', 'Checkpoint summary', 'Zone summary']) expect(t).toContain(label);
    expect(t).toContain('Scan: north.laz. Finding: Gap. Saved view: Gap view.');
    expect(t).toContain('Within ±0.15 m: 20 of 21.');
    const { buttons: without } = await make({ m: withRecords() });
    expect(buttons().map((b) => b.textContent)).toEqual(without().map((b) => b.textContent));
  });

  it('names a refused record with its reason and shows the others', async () => {
    const { root } = await make({ m: withRecords(), analysis: [{ entry: read(zoneRecord()).entry, record: null, problem: 'The record is not valid: x.' }, read(checkpointRecord())] });
    expect(root.textContent).toContain('Not shown. The record is not valid: x.');
    expect(root.textContent).not.toContain('Cells selected by their centre');
    expect(root.textContent).toContain('Within ±0.15 m: 20 of 21.');
  });

  it('has no such section in a package without records', async () => {
    expect((await make()).root.textContent).not.toContain('Analysis records');
  });

  it('offers the author a format 1 copy and lists what it leaves out', async () => {
    const { root, button, calls } = await make({ mode: 'preview', m: withRecords(), analysis: [read(checkpointRecord())], formatOne: ['Checkpoint summary (north.laz)'] });
    expect(root.textContent).toContain('An OLV that reads format 1 only cannot open this package. The format 1 copy leaves out: Checkpoint summary (north.laz).');
    button('Download format 1 copy')!.click();
    expect(calls).toEqual(['format 1']);
    expect((await make({ mode: 'preview' })).button('Download format 1 copy')).toBeUndefined();
  });
});

describe('what the preview says the package contains', () => {
  it('lists each file with its size, the notes, positions and dates, and a caution', async () => {
    const { root } = await make({ mode: 'preview' });
    const t = root.textContent;
    expect(t).toContain('In this package');
    expect(t).toContain('Saved session (1 KB): positions of findings and measurements, layer and scan file names, camera and display settings, and the dates each finding was made and changed.');
    expect(t).toContain('Report: scan-report.pdf (1 KB)');
    expect(t).toContain('Attachment: photo.png (1 KB)');
    expect(t).toContain('Notes on 1 finding.');
    expect(t).toContain('The date the package was made.');
    expect(t).toContain('Anyone who has the file can read all of it. Check the notes, file names, attachments and pictures for anything private before you send it.');
  });

  it('is not shown to the recipient', async () => {
    expect((await make()).root.textContent).not.toContain('In this package');
  });
});

describe('the file list of the preview', () => {
  it('names every packaged file with its size, the comparison files included', async () => {
    const comparison = ['summary.json', 'change-map.png', 'difference.asc'].map((name, i) => (
      { path: `comparison/${name}`, type: 'comparison' as const, mediaType: 'text/plain', bytes: (i + 2) * 1024, sha256: sha('e') }));
    const m = manifest({ artifacts: [...manifest().artifacts, ...comparison] });
    const { root } = await make({ mode: 'preview', m });
    const text = root.textContent;
    expect(text).toContain('Comparison: 3 files (9 KB), with the acquisition dates you gave and the days read from the points.');
    expect(text).toContain('Comparison file: summary.json (2 KB)');
    expect(text).toContain('Comparison file: change-map.png (3 KB)');
    expect(text).toContain('Comparison file: difference.asc (4 KB)');
  });
});

describe('terrain replay in the review panel', () => {
  const paths = { receipt: 'replay/area-receipt.json', xyz: 'replay/xyz.f32le', classes: 'replay/class.u8', inside: 'replay/inside.u8' };
  const m = manifest({ version: 2, replay: { kind: 'area-terrain', algorithm: [], sourceId: 'L1', rows: 900, ...paths } });

  const notChecked = { summary: 'Not checked: 2 parts of the receipt, listed last.', lines: ['height range: not checked', 'names: not checked'] };

  it('states the three facts apart, and only the one that was checked changes', async () => {
    const { p, root, calls, button } = await make({ m, replay: true });
    expect(findContaining(root, 'Files: the replay files match the package.')).toBeTruthy();
    expect(findContaining(root, 'Terrain: not computed again.')).toBeTruthy();
    expect(findContaining(root, 'Scan: not checked.')).toBeTruthy();
    expect(findContaining(root, 'A match does not show who made the package.')).toBeTruthy();
    button('Compute the terrain again')!.click();
    expect(calls).toEqual(['replay terrain']);
    p.setReplay('terrain', { kind: 'running' });
    expect(button('Compute the terrain again')!.disabled).toBe(true);
    expect(button('Check against the open scan')!.disabled).toBe(true);
    expect((button('Cancel') as unknown as { hidden: boolean }).hidden).toBe(false);
    p.setReplay('terrain', { kind: 'same', notChecked });
    expect(findContaining(root, 'The cells with support and every height are the same as in the receipt.')).toBeTruthy();
    expect(findContaining(root, 'Scan: not checked.')).toBeTruthy();
    expect((button('Cancel') as unknown as { hidden: boolean }).hidden).toBe(true);
    p.setReplay('scan', { kind: 'same', notChecked });
    expect(findContaining(root, 'Scan: checked. The scan that was open gave')).toBeTruthy();
  });

  it('moves the keyboard to Cancel while a check runs, and back when it ends', async () => {
    const { p, button } = await make({ m, replay: true });
    const doc = document as unknown as { activeElement: unknown };
    const [run, scan, cancel] = ['Compute the terrain again', 'Check against the open scan', 'Cancel'].map((t) => button(t) as unknown as { focus: () => void });
    for (const b of [run!, scan!, cancel!]) b.focus = () => { doc.activeElement = b; };
    run!.focus();
    p.setReplay('terrain', { kind: 'running' });
    expect(doc.activeElement).toBe(cancel);
    p.setReplay('terrain', { kind: 'same', notChecked });
    expect(doc.activeElement).toBe(run);
    const elsewhere = {};
    doc.activeElement = elsewhere;
    p.setReplay('scan', { kind: 'running' });
    p.setReplay('scan', { kind: 'same', notChecked });
    expect(doc.activeElement).toBe(elsewhere);
  });

  it('names each field that differs, and the reason nothing was compared', async () => {
    const { p, root } = await make({ m, replay: true });
    p.setReplay('terrain', { kind: 'different', fields: ['support mask: aa stated, bb here'], notChecked });
    expect(findContaining(root, 'It differs from the receipt.')).toBeTruthy();
    expect(findContaining(root, 'support mask: aa stated, bb here')).toBeTruthy();
    p.setReplay('terrain', { kind: 'stopped', message: 'This version of OLV does not have another method, which the package names.' });
    expect(findContaining(root, 'Terrain: not computed again. This version of OLV does not have another method')).toBeTruthy();
    expect(findContaining(root, 'support mask: aa')).toBeFalsy();
  });

  it('lists what a match and a difference leave out, and nothing when nothing was compared', async () => {
    const { p, root } = await make({ m, replay: true });
    const listed = (): string[] => root.querySelectorAll('li').map((li) => li.textContent).filter((t) => /(?: stated, )|(?:not checked$)/.test(t));
    for (const check of ['terrain', 'scan'] as const) {
      p.setReplay(check, { kind: 'same', notChecked });
      expect(findContaining(root, 'of the receipt. Not checked: 2 parts of the receipt, listed last.') ?? findContaining(root, 'in the receipt. Not checked: 2 parts of the receipt, listed last.')).toBeTruthy();
      expect(listed()).toEqual(['height range: not checked', 'names: not checked']);
      p.setReplay(check, { kind: 'different', fields: ['grid: 1 stated, 2 here'], notChecked });
      expect(findContaining(root, 'differs from the receipt. Not checked: 2 parts of the receipt, listed last.')).toBeTruthy();
      expect(listed()).toEqual(['grid: 1 stated, 2 here', 'height range: not checked', 'names: not checked']);
      for (const st of [{ kind: 'stopped', message: 'x' }, { kind: 'cancelled' }, { kind: 'running' }, { kind: 'idle' }] as const) {
        p.setReplay(check, st);
        expect(listed()).toEqual([]);
        expect(findContaining(root, 'Not checked: 2')).toBeFalsy();
      }
    }
  });

  it('shows the notes of a check with its result, and none when there are none', async () => {
    const { p, root } = await make({ m, replay: true });
    const note = "The receipt's margin is 40 cells, and this version reads 60.";
    p.setReplay('scan', { kind: 'same', notChecked, notes: [note] });
    expect(findContaining(root, `of the receipt. Not checked: 2 parts of the receipt, listed last. ${note}`)).toBeTruthy();
    p.setReplay('scan', { kind: 'different', fields: ['grid: 1 stated, 2 here'], notChecked, notes: [note] });
    expect(findContaining(root, `differs from the receipt. Not checked: 2 parts of the receipt, listed last. ${note}`)).toBeTruthy();
    for (const st of [{ kind: 'same', notChecked, notes: [] }, { kind: 'same', notChecked }, { kind: 'cancelled' }] as const) {
      p.setReplay('scan', st);
      expect(findContaining(root, note)).toBeFalsy();
    }
  });

  it('does not compute from a file that changed, and shows nothing for a package without inputs', async () => {
    const bad = await make({ m, replay: true, failed: [{ path: paths.xyz, message: 'changed' }] });
    expect(findContaining(bad.root, 'Files: replay/xyz.f32le does not match the package, so the terrain is not computed.')).toBeTruthy();
    expect(bad.button('Compute the terrain again')!.disabled).toBe(true);
    expect(bad.button('Check against the open scan')!.disabled).toBe(false);
    expect(findContaining((await make()).root, 'Terrain replay')).toBeFalsy();
  });

  it('names what the format 1 copy leaves out when there are no analysis records', async () => {
    const { root } = await make({ m, replay: true, mode: 'preview', formatOne: ['Terrain replay inputs (north.laz)'] });
    expect(findContaining(root, 'The format 1 copy leaves out: Terrain replay inputs (north.laz).')).toBeTruthy();
  });
});
