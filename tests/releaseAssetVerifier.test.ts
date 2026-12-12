/**
 * releaseAssetVerifier.test.ts — the staged release is checked as a SET.
 *
 * Every other gate checks one link. These tests cover the failures where each
 * individual file is valid and the SET is not: two source zips from different
 * cuts, a manifest naming a different commit than the evidence, a deploy
 * archive wrapped in dist/, an asset left behind by the previous packaging run.
 * Those survive typecheck, tests, lints, and packaging.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';

// The same resolver the scripts use, so 'is zip installed' is answered one way.
import { binaryOnPath } from '../scripts/lib/binaryOnPath.mjs';
// @ts-expect-error — plain .mjs script, no types
import { verifyStagedRelease } from '../scripts/verify-release-assets.mjs';
// @ts-expect-error — plain .mjs script, no types
import { REQUIRED_SMOKE_CHECKS } from '../scripts/lib/deploySmokeContract.mjs';

/** The contract both the producer and the verifier are written against. */
const REQUIRED_CHECKS: string[] = [...REQUIRED_SMOKE_CHECKS];

/**
 * The canonical runtime, read from the repo's own pin. Hardcoding it here let
 * the fixture drift: it said v22.11.0 while .nvmrc moved on, and the verifier's
 * major-only test could not tell the difference.
 */
const CANONICAL_NODE = readFileSync(new URL('../.nvmrc', import.meta.url), 'utf8').trim();

/** The canonical npm, from packageManager, for the same reason. */
const CANONICAL_NPM = String(
  JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).packageManager ?? '',
).split('@')[1];

const VERSION = '0.6.0-alpha.3';
const TAG = `v${VERSION}`;
const COMMIT = 'c'.repeat(40);
const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');

let dir: string;

/** Build a zip from a { path: contents } map, rooted at the zip root. */
/**
 * These suites build real archives with the `zip` command, because what they
 * verify is the bytes a release actually ships, not a library's idea of them.
 *
 * GitHub's Windows runners carry no `zip`, so every case here died with ENOENT
 * and the new Windows leg was red from its first run. A permanently failing
 * advisory check is one people stop reading, which costs more than the coverage
 * it pretends to give.
 *
 * So the suites skip when the tool is absent, naming it. They are NOT skipped by
 * platform: a Windows machine with `zip` on PATH runs them, and a Linux machine
 * without it does not pretend to. The release gate itself runs on Linux where
 * `zip` is present, so nothing that ships is unverified. The Windows leg simply
 * does not cover release-asset verification, and that boundary is stated in the
 * developer manual rather than implied by a green tick.
 */
const HAS_ZIP = binaryOnPath('zip') !== null;
const describeZip = describe.skipIf(!HAS_ZIP);

function makeZip(zipPath: string, files: Record<string, string>) {
  rmSync(zipPath, { force: true });
  const staging = mkdtempSync(join(tmpdir(), 'zipsrc-'));
  for (const [rel, body] of Object.entries(files)) {
    const full = join(staging, rel);
    mkdirSync(resolve(full, '..'), { recursive: true });
    writeFileSync(full, body);
  }
  execFileSync('zip', ['-rqX', zipPath, '.'], { cwd: staging });
  rmSync(staging, { recursive: true, force: true });
}

const SOURCE_FILES: Record<string, string> = {
  'package.json': '{}',
  'package-lock.json': '{}',
  'sbom.json': '{}',
  'CITATION.cff': 'cff',
  'docs/project/DEPENDENCIES.md': 'deps',
  'docs/project/THIRD_PARTY_NOTICES.md': 'notices',
  'docs/validation/claim-register.yaml': 'claims',
  'docs/release/RELEASE_ASSETS.md': 'asset guide',
  'tests/fixtures/reference/slope/SHA256SUMS': 'sums',
  [`docs/releases/RELEASE_NOTES_v${VERSION}.md`]: 'notes',
  [`docs/releases/KNOWN_LIMITATIONS_v${VERSION}.md`]: 'limits',
  [`docs/releases/VALIDATION_REPORT_v${VERSION}.md`]: 'validation',
  [`docs/releases/REPRODUCIBILITY_v${VERSION}.md`]: 'repro',
};

/** The two files that bind a source tree to its commit. */
function withIdentity(files: Record<string, string>, commit = COMMIT): Record<string, string> {
  const hash = (t: string): string => createHash('sha256').update(t).digest('hex');
  const list = Object.keys(files).sort().map((p) => `${hash(files[p]!)}  ${p}\n`).join('');
  return { ...files, 'SOURCE_FILES.sha256': list, 'source-identity.json': JSON.stringify({ version: VERSION, commit, fileListSha256: hash(list) }) };
}

const ALL_STAGES = [
  'staticGate', 'e2e', 'docsBuild', 'productionAudit',
  'fixtureChecksums', 'coverage',
] as const;
/** The steady state: every mandatory stage ran here, mutation was cited. */
const passedStages = () => ({
  ...Object.fromEntries(ALL_STAGES.map((s) => [s, 'passed'])),
  mutation: 'not-executed',
});
const citedMutation = (over: Record<string, unknown> = {}) => ({
  score: 87.23,
  break: 75,
  measuredAtCommit: COMMIT,
  measuredAt: '2026-07-20T04:00:00.000Z',
  coversReleaseCommit: true,
  workflowRunUrl: 'https://github.com/o/r/actions/runs/123',
  ...over,
});

const DEPLOY_FILES: Record<string, string> = {
  'index.html': '<!doctype html>',
  '.htaccess': 'headers',
  _headers: 'headers',
  LICENSE: 'GNU AFFERO GENERAL PUBLIC LICENSE',
  'THIRD_PARTY_NOTICES.md': '# Third-Party Notices',
  'assets/app.js': 'code',
  'build-identity.json': JSON.stringify({ version: VERSION, commitFull: COMMIT, dirty: false }),
};

function evidenceRecord(over: Record<string, unknown> = {}) {
  return {
    schemaVersion: 3,
    version: VERSION,
    tag: TAG,
    commit: COMMIT,
    releaseAuthoritative: true,
    gateExit: 0,
    nodeVersion: `v${CANONICAL_NODE}`,
    npmVersion: CANONICAL_NPM,
    total: { passed: 5797, skipped: 16 },
    bundle: { liveEntryKiB: 713, ceilingKiB: 720 },
    science: { e4ClaimCount: 2, e4Claims: [...EXPECTED_E4], suppliedReferenceSlots: 2 },
    stages: passedStages(),
    mutation: citedMutation(),
    gateLogSha256: '',
    ...over,
  };
}

/** Stage a complete, self-consistent release. Mutators run before hashing. */
function stageRelease(opts: {
  evidence?: Record<string, unknown>;
  manifest?: (m: Record<string, any>) => void;
  extraFiles?: Record<string, string>;
  deployFiles?: Record<string, string>;
  sourceFiles?: Record<string, string>;
  /** The source tree exactly as given, with no identity added. */
  rawSource?: Record<string, string>;
  /** Overrides merged into the smoke result; `null` stages none at all. */
  smoke?: Record<string, unknown> | null;
} = {}) {
  const srcZip = join(dir, `openlidarviewer-v${VERSION}-source-20260722-1346.zip`);
  const depZip = join(dir, `openlidarviewer-v${VERSION}-deploy-20260722-1346-root.zip`);
  makeZip(srcZip, opts.rawSource ?? withIdentity(opts.sourceFiles ?? SOURCE_FILES));
  makeZip(depZip, opts.deployFiles ?? DEPLOY_FILES);

  writeFileSync(join(dir, 'sbom.json'), JSON.stringify({ metadata: { component: { version: VERSION } } }));
  writeFileSync(join(dir, 'gate.log'), 'GATE EXIT: 0\n');
  const gateSha = sha(join(dir, 'gate.log'));
  writeFileSync(join(dir, 'gate.log.sha256'), `${gateSha}  gate.log\n`);
  writeFileSync(join(dir, `RELEASE_NOTES_v${VERSION}.md`), '# notes');

  const ev = { ...evidenceRecord(opts.evidence), gateLogSha256: gateSha };
  const evName = `test-evidence-v${VERSION}.json`;
  writeFileSync(join(dir, evName), JSON.stringify(ev));

  // The deploy-smoke result, bound by digest to the archive just built. `null`
  // stages none, which is how "the archive was never started" is expressed.
  const smokeName = `smoke-deploy-v${VERSION}.json`;
  const smokeDefault = {
    schemaVersion: 1, project: 'openlidarviewer', version: VERSION, tag: TAG,
    gitCommit: COMMIT, archive: depZip.split('/').pop(), sha256: sha(depZip),
    checks: [...REQUIRED_CHECKS],
    ok: true, generatedAt: '2026-07-22T13:46:00.000Z',
  };
  const smoke = opts.smoke === null ? null : { ...smokeDefault, ...(opts.smoke ?? {}) };
  if (smoke) writeFileSync(join(dir, smokeName), JSON.stringify(smoke));

  for (const [n, b] of Object.entries(opts.extraFiles ?? {})) writeFileSync(join(dir, n), b);

  const payload = {
    sourceZip: srcZip, deployZip: depZip,
    sbom: join(dir, 'sbom.json'), evidence: join(dir, evName),
    gateLog: join(dir, 'gate.log'), gateLogSha256: join(dir, 'gate.log.sha256'),
    releaseNotes: join(dir, `RELEASE_NOTES_v${VERSION}.md`),
    ...(smoke ? { deploySmoke: join(dir, smokeName) } : {}),
  };
  const artifacts = Object.fromEntries(
    Object.entries(payload).map(([k, p]) => [
      k,
      { file: p.split('/').pop(), sizeBytes: readFileSync(p).length, sha256: sha(p) },
    ]),
  );
  const manifest: Record<string, any> = {
    schemaVersion: 1, project: 'openlidarviewer', version: VERSION, tag: TAG,
    gitCommit: COMMIT, sourceDateEpoch: 1767225600, bundle: { liveEntryKiB: 713, ceilingKiB: 720 }, artifacts,
  };
  opts.manifest?.(manifest);
  const manName = `release-manifest-v${VERSION}.json`;
  writeFileSync(join(dir, manName), JSON.stringify(manifest));

  const sums = [...Object.values(payload).map((p) => `${sha(p)}  ${p.split('/').pop()}`),
    `${sha(join(dir, manName))}  ${manName}`].join('\n');
  writeFileSync(join(dir, 'SHA256SUMS'), `${sums}\n`);
}

/**
 * The E4 set is passed in rather than read from the real claim register, so
 * these cases stay hermetic: promoting a product must not turn every
 * release-asset test red, and a test that reads the register would agree with
 * the verifier for the trivial reason that both read the same file.
 */
const EXPECTED_E4 = ['SLOPE-RASTER', 'ASPECT-RASTER'];

const verify = () =>
  verifyStagedRelease(dir, { version: VERSION, expectedE4Claims: EXPECTED_E4 }) as {
    ok: boolean;
    problems: string[];
    advisories: string[];
  };
const failsWith = (needle: string) => {
  const r = verify();
  expect(r.ok).toBe(false);
  expect(r.problems.some((p) => p.toLowerCase().includes(needle.toLowerCase()))).toBe(true);
};

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'olv-stage-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describeZip('release:verify — the happy path', () => {
  it('accepts a complete, self-consistent asset set', () => {
    stageRelease();
    const r = verify();
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  });
});

describeZip('release:verify — completeness', () => {
  it('rejects a missing gate log', () => {
    stageRelease();
    rmSync(join(dir, 'gate.log'));
    failsWith('gateLog');
  });

  it('rejects a second source zip from another cut', () => {
    stageRelease();
    writeFileSync(join(dir, `openlidarviewer-v${VERSION}-source-20260101-0000.zip`), 'x');
    failsWith('exactly one sourceZip');
  });

  it('rejects an asset left over from a previous release', () => {
    stageRelease({ extraFiles: { 'openlidarviewer-v0.5.9-source-20260101-0000.zip': 'old' } });
    failsWith('another release');
  });
});

describeZip('release:verify — provenance', () => {
  it('rejects a manifest whose commit differs from the evidence', () => {
    stageRelease({ manifest: (m) => { m.gitCommit = 'd'.repeat(40); } });
    failsWith('!= evidence commit');
  });

  it('rejects a manifest that records no reproducible timestamp, or a malformed one', () => {
    stageRelease({ manifest: (m) => { m.sourceDateEpoch = null; } });
    failsWith('no sourceDateEpoch');
    stageRelease({ manifest: (m) => { m.sourceDateEpoch = '2026-01-01'; } });
    failsWith('not a Unix time');
  });

  it('rejects a manifest commit that is not the tag target', () => {
    stageRelease();
    const r = verifyStagedRelease(dir, { version: VERSION, tagCommit: 'e'.repeat(40) }) as {
      ok: boolean; problems: string[];
    };
    expect(r.ok).toBe(false);
    expect(r.problems.some((p) => p.includes('not the tag target'))).toBe(true);
  });

  it('says, without failing, that the tag binding was not checked when the tag is not local', () => {
    // A shallow clone or a checkout without tags resolves no tag commit. The
    // other checks still run, but the manifest commit is then only compared
    // with itself, and the run must say so rather than print a bare OK.
    stageRelease();
    const r = verifyStagedRelease(dir, {
      version: VERSION, expectedE4Claims: EXPECTED_E4, tagCommit: null,
    }) as { ok: boolean; problems: string[]; advisories: string[] };
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.advisories).toContain(`tag ${TAG} not found locally; tag-to-commit binding not checked`);
  });

  it('gives no tag advisory when the tag commit is known', () => {
    stageRelease();
    const r = verifyStagedRelease(dir, {
      version: VERSION, expectedE4Claims: EXPECTED_E4, tagCommit: COMMIT,
    }) as { ok: boolean; advisories: string[] };
    expect(r.ok).toBe(true);
    expect(r.advisories.some((a) => a.includes('not found locally'))).toBe(false);
  });

  it('rejects evidence that is not release-authoritative', () => {
    stageRelease({ evidence: { releaseAuthoritative: false } });
    failsWith('not release-authoritative');
  });

  it('rejects evidence produced on a different Node major', () => {
      stageRelease({ evidence: { nodeVersion: 'v26.0.0' } });
      failsWith('expected v');
    });

    it('rejects evidence from the same major but a different Node version', () => {
      // The defect the exact check exists for: v22.17.1 against a tree pinned
      // to 22.18.0 shares a major, so a major-only test accepted it.
      stageRelease({ evidence: { nodeVersion: 'v22.17.1' } });
      failsWith('expected v');
    });

  it('rejects a mismatched tag', () => {
    stageRelease({ evidence: { tag: 'v0.5.9' } });
    failsWith('evidence tag');
  });

  it('rejects a staged SBOM naming another version', () => {
    stageRelease();
    writeFileSync(join(dir, 'sbom.json'), JSON.stringify({ metadata: { component: { version: '0.6.0-alpha.2' } } }));
    failsWith('SBOM root version');
  });
});

describeZip('release:verify — versioned evidence documents in the source zip', () => {
  for (const doc of [
    `docs/releases/RELEASE_NOTES_v${VERSION}.md`,
    `docs/releases/KNOWN_LIMITATIONS_v${VERSION}.md`,
    `docs/releases/VALIDATION_REPORT_v${VERSION}.md`,
    `docs/releases/REPRODUCIBILITY_v${VERSION}.md`,
  ]) {
    it(`rejects a source zip missing ${doc}`, () => {
      const files = { ...SOURCE_FILES };
      delete files[doc];
      stageRelease({ sourceFiles: files });
      failsWith(doc);
    });
  }
});

describeZip('release:verify — mandatory stage record', () => {
  it('rejects evidence with no stage record at all', () => {
    stageRelease({ evidence: { stages: null } });
    failsWith('mandatory stage');
  });

  it('rejects evidence whose stage record omits a mandatory stage', () => {
    const s = passedStages();
    delete (s as Record<string, string>).coverage;
    stageRelease({ evidence: { stages: s } });
    failsWith('coverage');
  });

  it('rejects evidence that omits the deferred mutation stage entirely', () => {
    const s = passedStages();
    delete (s as Record<string, string>).mutation;
    stageRelease({ evidence: { stages: s } });
    failsWith('omits deferred stage');
  });

  it('rejects a stage state outside the vocabulary', () => {
    stageRelease({ evidence: { stages: { ...passedStages(), mutation: 'skipped' } } });
    failsWith('not a stage state');
  });

  it('accepts mutation as not-executed when a passing result is cited', () => {
    stageRelease();
    expect(verify().ok).toBe(true);
  });

  it('rejects not-executed mutation with nothing cited', () => {
    stageRelease({ evidence: { mutation: null } });
    failsWith('cites no measured result');
  });

  it('rejects a cited mutation score under the break threshold', () => {
    stageRelease({ evidence: { mutation: citedMutation({ score: 70 }) } });
    failsWith('below the break threshold');
  });

  it('advises, without failing, when the cited score predates the release commit', () => {
    stageRelease({
      evidence: {
        mutation: citedMutation({ coversReleaseCommit: false, measuredAtCommit: 'f'.repeat(40) }),
      },
    });
    const r = verify();
    expect(r.ok).toBe(true);
    expect(r.advisories.some((a: string) => a.includes('not at the release commit'))).toBe(true);
  });

  it('rejects evidence recording a mandatory stage as failed', () => {
    stageRelease({ evidence: { stages: { ...passedStages(), coverage: 'failed' } } });
    failsWith('coverage');
  });
});

describeZip('release:verify — scientific scope', () => {
  it('rejects an E4 claim count that disagrees with the register', () => {
    stageRelease({
      evidence: { science: { e4ClaimCount: 3, e4Claims: [...EXPECTED_E4, 'DTM'] } },
    });
    failsWith('E4 claim(s) per the claim register');
  });

  it('rejects a different E4 claim identity', () => {
    stageRelease({ evidence: { science: { e4ClaimCount: 2, e4Claims: ['SLOPE-RASTER', 'DTM'] } } });
    failsWith('expected [SLOPE-RASTER, ASPECT-RASTER]');
  });
});

describeZip('release:verify — integrity', () => {
  it('rejects a manifest hash that does not match the file', () => {
    stageRelease({ manifest: (m) => { m.artifacts.sbom.sha256 = 'f'.repeat(64); } });
    failsWith('sha256 mismatch');
  });

  it('rejects a manifest size that does not match the file', () => {
    stageRelease({ manifest: (m) => { m.artifacts.sbom.sizeBytes = 999999; } });
    failsWith('size');
  });

  it('rejects a gate log that does not match its recorded hash', () => {
    stageRelease();
    writeFileSync(join(dir, 'gate.log'), 'GATE EXIT: 0\ntampered\n');
    failsWith('gate.log');
  });

  it('rejects a SHA256SUMS mismatch', () => {
    stageRelease();
    writeFileSync(join(dir, `RELEASE_NOTES_v${VERSION}.md`), '# tampered notes');
    failsWith('mismatch');
  });

  it('rejects a bundle over its ceiling', () => {
    stageRelease({
      evidence: { bundle: { liveEntryKiB: 999, ceilingKiB: 720 } },
      manifest: (m) => { m.bundle = { liveEntryKiB: 999, ceilingKiB: 720 }; },
    });
    failsWith('exceeds');
  });
});

describeZip('release:verify — archive contents', () => {
  it('rejects a source zip containing node_modules', () => {
    stageRelease({ sourceFiles: { ...SOURCE_FILES, 'node_modules/three/index.js': 'x' } });
    failsWith('forbidden path');
  });

  it('rejects a source zip containing internal readiness material', () => {
    stageRelease({ sourceFiles: { ...SOURCE_FILES, [`READINESS_REPORT_v${VERSION}.md`]: 'internal' } });
    failsWith('forbidden path');
  });

  it('rejects a source zip missing the frozen fixture checksums', () => {
    const missing = { ...SOURCE_FILES };
    delete missing['tests/fixtures/reference/slope/SHA256SUMS'];
    stageRelease({ sourceFiles: missing });
    failsWith('SHA256SUMS');
  });

  it('rejects generated release/ output at the archive root, but keeps docs/release/', () => {
    // The rule must reject the packaging OUTPUT tree without also rejecting
    // documentation that merely lives in a directory of the same name.
    stageRelease({ sourceFiles: { ...SOURCE_FILES, 'release/SHA256SUMS': 'generated' } });
    failsWith('forbidden path');
  });

  it('rejects a deploy zip wrapped in dist/', () => {
    stageRelease({
      deployFiles: {
        'dist/index.html': 'x', 'dist/.htaccess': 'x', 'dist/_headers': 'x', 'dist/assets/a.js': 'x',
      },
    });
    failsWith('dist/');
  });

  it('rejects a deploy zip missing its root contract', () => {
    stageRelease({ deployFiles: { 'index.html': 'x', 'assets/a.js': 'x' } });
    failsWith('_headers');
  });

  for (const legal of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) {
    it(`rejects a deploy zip without ${legal}`, () => {
      const deployFiles = { ...DEPLOY_FILES };
      delete deployFiles[legal];
      stageRelease({ deployFiles });
      failsWith(`missing ${legal}`);
    });
  }

  it('rejects a corrupt archive', () => {
    stageRelease();
    writeFileSync(join(dir, `openlidarviewer-v${VERSION}-source-20260722-1346.zip`), 'not a zip');
    failsWith('source zip');
  });
});

describeZip('the deploy archive must have been started', () => {
  /** The shared verify, plus the tag identity the smoke result is bound to. */
  const verifySmoke = () =>
    verifyStagedRelease(dir, {
      version: VERSION, expectedE4Claims: EXPECTED_E4, tagCommit: COMMIT,
    }) as { ok: boolean; problems: string[] };

  // Every other rule reads the archive as a file. These cover the one that
  // requires a browser to have opened it, and that the result names THESE
  // bytes: the chain used to smoke a build, then package a second build and
  // ship that, so the archive users download had never been run.

  it('passes when the result matches the staged archive', () => {
    stageRelease();
    const r = verifySmoke();
    expect(r.problems).toEqual([]);
    expect(r.ok).toBe(true);
  });

  it('rejects a staged set with no smoke result at all', () => {
    stageRelease({ smoke: null });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /missing required asset: deploySmoke/.test(p))).toBe(true);
  });

  it('rejects a result that does not record a pass', () => {
    stageRelease({ smoke: { ok: false } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /does not record a pass/.test(p))).toBe(true);
  });

  it('rejects a result whose digest is not the staged archive', () => {
    // The stale case: a real pass, from the previous packaging run. Every file
    // is individually valid and only the digest disagrees.
    stageRelease({ smoke: { sha256: 'd'.repeat(64) } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /deploy-smoke tested sha256/.test(p))).toBe(true);
  });

  it('rejects a result naming a different archive filename', () => {
    stageRelease({ smoke: { archive: `openlidarviewer-v${VERSION}-deploy-19990101-0000-root.zip` } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /deploy-smoke tested .*19990101/.test(p))).toBe(true);
  });

  it('rejects a result from another commit', () => {
    stageRelease({ smoke: { gitCommit: 'a'.repeat(40) } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /not the release commit/.test(p))).toBe(true);
  });

  // JSON has four falsy values a `if (parsed)` guard cannot distinguish from a
  // parse failure, and the original verifier skipped EVERY smoke check for all
  // of them. An array is the fifth shape that is not a record.
  it.each([
    ['null', 'null'],
    ['false', 'false'],
    ['zero', '0'],
    ['an empty string', '""'],
    ['an array', '[]'],
  ])('rejects a result that is %s rather than an object', (_label, body) => {
    stageRelease();
    writeFileSync(join(dir, `smoke-deploy-v${VERSION}.json`), body);
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /must be a JSON object/.test(p))).toBe(true);
  });

  it('rejects a result whose ok is truthy but not true', () => {
    stageRelease({ smoke: { ok: 'yes' } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /does not record a pass/.test(p))).toBe(true);
  });

  it('rejects a result from an unsupported schema', () => {
    stageRelease({ smoke: { schemaVersion: 99 } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /schemaVersion/.test(p))).toBe(true);
  });

  it('rejects a result naming another project', () => {
    stageRelease({ smoke: { project: 'some-other-tool' } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /names project/.test(p))).toBe(true);
  });

  // The rule that a non-empty `checks` array was enough: a record naming one
  // trivial check satisfied it while no browser had opened the archive.
  it.each(['smoke.spec.ts', 'lazyChunkLoad.spec.ts'])(
    'rejects a result missing the %s browser check',
    (missing) => {
      stageRelease({ smoke: { checks: REQUIRED_CHECKS.filter((c) => c !== missing) } });
      const r = verifySmoke();
      expect(r.ok).toBe(false);
      expect(r.problems.some((p: string) => p.includes(`missing required check(s): ${missing}`))).toBe(true);
    },
  );

  it('rejects a non-empty checks array that names no browser check at all', () => {
    stageRelease({ smoke: { checks: ['something-cheap'] } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /missing required check/.test(p))).toBe(true);
  });

  it('rejects an empty checks array by naming every check it lacks', () => {
    stageRelease({ smoke: { checks: [] } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    const missing = r.problems.find((p: string) => /missing required check/.test(p));
    expect(missing).toBeDefined();
    for (const c of REQUIRED_CHECKS) expect(missing).toContain(c);
  });

  it('rejects a checks field that is not an array', () => {
    stageRelease({ smoke: { checks: 'smoke.spec.ts' } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /names no executed checks/.test(p))).toBe(true);
  });

  it('rejects a result for another release identity', () => {
    stageRelease({ smoke: { tag: 'v0.0.1' } });
    const r = verifySmoke();
    expect(r.ok).toBe(false);
    expect(r.problems.some((p: string) => /deploy-smoke tag/.test(p))).toBe(true);
  });
});

describeZip('release:verify: one commit across the source, the build and the record', () => {
  it('rejects a source zip with no identity, or one cut from another commit', () => {
    stageRelease({ rawSource: SOURCE_FILES });
    failsWith('source zip carries no source-identity.json');
    stageRelease({ rawSource: withIdentity(SOURCE_FILES, 'd'.repeat(40)) });
    failsWith('not the release commit');
  });
  it('rejects a source zip holding a file its identity does not list, or missing one', () => {
    stageRelease({ rawSource: { ...withIdentity(SOURCE_FILES), 'src/added.ts': 'x' } });
    failsWith('does not list: src/added.ts');
    const short: Record<string, string> = withIdentity(SOURCE_FILES);
    delete short['CITATION.cff'];
    stageRelease({ rawSource: short });
    failsWith('missing files its identity lists');
  });
  it('rejects a deploy zip built from another commit, from a changed tree or from an unchecked one', () => {
    for (const [over, why] of [
      [{ commitFull: 'd'.repeat(40) }, 'not the release commit'],
      [{ dirty: true }, 'verified clean tree'],
      [{ dirty: null }, 'verified clean tree'],
    ] as const) {
      stageRelease({ deployFiles: { ...DEPLOY_FILES, 'build-identity.json': JSON.stringify({ version: VERSION, commitFull: COMMIT, dirty: false, ...over }) } });
      failsWith(why);
    }
    const { 'build-identity.json': _, ...none } = DEPLOY_FILES;
    stageRelease({ deployFiles: none });
    failsWith('carries no build-identity.json');
  });
  it('rejects a manifest that does not name the staged archives', () => {
    stageRelease({ manifest: (m) => { delete m.artifacts.deployZip; } });
    failsWith('manifest binds deployZip to nothing');
  });
});
