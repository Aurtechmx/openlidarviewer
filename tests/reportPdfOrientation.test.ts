/**
 * reportPdfOrientation.test.ts: the scan report prints on Letter, A4 or A3, in
 * portrait or landscape, with every line of text inside the margins and none
 * drawn over another, in each template and sheet theme.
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
      for (const [paper, w, h] of [['a4', '595.28', '841.89'], ['a3', '841.89', '1190.55']] as const) for (const orientation of ['portrait', 'landscape'] as const) {
        it(`${t.id} ${theme ?? 'classic'} lays out on ${paper.toUpperCase()} ${orientation} inside its margins with no text over other text`, async () => {
          const { boxes, result } = await drawnBoxes(() => generateReport({ ...inputs(t.id, theme), paper, orientation }));
          expect(result.failedSections).toEqual([]);
          const size = orientation === 'portrait' ? `${w},${h}` : `${h},${w}`;
          expect(new Set((await pageSizes(await bytesOf(result.blob))).map(String))).toEqual(new Set([size]));
          expect(outsideMargins(boxes, { left: 44, right: 44, bottom: 12 })).toEqual([]);
          expect(overlappingText(boxes)).toEqual([]);
        });
      }
    }
  }

  it('prints the same Letter pages when Letter is asked for by name', async () => {
    for (const orientation of ['portrait', 'landscape'] as const) {
      const unnamed = await generateReport({ ...inputs('technical-report'), orientation });
      const named = await generateReport({ ...inputs('technical-report'), orientation, paper: 'letter' });
      expect(await sha(named.blob)).toBe(await sha(unnamed.blob));
    }
    expect(await sha((await generateReport({ ...inputs('technical-report'), orientation: 'landscape' })).blob)).toBe(LANDSCAPE_TECHNICAL);
  });
});

/** Taken before the report could be printed in landscape. */
const PORTRAIT_TECHNICAL = '3333b972e0d3e002';
/** The Letter landscape page bytes, held so an A4 change cannot move them. */
const LANDSCAPE_TECHNICAL = 'd0b7fce86bd30dc0';
