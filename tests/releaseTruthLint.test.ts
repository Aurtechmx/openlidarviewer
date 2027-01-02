/**
 * releaseTruthLint.test.ts — proves scripts/lint-release-truth.mjs fails on each
 * known stale-truth phrase, and passes on the real tree.
 *
 * The lint's rule logic is a pure function of a `read(path)` accessor, so each
 * case seeds a reader with the REAL current files and overrides exactly one to
 * reintroduce a defect. A rule that stopped firing would let the corresponding
 * drift ship again.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error — plain .mjs script, no types
import { collectReleaseTruthProblems, isPublishedRelease, versionDoiDescription } from '../scripts/lint-release-truth.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const realRead = (p: string): string | null =>
  existsSync(resolve(ROOT, p)) ? readFileSync(resolve(ROOT, p), 'utf8') : null;

const VERSION = JSON.parse(realRead('package.json')!).version as string;
const KNOWN = `docs/releases/KNOWN_LIMITATIONS_v${VERSION}.md`;
const VALREPORT = `docs/releases/VALIDATION_REPORT_v${VERSION}.md`;
const CLAIMS = 'docs/validation/claim-register.yaml';
const DEPS = 'docs/project/DEPENDENCIES.md';
const NOTICES = 'docs/project/THIRD_PARTY_NOTICES.md';
const RELEASE_ASSETS = 'docs/release/RELEASE_ASSETS.md';
const RELEASE_NOTES = `docs/releases/RELEASE_NOTES_v${VERSION}.md`;
const ARCHMAP = 'docs/architecture/architecture-map.md';
const DOCS_SITE = `docs-site/releases/v${VERSION}.md`;

/** A reader over the real tree with a single-file override. */
function withOverride(path: string, text: string) {
  return (p: string): string | null => (p === path ? text : realRead(p));
}
const problemsFor = (read: (p: string) => string | null) =>
  collectReleaseTruthProblems(read).problems as string[];

describe('lint:release-truth', () => {
  it('passes on the real current tree', () => {
    expect(problemsFor(realRead)).toEqual([]);
  });

  it('says the monolith baseline may hold a merge conflict when it is not JSON', () => {
    const conflicted = '{\n<<<<<<< HEAD\n  "files": {}\n=======\n  "files": {}\n>>>>>>> other\n}\n';
    const problems = problemsFor(withOverride('docs/validation/monolith-size-baseline.json', conflicted));
    expect(problems).toContainEqual(expect.stringMatching(/monolith-size-baseline\.json is not valid JSON; it may hold an unresolved merge conflict/));
  });

  // ── deposit state ────────────────────────────────────────────────────────
  // Both states are built here rather than read off the tree, so these hold
  // whatever the current version's deposit state is: at a fresh bump the
  // release is undeposited for the whole cycle, and a test that asserted
  // otherwise would be red until the deposit and unfixable in between.
  const CFF_HEAD = 'cff-version: 1.2.0\nidentifiers:\n  - type: doi\n    value: "10.5281/zenodo.21544619"\n    description: "Concept DOI for the series"\n';
  const NOT_DEPOSITED = CFF_HEAD;
  const DEPOSITED = `${CFF_HEAD}  - type: doi\n    value: "10.5281/zenodo.99999999"\n    ${versionDoiDescription(VERSION)}\n`;

  /** A reader over the real tree with CITATION.cff replaced, plus one optional override. */
  const withCitation = (cff: string, over?: [string, string]) =>
    (p: string): string | null =>
      p === 'CITATION.cff' ? cff : over && p === over[0] ? over[1] : realRead(p);

  it('reports the deposit state the citation file actually carries', () => {
    expect(collectReleaseTruthProblems(withCitation(DEPOSITED)).published).toBe(true);
    expect(collectReleaseTruthProblems(withCitation(NOT_DEPOSITED)).published).toBe(false);
    // And the real tree agrees with its own citation file, whichever state it is in.
    expect(collectReleaseTruthProblems(realRead).published).toBe(
      isPublishedRelease(realRead('CITATION.cff'), VERSION),
    );
  });

  it('fails on a stale monolith line count while the release is not deposited', () => {
    const doc = realRead(KNOWN)! + '\n\n`src/main.ts` is 7,635 lines.\n';
    const problems = problemsFor(withCitation(NOT_DEPOSITED, [KNOWN, doc]));
    expect(problems.some((p) => p.includes('7,635'))).toBe(true);
  });

  it('a deposited limitations doc keeps its shipped counts; the architecture map is still checked', () => {
    const doc = realRead(KNOWN)! + '\n\n`src/main.ts` is 7,635 lines.\n';
    expect(problemsFor(withCitation(DEPOSITED, [KNOWN, doc])).some((p) => p.includes('7,635'))).toBe(false);
    // The same stale count in the living map fails in either state.
    const map = realRead(ARCHMAP)! + '\n\n`src/main.ts` is 7,635 lines.\n';
    for (const cff of [DEPOSITED, NOT_DEPOSITED]) {
      expect(problemsFor(withCitation(cff, [ARCHMAP, map])).some((p) => p.includes('7,635'))).toBe(true);
    }
  });

  it('the mount-flag rule follows the same deposit boundary', () => {
    // A release doc claiming the opposite of the flag the code ships. Before
    // the deposit that is drift and fails; after it the doc describes its own
    // release and the live flag may legitimately differ.
    const flag = /export const MULTI_LAYER_MOUNT_ENABLED\s*=\s*(true|false)\s*;/.exec(realRead('src/app/LayerService.ts')!)![1];
    const contrary = flag === 'true' ? 'Multi-layer mounting remains disabled.' : 'Multi-layer mounting is enabled.';
    const doc = `${realRead(KNOWN)!}\n\n${contrary}\n`;
    expect(problemsFor(withCitation(NOT_DEPOSITED, [KNOWN, doc])).some((p) => p.includes('MULTI_LAYER_MOUNT_ENABLED'))).toBe(true);
    expect(problemsFor(withCitation(DEPOSITED, [KNOWN, doc])).some((p) => p.includes('MULTI_LAYER_MOUNT_ENABLED'))).toBe(false);
  });

  it('a deposited release is one whose version DOI is listed, not any DOI', () => {
    expect(isPublishedRelease(`${CFF_HEAD}  - type: doi\n    value: "10.5281/zenodo.1"\n    ${versionDoiDescription('0.0.1')}\n`, VERSION)).toBe(false);
    expect(isPublishedRelease(null, VERSION)).toBe(false);
    expect(isPublishedRelease(DEPOSITED, VERSION)).toBe(true);
  });

  it('fails on a relative link in the notes of a stable version, whose text is the release page', () => {
    const at = (version: string, notes: string) => problemsFor((p) =>
      p === 'package.json' ? JSON.stringify({ ...JSON.parse(realRead(p)!), version })
        : p === `docs/releases/RELEASE_NOTES_v${version}.md` ? notes : realRead(p)).filter((x) => x.includes('release page needs'));
    const notes = 'See [usage](../usage.md#space) and [limits](KNOWN_LIMITATIONS_v9.9.9.md), [tag](https://example.org/a.md) and [below](#fixes).\n';
    expect(at('9.9.9', notes)).toEqual([
      expect.stringContaining('links to "../usage.md#space"'),
      expect.stringContaining('links to "KNOWN_LIMITATIONS_v9.9.9.md"'),
    ]);
    expect(at('9.9.9-alpha.1', notes)).toEqual([]);
  });

  it('fails on a present-tense prerelease "DISABLED in <pre>" claim', () => {
    // Rule 2 flags a present-tense claim tied to a prerelease identifier, at
    // stable versions too. Inject one; the surrounding subject is irrelevant.
    const doc = realRead(KNOWN)! + '\n\nThe monolith split was DISABLED in alpha.2.\n';
    const problems = problemsFor(withOverride(KNOWN, doc));
    expect(problems.some((p) => p.includes('DISABLED in alpha.2'))).toBe(true);
  });

  it('fails on "every reference slot is pending" while a slot is supplied', () => {
    const doc = realRead(CLAIMS)! + '\n# Every reference slot is pending.\n';
    const problems = problemsFor(withOverride(CLAIMS, doc));
    expect(problems.some((p) => /reference slot/i.test(p))).toBe(true);
  });

  it('fails on a "nothing is E4" test title while a claim is E4', () => {
    const doc = realRead('tests/evidenceRegistry.test.ts')! + '\n// nothing is E4 yet\n';
    const problems = problemsFor(withOverride('tests/evidenceRegistry.test.ts', doc));
    expect(problems.some((p) => /nothing/i.test(p) && /E4/.test(p))).toBe(true);
  });

  it('fails on "promotes no grade" while the validation report promoted claims this cycle', () => {
    // Rule 3b: the exact v0.6.7 contradiction — REPRODUCIBILITY said "promotes
    // no grade" while the validation report promoted five claims to E4.
    //
    // The contradiction is BUILT here rather than borrowed from the current
    // release. This test used to rely on the real validation report describing
    // a promotion, so it went quiet the moment a cycle promoted nothing, which
    // is exactly what v0.6.8 does. A rule that only fires on some releases must
    // still be tested on all of them.
    const REPRO = `docs/releases/REPRODUCIBILITY_v${VERSION}.md`;
    const promoted = `${realRead(VALREPORT)!}\n\nSLOPE-RASTER reaches E4 this cycle.\n`;
    const doc = (realRead(REPRO) ?? '# repro\n') + '\n\nv' + VERSION + ' promotes no grade.\n';
    const problems = problemsFor((q) =>
      q === REPRO ? doc : q === VALREPORT ? promoted : realRead(q),
    );
    expect(problems.some((p) => /no grade/i.test(p) && /contradict|promoted/i.test(p))).toBe(true);
  });

  it('fails on a stale dependencies version heading', () => {
    const doc = realRead(DEPS)!.replace(
      `# Dependencies (v${VERSION})`,
      '# Dependencies (v0.5.9)',
    );
    const problems = problemsFor(withOverride(DEPS, doc));
    expect(problems.some((p) => p.includes('stale dependencies'))).toBe(true);
  });

  it('fails on a direct-dependency version drift in the third-party notices', () => {
    const doc = realRead(NOTICES)!.replace('@types/three | ^0.187.0', '@types/three | ^0.1.0');
    const problems = problemsFor(withOverride(NOTICES, doc));
    expect(problems.some((p) => p.includes('@types/three'))).toBe(true);
  });

  it('fails when the validation report claims terrain evidence is inherited unchanged', () => {
    const doc =
      realRead(VALREPORT)! +
      '\n\nThe terrain and contour correctness claims are **inherited unchanged** from v0.5.9.\n';
    const problems = problemsFor(withOverride(VALREPORT, doc));
    expect(problems.some((p) => p.includes('inherited unchanged'))).toBe(true);
  });

  it('fails when the dependency audit drops the canonical toolchain', () => {
    // The heading check caught a doc titled for the wrong release; this one
    // catches a doc titled correctly while recording a stale runtime.
    // Mutate the CANONICAL version read from the pin, not a literal: this test
    // hardcoded 22.17.1 and stopped exercising the check when .nvmrc moved on,
    // because the replace no longer touched the canonical row.
    const canonical = realRead('.nvmrc')!.trim();
    const doc = realRead(DEPS)!.split(canonical).join('26.0.0');
    const problems = problemsFor(withOverride(DEPS, doc));
    expect(problems.some((p) => p.includes('canonical Node'))).toBe(true);
  });

  it('fails when the shipped asset index drops a required asset', () => {
    const doc = realRead(RELEASE_ASSETS)!.replace(/sbom\.json/gi, 'REMOVED');
    const problems = problemsFor(withOverride(RELEASE_ASSETS, doc));
    expect(problems.some((p) => p.includes('sbom.json'))).toBe(true);
  });

  const SERVICE = 'src/app/LayerService.ts';

  it('fails when a truth doc says mounting is disabled while the flag is ON', () => {
    // The real docs and flag both state mounting is enabled; make one truth doc
    // contradict the shipped flag with a disabled claim. Read before the
    // deposit: afterwards the release docs describe their own release.
    const doc = realRead(KNOWN)! + '\n\nMulti-layer mounting is disabled in this build.\n';
    const problems = problemsFor(withCitation(NOT_DEPOSITED, [KNOWN, doc]));
    expect(problems.some((p) => p.includes('MULTI_LAYER_MOUNT_ENABLED = true'))).toBe(true);
  });

  it('fails when the mount flag is OFF while the docs say mounting is enabled', () => {
    // The real docs state mounting is enabled; flip only the shipped flag to
    // false to reproduce the inverse contradiction.
    const svc = realRead(SERVICE)!.replace(
      'MULTI_LAYER_MOUNT_ENABLED = true',
      'MULTI_LAYER_MOUNT_ENABLED = false',
    );
    const problems = problemsFor(withCitation(NOT_DEPOSITED, [SERVICE, svc]));
    expect(problems.some((p) => p.includes('MULTI_LAYER_MOUNT_ENABLED = false'))).toBe(true);
  });

  // The two phrases below are the wording v0.6.6 actually shipped with before
  // PR #438 corrected it, not invented examples. The rule guards the direction
  // a correction can be lost in: a release that lists what it added while a
  // surface still claims the application came forward untouched.
  describe('rule 6b — a blanket "unchanged" claim beside a populated Added list', () => {
    // The rule only fires beside a populated Added list. A fresh development
    // cut opens its changelog section empty, so the list is seeded here rather
    // than read off the tree, the same way the deposit states are built above.
    const SEEDED_CHANGELOG = realRead('CHANGELOG.md')!.replace(
      new RegExp(`^## \\[${VERSION.replaceAll('.', '\\.')}\\][^\\n]*`, 'm'),
      (heading) => `${heading}\n\n### Added\n\n- A seeded entry.\n\n### Changed\n\n- A seeded change.\n`,
    );
    const seeded = (path: string, text: string) =>
      (p: string): string | null => (p === 'CHANGELOG.md' ? SEEDED_CHANGELOG : p === path ? text : realRead(p));

    it('fails when the release notes claim the application came forward unchanged', () => {
      const doc = realRead(RELEASE_NOTES)! + '\n\nIt carries the v0.6.5 application forward unchanged.\n';
      const problems = problemsFor(seeded(RELEASE_NOTES, doc));
      expect(problems.some((p) => p.includes('application forward unchanged'))).toBe(true);
    });

    it('fails when the changelog claims the algorithms are inherited unchanged', () => {
      // Inject the blanket claim under every "### Changed" heading, so the
      // current release section carries it whether or not [Unreleased] also
      // has a Changed list above it; rule 6b scopes to the current version.
      const text = SEEDED_CHANGELOG.replaceAll(
        '### Changed\n',
        '### Changed\n\n- The terrain and measurement algorithms are inherited from v0.6.5 unchanged.\n',
      );
      const problems = problemsFor(withOverride('CHANGELOG.md', text));
      expect(problems.some((p) => p.includes('inherited from v0.6.5'))).toBe(true);
    });

    it('fails when the public release page carries the claim', () => {
      const doc = (realRead(DOCS_SITE) ?? '') + '\n\nThis is the v0.6.5 application, unchanged.\n';
      const problems = problemsFor(seeded(DOCS_SITE, doc));
      expect(problems.some((p) => p.includes(DOCS_SITE))).toBe(true);
    });

    it('leaves a scoped "unchanged" statement alone', () => {
      // "contour geometry is unchanged ... unless the mode is selected" is true
      // and must stay sayable, or the rule would push writers toward vaguer prose.
      const doc =
        realRead(RELEASE_NOTES)! +
        '\n\nContour geometry is unchanged for every existing purpose unless the mode is selected.\n';
      expect(problemsFor(withOverride(RELEASE_NOTES, doc))).toEqual([]);
    });
  });
});
