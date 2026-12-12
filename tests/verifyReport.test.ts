import { describe, test, expect } from 'vitest';
import {
  checkReportSource,
  recordedSourceDigest,
  sourceMatchVerdict,
  verifyReportFile,
  verifyReportFileWithSignature,
  withSourceVerdict,
} from '../src/export/verifyReport';
import { MULTIPLE_SOURCES_NOTE, wholeFileSha256 } from '../src/export/exportDigests';
import { buildReportManifest, type ReportManifestInput } from '../src/render/measure/reportManifest';
import { fnv1a, canonicalize } from '../src/render/measure/auditLog';

function reportInput(over: Partial<ReportManifestInput> = {}): ReportManifestInput {
  return {
    dataset: { id: 'site-a', crs: 'EPSG:6433', pointCount: 4_200_000 },
    generatedAt: '2026-06-29T00:00:00Z',
    classificationEpoch: 3,
    software: '0.5.2',
    findings: [{ label: 'Stockpile volume', value: 1254, unit: 'm³', sigma: 41, confidence: 'medium' }],
    ...over,
  };
}

describe('verifyReportFile', () => {
  test('a freshly built (SHA-256) report verifies as matching its contents', () => {
    const json = JSON.stringify(buildReportManifest(reportInput()));
    const r = verifyReportFile(json);
    expect(r.recognised).toBe(true);
    expect(r.valid).toBe(true);
    expect(r.algorithm).toBe('SHA-256');
    expect(r.software).toBe('0.5.2');
    expect(r.classificationEpoch).toBe(3);
    expect(r.findingsCount).toBe(1);
    expect(r.reason).toMatch(/digest matches the contents/i);
    expect(r.reason).toMatch(/anyone can recompute/i);
    expect(r.reason).not.toMatch(/intact|signed|infeasible/i);
    expect(r.cryptographic).toBe(true);
  });

  test('a forged FNV-1a downgrade is NOT affirmed as tamper-evident (algorithm-confusion)', () => {
    // Attacker alters a value, swaps the digest algorithm to the forgeable
    // legacy FNV-1a, and recomputes a MATCHING FNV-1a digest over the new body.
    const tampered: Record<string, unknown> = { ...buildReportManifest(reportInput()) };
    tampered.findings = [{ label: 'Stockpile volume', value: 9999, unit: 'm³', sigma: 41, confidence: 'medium' }];
    tampered.digestAlgorithm = 'FNV-1a-32';
    const { digest: _drop, ...body } = tampered as { digest: string };
    tampered.digest = fnv1a(canonicalize(body));

    const r = verifyReportFile(JSON.stringify(tampered));
    // The forged checksum DOES match (the attacker recomputed it) …
    expect(r.valid).toBe(true);
    // … and it is reported as the weaker check it is.
    expect(r.cryptographic).toBe(false);
    expect(r.reason).not.toMatch(/intact/i);
    expect(r.reason).toMatch(/weaker accidental-edit check/i);
    expect(r.reason).not.toMatch(/tamper/i);
  });

  test('pretty-printed JSON still verifies (canonical re-hash)', () => {
    const json = JSON.stringify(buildReportManifest(reportInput()), null, 2);
    expect(verifyReportFile(json).valid).toBe(true);
  });

  test('a report with undefined optional fields verifies after a file round trip', () => {
    // The export path for a dataset with no CRS / point count: those keys are
    // undefined. JSON.stringify drops them, so the digest must be computed over
    // the same body the reader sees. Regression for the round-trip verify bug.
    const m = buildReportManifest({
      dataset: { id: 'site-a' }, // crs + pointCount undefined
      generatedAt: '2026-06-29T00:00:00Z',
      classificationEpoch: 0,
      software: '0.5.2',
      findings: [{ label: 'distance 1', value: 1, unit: 'm' }],
    });
    expect(verifyReportFile(JSON.stringify(m, null, 2)).valid).toBe(true);
  });

  test('a legacy FNV-1a report verifies via its self-described algorithm', () => {
    const json = JSON.stringify(buildReportManifest(reportInput(), fnv1a, 'FNV-1a-32'));
    const r = verifyReportFile(json);
    expect(r.algorithm).toBe('FNV-1a-32');
    expect(r.valid).toBe(true);
  });

  test('altering a finding value breaks verification', () => {
    const m = buildReportManifest(reportInput());
    const tampered = { ...m, findings: [{ ...m.findings[0], value: 9999 }] };
    const r = verifyReportFile(JSON.stringify(tampered));
    expect(r.recognised).toBe(true);
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(/modified|does not match/i);
  });

  test('altering the classification epoch breaks verification', () => {
    const m = buildReportManifest(reportInput());
    expect(verifyReportFile(JSON.stringify({ ...m, classificationEpoch: 0 })).valid).toBe(false);
  });

  test('non-JSON is reported, not thrown', () => {
    const r = verifyReportFile('not json {');
    expect(r.recognised).toBe(false);
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(/json/i);
  });

  test('valid JSON that is not a report is rejected', () => {
    const r = verifyReportFile('{"hello":"world"}');
    expect(r.recognised).toBe(false);
    expect(r.reason).toMatch(/not an OpenLiDARViewer integrity report/i);
  });

  test('an unknown digest algorithm cannot be verified', () => {
    const m = buildReportManifest(reportInput());
    const r = verifyReportFile(JSON.stringify({ ...m, digestAlgorithm: 'MD5' }));
    expect(r.recognised).toBe(true);
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(/unknown digest algorithm/i);
  });
});

describe('source match against a file the user picks', () => {
  const bytes = new Uint8Array(4096).map((_, i) => (i * 31 + 7) & 0xff);
  const fileOf = (b: Uint8Array, name: string): File => new File([b.slice().buffer as ArrayBuffer], name);

  async function reportFor(b: Uint8Array): Promise<string> {
    const sha = await wholeFileSha256(fileOf(b, 'site-a.las'));
    expect(sha).toMatch(/^[0-9a-f]{64}$/);
    return JSON.stringify(buildReportManifest(reportInput({ dataset: { id: 'site-a', sourceSha256: sha, sourceSha256Note: null } })));
  }

  test('a renamed but identical file matches', async () => {
    const json = await reportFor(bytes);
    const v = await checkReportSource(json, fileOf(bytes, 'renamed copy.laz'), wholeFileSha256);
    expect(v.status).toBe('match');
    expect(v.reason).toMatch(/bytes/i);
  });

  test('a file with the same name and size but one byte changed does not match', async () => {
    const json = await reportFor(bytes);
    const changed = bytes.slice();
    changed[2048] ^= 0x01;
    const v = await checkReportSource(json, fileOf(changed, 'site-a.las'), wholeFileSha256);
    expect(changed.byteLength).toBe(bytes.byteLength);
    expect(v.status).toBe('mismatch');
  });

  test('an older report with no source digest reads source unverified', async () => {
    const json = JSON.stringify(buildReportManifest(reportInput()));
    expect(recordedSourceDigest(json).sha256).toBeNull();
    const v = await checkReportSource(json, fileOf(bytes, 'a.las'), wholeFileSha256);
    expect(v.status).toBe('unverified');
    expect(v.reason).toMatch(/records no source digest/i);
  });

  test('a multi-source report reads source unverified', async () => {
    const json = JSON.stringify(buildReportManifest(reportInput({
      dataset: { id: 'site-a', sourceSha256: null, sourceSha256Note: MULTIPLE_SOURCES_NOTE(2, false) },
    })));
    const v = await checkReportSource(json, fileOf(bytes, 'a.las'), wholeFileSha256);
    expect(v.status).toBe('unverified');
    expect(v.reason).toMatch(/several source files/i);
  });

  test('a read failure reads source unverified', async () => {
    const json = await reportFor(bytes);
    const v = await checkReportSource(json, fileOf(bytes, 'a.las'), async () => null);
    expect(v.status).toBe('unverified');
    expect(v.reason).toMatch(/could not be read/i);
    const thrown = await checkReportSource(json, fileOf(bytes, 'a.las'), async () => { throw new Error('io'); });
    expect(thrown.status).toBe('unverified');
  });

  test('cancelling the picker reads source unverified', async () => {
    const json = await reportFor(bytes);
    const v = await checkReportSource(json, null, wholeFileSha256);
    expect(v.status).toBe('unverified');
    expect(v.reason).toMatch(/no file was chosen/i);
    expect(sourceMatchVerdict(recordedSourceDigest(json), { kind: 'cancelled' }).status).toBe('unverified');
  });

  test('the source verdict never changes the digest or signature verdicts', async () => {
    const json = await reportFor(bytes);
    const base = await verifyReportFileWithSignature(json);
    const mismatch = withSourceVerdict(base, { status: 'mismatch', reason: 'x' });
    expect(mismatch.valid).toBe(true);
    expect(mismatch.signature).toBe(base.signature);
    expect(mismatch.source?.status).toBe('mismatch');

    // A body edited after export still compares its stamped source digest.
    const edited = { ...JSON.parse(json), classificationEpoch: 0 };
    const editedText = JSON.stringify(edited);
    expect(verifyReportFile(editedText).valid).toBe(false);
    expect((await checkReportSource(editedText, fileOf(bytes, 'x'), wholeFileSha256)).status).toBe('match');
  });

  test('source wording claims neither authorship nor accuracy', async () => {
    const json = await reportFor(bytes);
    const match = await checkReportSource(json, fileOf(bytes, 'x'), wholeFileSha256);
    expect(match.reason).not.toMatch(/authentic|genuine|proves|accurate|correct|made by|signed/i);
  });
});
