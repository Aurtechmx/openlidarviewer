/**
 * reportEnglishFrozen.test.ts: the English terrain report and Contour Studio
 * PDF, byte for byte as they were before they could be written in other
 * languages. One digest per sheet style over every state.
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { buildTerrainReportPdf } from '../src/render/measure/terrainReportPdf';
import { buildContourStudioPdf } from '../src/terrain/export/contourStudioPdf';
import { buildContourPdfModel } from '../src/terrain/contourStudio/contourDeliverablePdfModel';
import { REPORT_OPTS, REPORT_STATES, STUDIO_STATES } from './helpers/terrainReportStates';

// The build line names the app version; a fixed one keeps the digests across releases.
vi.mock('../src/build/buildIdentity', async (orig) => ({ ...(await orig<object>()), buildIdentityProvenance: () => '0.0.0 (fixed) · test · built 2026-01-01T00:00:00.000Z' }));

const loadFont = async (n: string): Promise<Uint8Array> => new Uint8Array(await readFile(join(process.cwd(), 'src', 'export', 'sheetKit', 'fonts', n)));
// The terrain digests moved once, by design: the ground density row now names its
// denominator, the measured and interpolated cells.
// They moved again on 2026-12-09: a truncated-file basis gives the truncated-file
// readiness reason instead of the sample reason, and the readiness rows of a
// truncated basis say "truncated file" instead of "sample only".
// The USGS density reference of a truncated sample basis now reads "not stated on a sample of a truncated file".
// The report states build on producer class 2, since a run on SMRF ground is graded Preview.
// The RMSEz row is named "Random hold-out RMSEz" and the RMSE definition names held-out scan points.
// A Preview verdict states the gate reason once: "Preview: Mean confidence is low.", not "Preview: Preview only: ...".
// On 2026-12-11 the terrain reasons and printed values took plain wording.
// The NVA, VVA and USGS density definitions are written without capitals for emphasis.
// On 2026-12-18 the measured-cell reliability interval took the spatial effective sample
// size (olv.validation.reliability-wilson@2): wider bounds and a new reason for the
// narrower-than-nominal note.
// They moved again on 2026-12-18: the reliability row calls the interval a diagnostic
// interval and states that it held the true share in 350 of 600 held-out synthetic trials.
// The VVA definition names its percentile rule: linear interpolation, type 7.
const FROZEN: Record<string, string> = {
  'terrain classic': '1480b88927a634b35891e7a144bff253894056b1eebda5ab5edc30203d4ee192',
  'terrain light': '96cc0b1b344ba1e83d31e584b1444124d50ce745f71118fc98df5f76ddac0a24',
  'terrain dark': '8742c92bf73e303444e44e580e5ab83c24fe468b93248fc97ce8cd99c7291d79',
  'studio classic': '020b8df1bc69e4055f52d02989c36bf905d52b2029b7151be6eecdd7a2e85a15',
  'studio light': 'cf2118b7576de4d12834b569f3771c51a606bd1da5e2c8e563c6326541f65353',
  'studio dark': 'bd711dc1faa4f17db3b39107491a2571a4c0d042e1b92a1dea4782bbfbdb8437',
};

describe.each(['classic', 'light', 'dark'] as const)('%s', (style) => {
  it('the English terrain report is unchanged', async () => {
    const h = createHash('sha256');
    for (const { r, o } of Object.values(REPORT_STATES)) h.update(await buildTerrainReportPdf(r, { ...REPORT_OPTS, ...o }, { style, loadFont }));
    expect(h.digest('hex')).toBe(FROZEN[`terrain ${style}`]);
  }, 240_000);
  it('the English Contour Studio PDF is unchanged', async () => {
    const h = createHash('sha256');
    for (const s of Object.values(STUDIO_STATES)) h.update(await buildContourStudioPdf(buildContourPdfModel(s), { style, loadFont }));
    expect(h.digest('hex')).toBe(FROZEN[`studio ${style}`]);
  }, 120_000);
});
