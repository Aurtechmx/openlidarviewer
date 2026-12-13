/**
 * reproducibilityCommands.test.ts — the reproduction instructions name commands
 * that exist, and describe the gate scripts/gate.sh actually runs.
 *
 * REPRODUCIBILITY_v0.6.8.md told a reader to run `npm run gate` for "the whole
 * battery". `scripts/gate.sh` defaults to OLV_GATE_MODE=development, which runs
 * the static gate and nothing else: no e2e, no docs build, no production audit,
 * no fixture checksums, no coverage. The published coverage and e2e figures come
 * from release mode, which only .github/workflows/release.yml selected. The same
 * document was already inconsistent about it: one row said "a blocking stage of
 * the release-mode gate" while the instructions above it never mentioned that a
 * mode existed.
 *
 * Nothing checked the prose against the script, so this does. It reads the
 * stages out of gate.sh rather than restating them, so the check cannot go stale
 * on its own.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '..');
const read = (p: string): string => readFileSync(resolve(ROOT, p), 'utf8');

/**
 * The documents that tell a reader what to run to reproduce a published figure.
 *
 * REPRODUCIBILITY.md and ARTIFACT_EVALUATION.md were outside this list and both
 * drifted: each named `npm run test:release` as the authoritative gate, which is
 * the static stage and prints no verdict line. A guard that covers two of the
 * four documents a reviewer actually opens is a guard with a hole in it.
 */
const DOCS = [
  'docs/releases/archive/REPRODUCIBILITY_v0.6.8.md',
  'docs/governance/REVIEWER_QUICKSTART.md',
  'docs/governance/REPRODUCIBILITY.md',
  'docs/governance/ARTIFACT_EVALUATION.md',
] as const;

const GATE_SH = 'scripts/gate.sh';

/** The gate's default mode, read from the script's own parameter expansion. */
function defaultMode(gate: string): string {
  const m = /MODE="\$\{OLV_GATE_MODE:-(\w+)\}"/.exec(gate);
  expect(m, `${GATE_SH} no longer sets MODE from OLV_GATE_MODE`).not.toBeNull();
  return (m as RegExpExecArray)[1];
}

/**
 * Stage names, split by whether the mode gate guards them. Everything after
 * `if [[ "$MODE" = "release" ]]` runs only in release mode.
 */
function stages(gate: string): { always: string[]; releaseOnly: string[] } {
  const split = gate.indexOf('if [[ "$MODE" = "release" ]]');
  expect(split, `${GATE_SH} no longer branches on the release mode`).toBeGreaterThan(0);
  const names = (text: string): string[] =>
    [...text.matchAll(/^\s*run_stage\s+(\w+)/gm)].map((m) => m[1]);
  return { always: names(gate.slice(0, split)), releaseOnly: names(gate.slice(split)) };
}

describe('the reproduction instructions match the gate script', () => {
  const gate = read(GATE_SH);

  it('names the mode the gate actually defaults to', () => {
    const mode = defaultMode(gate);
    const doc = read(DOCS[0]);
    expect(doc, `the doc does not say that "${mode}" is the default mode`)
      .toMatch(new RegExp(`${mode}[^\\n]*\\bdefault\\b|\\bdefault\\b[^\\n]*${mode}`, 'i'));
    // And it must not present the default as running everything, which is the
    // claim that was false: the default runs one stage of six.
    expect(doc).toContain('OLV_GATE_MODE=release npm run gate');
  });

  it('lists every stage that only release mode runs', () => {
    const { always, releaseOnly } = stages(gate);
    expect(always.length, 'no unconditional gate stage found').toBeGreaterThan(0);
    expect(releaseOnly.length, 'no release-only gate stage found').toBeGreaterThan(0);
    const doc = read(DOCS[0]).toLowerCase();
    // The stage names are camelCase in the script and prose in the document, so
    // match on the distinguishing word rather than the identifier.
    const word: Record<string, string> = {
      e2e: 'e2e',
      docsBuild: 'documentation build',
      productionAudit: 'production audit',
      fixtureChecksums: 'fixture checksum',
      coverage: 'coverage',
      mutation: 'mutation',
    };
    for (const stage of releaseOnly) {
      const needle = word[stage];
      expect(needle, `gate.sh gained a release-only stage "${stage}" with no known wording`)
        .toBeDefined();
      expect(doc, `the doc never mentions the release-only stage "${stage}"`)
        .toContain(needle);
    }
  });

  it('does not credit a non-gate command with the GATE EXIT line', () => {
    // Only gate.sh writes it. The verification table used to point at
    // `npm run test:release`, which is the static stage the gate runs first and
    // prints no such line.
    expect(gate).toContain('echo "GATE EXIT: ${OVERALL}"');
    for (const path of DOCS) {
      for (const line of read(path).split('\n')) {
        if (!line.includes('GATE EXIT')) continue;
        // A line that DENIES a command prints it is the correction, not the defect.
        if (/\bno\b[^.]*GATE EXIT|not a gate run|prints none/i.test(line)) continue;
        const claimsAScript = /`npm run ([\w:]+)`/.exec(line);
        if (claimsAScript === null) continue;
        expect(claimsAScript[1], `${path} credits "npm run ${claimsAScript[1]}" with the GATE EXIT line`)
          .toBe('gate');
      }
    }
  });

  it('calls only the gate command the gate', () => {
    // The GATE EXIT check above fires only on lines mentioning that line, so
    // "The authoritative deterministic gate is `npm run test:release`" sailed
    // past it. Both constructions are matched here, and both must name `gate`:
    //   "<the ... gate> is `npm run X`"   and   "`npm run X` runs the ... gate"
    // Adjacency matters. A sentence may mention a command and the gate without
    // equating them ("a clone stops partway into `npm run test:e2e` or the full
    // release gate"), and that is not a defect.
    const NAMES_IT =
      /(?:authoritative[\w -]*gate|the (?:whole|full|entire|complete) (?:release )?gate)[^.`]{0,24}\bis\b[^.`]{0,24}`(?:[A-Z_]+=\S+ )?npm run ([\w:]+)`/i;
    const RUNS_IT =
      /`(?:[A-Z_]+=\S+ )?npm run ([\w:]+)`[^.`]{0,40}\bruns\b[^.`]{0,40}(?:authoritative[\w -]*gate|the (?:whole|full|entire|complete) (?:release )?gate)/i;
    for (const path of DOCS) {
      for (const line of read(path).split('\n')) {
        for (const re of [NAMES_IT, RUNS_IT]) {
          const named = re.exec(line);
          if (named === null) continue;
          expect(named[1], `${path} calls "npm run ${named[1]}" the authoritative gate; only "gate" runs every stage`)
            .toBe('gate');
        }
      }
    }
  });

  it('reads the verdict from the exit status, not the GATE EXIT line', () => {
    // gate.sh prints GATE EXIT before the release-mode dirty-tree refusal and
    // the evidence step, both of which can still exit 1.
    const exitAt = gate.indexOf('echo "GATE EXIT: ${OVERALL}"');
    expect(exitAt).toBeGreaterThan(0);
    expect(gate.indexOf('collect-evidence.mjs', exitAt), 'the evidence step no longer runs after GATE EXIT').toBeGreaterThan(exitAt);
    const version = (JSON.parse(read('package.json')) as { version: string }).version;
    const paths = [...DOCS.slice(1), 'docs/architecture/architecture-map.md', `docs/releases/REPRODUCIBILITY_v${version}.md`];
    const BANNER_IS_VERDICT = /verdict (?:from|is) (?:its |the )?`?GATE EXIT|GATE EXIT[^.]*only trustworthy/i;
    for (const path of paths) {
      const text = read(path).replace(/\s*\n\s*/g, ' ');
      expect(BANNER_IS_VERDICT.exec(text)?.[0], `${path} reads the verdict from the GATE EXIT line`).toBeUndefined();
    }
    expect(read('docs/governance/REPRODUCIBILITY.md')).toMatch(/verdict is (?:its|the command's) exit status/);
  });

  it('labels every non-gate command in the REPRODUCIBILITY table that mentions the gate as a stage of it', () => {
    const rows = read('docs/governance/REPRODUCIBILITY.md').split('\n').filter((l) => /^\|[^|]+\|[^|]+\|\s*$/.test(l));
    expect(rows.length).toBeGreaterThan(2);
    let gateRow = false;
    for (const row of rows) {
      const [purpose, command] = row.split('|').slice(1, 3).map((c) => c.trim());
      if (command.includes('OLV_GATE_MODE=release npm run gate')) gateRow = true;
      const named = /`(?:[A-Z_]+=\S+ )?npm run ([\w:]+)`/.exec(command);
      if (named === null || named[1] === 'gate' || !/\bgate\b/i.test(purpose)) continue;
      expect(purpose, `REPRODUCIBILITY.md labels "npm run ${named[1]}" as a gate`).toMatch(/static stage/i);
    }
    expect(gateRow, 'the command table has no row for OLV_GATE_MODE=release npm run gate').toBe(true);
  });

  it('names only npm scripts that exist', () => {
    const scripts = (JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts;
    for (const path of DOCS) {
      const named = new Set(
        [...read(path).matchAll(/npm run ([A-Za-z0-9:_.-]+)/g)]
          .map((m) => m[1].replace(/[.,]+$/, '')),
      );
      for (const name of named) {
        expect(scripts, `${path} tells a reader to run "npm run ${name}", which package.json does not define`)
          .toHaveProperty(name);
      }
    }
  });
});
