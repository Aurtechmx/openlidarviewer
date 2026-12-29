/**
 * How a streamed scan's class codes arose: read from the declaration this
 * viewer writes into its own LAS files, from the head a COPC or out-of-core
 * LAS source already reads (or one bounded read of the VLR block), and stated
 * in the Scan quality classification line with the same wording a whole-file
 * load gives.
 */
import { describe, it, expect, vi } from 'vitest';
import { convertCloud } from '../src/convert/convertCloud';
import { writeLas14 } from '../src/convert/writeLas';
import type { GlobalPoints } from '../src/convert/globalPoints';
import { olvDeclarationLine, type OlvClassOrigin } from '../src/io/olvDeclaration';
import { loadXyz } from '../src/io/loadXyz';
import { CopcSource } from '../src/io/copc/CopcSource';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { buildSyntheticCopc } from './fixtures/copc/synthCopc';
import { scanQualityFromFacts, type ScanQualityFacts } from '../src/report/ReportScanQuality';
import { CLASS_ORIGIN_UNKNOWN_TEXT, CLASSES_EDITED_IN_VIEWER_TEXT, CLEARED_CLASS_NOTE } from '../src/export/clearedClassNote';
import { resolveExportDigests } from '../src/export/exportDigests';
import { generateReportPdf, type ReportExportDeps } from '../src/app/reportExport';
import type { Viewer } from '../src/render/Viewer';
import { openLocalHeavyLas } from '../src/app/openLocalHeavyLas';
import { counting, makeDeps, makeEnv, spyFile } from './support/heavyLasFakes';
import { fakeOpfs } from './support/fakeOpfs';
import { stubDownloadGlobals } from './helpers/downloadGlobalsStub';

stubDownloadGlobals('blob:streamed-class-origin-test');

const METHOD = 'olv.class.derived-heuristic@3';

/** The classification line a whole-file load states for each kind of codes. */
const PRODUCER = 'Classification supplied by the producer, carried through unchanged.';
const DERIVED = 'Classification derived in the viewer (heuristic): review before trusting.';
const CLEARED = `Classification: ${CLEARED_CLASS_NOTE}.`;
const UNKNOWN = `Classification: origin unknown (${CLASS_ORIGIN_UNKNOWN_TEXT}).`;
const EDITED = `Classification: ${CLASSES_EDITED_IN_VIEWER_TEXT}: review the edited classes before trusting.`;
const NOT_READ = 'Codes as stored in the source records. How they arose could not be read from the source: review before trusting.';

interface Kind {
  readonly name: string;
  readonly origin: OlvClassOrigin | null;
  readonly line: string;
}

const KINDS: Kind[] = [
  { name: 'derived', origin: { state: 'derived', method: METHOD }, line: DERIVED },
  { name: 'derived then edited by hand', origin: { state: 'derived', method: METHOD, edited: true }, line: DERIVED },
  { name: 'cleared', origin: { state: 'cleared' }, line: CLEARED },
  { name: 'of unknown origin', origin: { state: 'source', originUnknown: true }, line: UNKNOWN },
  { name: 'the producer\'s, edited by hand', origin: { state: 'source', edited: true }, line: EDITED },
  { name: 'the producer\'s', origin: null, line: PRODUCER },
];

function points(n: number): GlobalPoints {
  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const z = new Float64Array(n);
  for (let i = 0; i < n; i++) { x[i] = 500000 + (i % 200) * 1.5; y[i] = 4000000 + Math.floor(i / 200) * 1.5; z[i] = 100 + (i % 13) * 0.4; }
  return { count: n, x, y, z, intensity: new Uint16Array(n).fill(100), classification: new Uint8Array(n).fill(2) };
}

/** An OpenLiDARViewer LAS 1.4 with `origin` declared (none for null), the text padded by `pad` bytes before the line. */
function olvLas(origin: OlvClassOrigin | null, n = 8, pad = 0): ArrayBuffer {
  const line = origin ? olvDeclarationLine({ classOrigin: origin }) : null;
  const provenance = ['Source: test scan', ...(pad > 0 ? ['x'.repeat(pad)] : []), ...(line ? [line] : [])];
  const bytes = writeLas14(points(n), { provenance });
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** A synthetic COPC carrying `text` as an OpenLiDARViewer provenance record. */
function olvCopc(text: string, systemIdentifier = 'OpenLiDARViewer'): ArrayBuffer {
  const { buffer } = buildSyntheticCopc({
    extraBytesVlr: new TextEncoder().encode(`${text}\0`), extraVlrRecordId: 3, extraVlrDescription: 'OpenLiDARViewer provenance',
  });
  const id = new Uint8Array(32);
  id.set(new TextEncoder().encode(systemIdentifier));
  new Uint8Array(buffer).set(id, 26);
  return buffer;
}

describe('class origin on a COPC source', () => {
  it('reads the declaration from the head the open reads', async () => {
    const text = olvDeclarationLine({ classOrigin: { state: 'derived', method: METHOD } })!;
    const source = await CopcSource.open(new ArrayBufferRangeSource(olvCopc(text)));
    expect(source.classOrigin).toEqual({ state: 'derived', method: METHOD });
  });

  it('reads a declaration past the head slice with one bounded read of the VLR block', async () => {
    const text = `${'x'.repeat(20_000)}\n${olvDeclarationLine({ classOrigin: { state: 'source', edited: true } })!}`;
    const source = await CopcSource.open(new ArrayBufferRangeSource(olvCopc(text)));
    expect(source.classOrigin).toEqual({ state: 'source', edited: true });
  });

  it('holds no declaration for a COPC another writer made', async () => {
    const text = olvDeclarationLine({ classOrigin: { state: 'cleared' } })!;
    const source = await CopcSource.open(new ArrayBufferRangeSource(olvCopc(text, 'PDAL')));
    expect(source.classOrigin).toBeNull();
  });
});

describe('class origin on an out-of-core LAS', () => {
  it('carries the declaration onto the tile source it attaches', async () => {
    const range = counting(new ArrayBufferRangeSource(olvLas({ state: 'cleared' }, 200_000)));
    const { deps } = makeDeps();
    const result = await openLocalHeavyLas(spyFile('heavy.las', 999_999_999), new AbortController().signal, deps, makeEnv(range));
    expect(result.status).toBe('attached');
    const attach = (deps.getViewer() as unknown as { attachStreamingCloud: { mock: { calls: unknown[][] } } }).attachStreamingCloud;
    const source = attach.mock.calls.at(-1)![0] as { kind: string; classOrigin?: unknown };
    expect(source.kind).toBe('tiles');
    expect(source.classOrigin).toEqual({ state: 'cleared' });
  }, 60_000);
});

describe('a normalised intensity on an out-of-core LAS', () => {
  it('is carried onto the preview, the built index and the index opened again', async () => {
    const cloud = await loadXyz(new TextEncoder().encode(`x y z intensity\n${Array.from({ length: 200_000 }, (_, i) => `${i % 500} ${Math.floor(i / 500)} ${i % 7} ${(i % 4) / 4}`).join('\n')}\n`).buffer as ArrayBuffer, 'unit.txt');
    const bytes = convertCloud(cloud, { format: 'las14' }).file!.bytes;
    const range = counting(new ArrayBufferRangeSource(bytes.slice().buffer as ArrayBuffer));
    const opfs = fakeOpfs({ syncAccess: true, fileMove: true });
    const attachedBy = async () => {
      const { deps } = makeDeps();
      const result = await openLocalHeavyLas(spyFile('heavy.las', 999_999_999), new AbortController().signal, deps, makeEnv(range, opfs));
      expect(result.status).toBe('attached');
      const attach = (deps.getViewer() as unknown as { attachStreamingCloud: { mock: { calls: unknown[][] } } }).attachStreamingCloud;
      return attach.mock.calls.map((c) => {
        const s = c[0] as { intensityNormalised?: boolean; intensityInSourceField?: boolean };
        return [s.intensityNormalised, s.intensityInSourceField];
      });
    };
    expect(await attachedBy()).toEqual([[true, true], [true, true]]);
    // The stored index opens without a preview.
    expect(await attachedBy()).toEqual([[true, true]]);
  }, 60_000);
});

const metreCrs = {
  kind: 'projected', name: 'NAD83 / UTM zone 15N', epsg: 26915,
  linearUnit: 'metre', linearUnitToMetres: 1, verticalUnitToMetres: 1,
};

const stream = {
  name: 'scan.copc.laz',
  kind: 'copc' as string,
  dataBounds: () => [0, 0, 0, 30, 20, 5],
  renderOrigin: [0, 0, 0],
  crs: () => null,
  availableColorModes: () => ['intensity', 'elevation', 'classification'],
  sourcePointCount: 5000 as number | null,
  residentPointCount: 1200,
  counts: () => ({ resident: 12, known: 40 }),
  hasGpsTime: () => true,
} as Record<string, unknown>;

/** The Scan quality facts the real report assembly builds for `s`. */
async function factsFor(s: Record<string, unknown>): Promise<ScanQualityFacts> {
  const composeReportInputs = vi.fn((x: unknown) => x);
  const reportStub = {
    normalizeReportTemplateId: (id: string) => id,
    resolveExportDigests,
    DEFAULT_TEMPLATE_ID: 'engineering-inspection',
    getReportTemplate: (id: string) => ({ label: `Template ${id}` }),
    composeReportInputs,
    generateReport: vi.fn(async () => ({ blob: new Blob(['%PDF-1.7']), failedSections: [] })),
  };
  const viewer = {
    streamingCloud: s,
    annotate: { getAnnotations: () => [] },
    measure: { getMeasurements: () => [], unitSystem: 'metric', unitToMetres: 1 },
  } as unknown as Viewer;
  const deps = {
    viewerReady: Promise.resolve(),
    getViewer: () => viewer,
    scans: { activeId: null, activeCloud: () => null },
    crsCurrent: () => metreCrs,
    classScopeStamp: () => '',
    baseName: (n: string) => n.replace(/\.[^.]+$/, ''),
    loadReportEngine: vi.fn(async () => reportStub),
    dropZone: { setError: vi.fn() },
    debug: false,
  } as unknown as ReportExportDeps;
  await generateReportPdf('scan-qa', deps);
  return (composeReportInputs.mock.calls[0]![0] as { scanQualityFacts: ScanQualityFacts }).scanQualityFacts;
}

describe('the streamed Scan quality classification line', () => {
  for (const k of KINDS) {
    it(`states codes ${k.name} as a whole-file load does`, async () => {
      const facts = await factsFor({ ...stream, classOrigin: k.origin });
      expect(scanQualityFromFacts(facts).classificationNote).toBe(k.line);
    });
  }

  it('adds the heuristic caveat for derived codes', async () => {
    const facts = await factsFor({ ...stream, classOrigin: { state: 'derived', method: METHOD } });
    expect(scanQualityFromFacts(facts).caveats).toContain('Derived classification is heuristic and is not a ground-truthed label.');
  });

  it('says how the codes arose was not read when the source could not read it', async () => {
    const facts = await factsFor({ ...stream });
    expect(scanQualityFromFacts(facts).classificationNote).toBe(NOT_READ);
  });

  it('states no classification line for a source without classes', async () => {
    const facts = await factsFor({ ...stream, classOrigin: { state: 'cleared' }, availableColorModes: () => ['elevation'] });
    expect(scanQualityFromFacts(facts).classificationNote).toBe('No classification present.');
  });
});
