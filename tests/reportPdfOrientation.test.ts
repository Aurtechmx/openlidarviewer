/**
 * reportPdfOrientation.test.ts: the scan report prints on Letter portrait, as
 * before, or on Letter landscape, with every line of text inside the margins
 * and none drawn over another, in each template and sheet theme.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { generateReport } from '../src/report';
import { REPORT_TEMPLATES } from '../src/report/ReportTemplates';
import { reportInputs as inputs } from './helpers/reportOrientationInputs';
import { drawnBoxes, outsideMargins, overlappingText, pageSizes } from './helpers/pdfDrawnBoxes';

vi.mock('../src/build/buildIdentity', async (orig) => ({ ...(await orig<object>()), buildIdentityLabel: () => '0.0.0', buildIdentityProvenance: () => '0.0.0 (fixed) · test · built 2026-01-01T00:00:00.000Z' }));

// The sheet themes load their fonts by URL; read them from the source tree.
beforeAll(() => { vi.stubGlobal('fetch', async (u: URL) => new Response(await readFile(u))); });

const sha = async (blob: Blob): Promise<string> => createHash('sha256').update(new Uint8Array(await blob.arrayBuffer())).digest('hex').slice(0, 16);
const bytesOf = async (blob: Blob): Promise<Uint8Array> => new Uint8Array(await blob.arrayBuffer());

describe('scan report orientation', () => {
  it('prints Letter portrait when no orientation is given, unchanged', async () => {
    const r = await generateReport(inputs('technical-report'));
    expect(new Set((await pageSizes(await bytesOf(r.blob))).map(String))).toEqual(new Set(['612,792']));
    expect(await sha(r.blob)).toBe(PORTRAIT_TECHNICAL);
  });

  for (const t of REPORT_TEMPLATES) {
    for (const theme of [undefined, 'sheet-light'] as const) {
      it(`${t.id} ${theme ?? 'classic'} lays out on Letter landscape inside its margins with no text over other text`, async () => {
        const { boxes, result } = await drawnBoxes(() => generateReport({ ...inputs(t.id, theme), orientation: 'landscape' }));
        expect(result.failedSections).toEqual([]);
        expect(new Set((await pageSizes(await bytesOf(result.blob))).map(String))).toEqual(new Set(['792,612']));
        expect(outsideMargins(boxes, { left: 44, right: 44, bottom: 12 })).toEqual([]);
        expect(overlappingText(boxes)).toEqual([]);
      });
    }
  }
});

/** Taken before the report could be printed in landscape. */
const PORTRAIT_TECHNICAL = '3333b972e0d3e002';
