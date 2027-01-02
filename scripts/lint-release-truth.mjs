#!/usr/bin/env node
/**
 * lint-release-truth.mjs
 *
 * Catches a class of drift where the public
 * TRUTH surfaces contradicting the machine-readable state they describe. None of
 * these break a build, and `lint:release-sync` / `lint:evidence` did not see
 * them, so they shipped:
 *   - an alpha.3 limitations doc still quoting alpha.2 monolith line counts;
 *   - "nothing is E4" / "every reference slot is pending" wording while the
 *     registry has one E4 claim and one supplied reference slot;
 *   - a dependency-audit doc still headed with the previous release;
 *   - a direct-dependency version in docs/project/THIRD_PARTY_NOTICES.md that disagreed with
 *     package.json;
 *   - validation prose claiming ALL terrain evidence is inherited unchanged;
 *   - a release checklist missing required release-asset entries.
 *
 * Expected values are DERIVED from authoritative machine files
 * (package.json, monolith-size-baseline.json, src/validation/crossCheck.ts, the
 * claim register). The scan is scoped to the CURRENT release's truth documents
 * only — historical alpha.1/alpha.2/v0.5.9 files are allowed to state their own
 * facts and are never scanned here.
 *
 * The rule logic is a pure function of a `read(path)` accessor so
 * tests/releaseTruthLint.test.ts can prove each stale phrase fails without
 * touching the real tree. `read(path)` returns the file text, or null if absent.
 *
 * Usage: `node scripts/lint-release-truth.mjs` (also `npm run lint:release-truth`,
 * wired into `test:release:execute`).
 */

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { isCliEntry } from './lib/isCliEntry.mjs';

/** The CITATION.cff description line a deposited version carries, verbatim. */
export function versionDoiDescription(version) {
  return `description: "Version DOI for the archived v${version} release"`;
}

/**
 * True when CITATION.cff lists a version DOI for `version`: the release was
 * deposited, so its release documents are published and describe that release
 * rather than the working tree, which keeps moving under the same version
 * until the next bump.
 */
export function isPublishedRelease(citationText, version) {
  if (citationText == null) return false;
  return citationText.includes(versionDoiDescription(version));
}

/**
 * Collect every truth-drift problem. `read(relPath)` returns the file's text or
 * null when it does not exist. Returns an array of human-readable problem
 * strings (empty when the tree is clean).
 */
export function collectReleaseTruthProblems(read) {
  const problems = [];
  const pkgText = read('package.json');
  if (pkgText == null) return { problems: ['package.json is missing.'], version: null, currentPre: null, e4Claims: 0, suppliedSlots: 0, published: false };
  const pkg = JSON.parse(pkgText);
  const version = pkg.version;

  const alphaMatch = version.match(/-(alpha|beta|rc)\.(\d+)/);
  const currentPre = alphaMatch ? `${alphaMatch[1]}.${alphaMatch[2]}` : null;

  const KNOWN = `docs/releases/KNOWN_LIMITATIONS_v${version}.md`;
  const VALREPORT = `docs/releases/VALIDATION_REPORT_v${version}.md`;
  const RELEASE_NOTES = `docs/releases/RELEASE_NOTES_v${version}.md`;
  const ARCHMAP = 'docs/architecture/architecture-map.md';
  const CLAIMS = 'docs/validation/claim-register.yaml';
  const EVTEST = 'tests/evidenceRegistry.test.ts';
  const DEPS = 'docs/project/DEPENDENCIES.md';
  const NOTICES = 'docs/project/THIRD_PARTY_NOTICES.md';
  const RELEASE_ASSETS = 'docs/release/RELEASE_ASSETS.md';

  // ── 1. Monolith line counts, derived from the ratchet baseline ────────────
  // A limitations doc describes the tree at its release. Once that release is
  // deposited (CITATION.cff carries its version DOI) the doc is published and
  // stays as shipped; the tree keeps moving under the same package version
  // until the next bump, so the doc's counts are no longer compared to it.
  // The architecture map is a living document and is always compared.
  const published = isPublishedRelease(read('CITATION.cff'), version);
  const baseText = read('docs/validation/monolith-size-baseline.json');
  if (baseText == null) {
    problems.push('docs/validation/monolith-size-baseline.json is missing — cannot check monolith counts.');
  } else {
    let base = null;
    try { base = JSON.parse(baseText); } catch (err) {
      problems.push(`docs/validation/monolith-size-baseline.json is not valid JSON; it may hold an unresolved merge conflict. ${err.message}`);
    }
    if (base) {
      const withSep = (n) => n.toLocaleString('en-US'); // 7521 -> "7,521"
      const expected = new Set(Object.values(base.files).map((f) => withSep(f.lines)));
      const expectedList = [...expected].join(', ');
      for (const doc of published ? [ARCHMAP] : [KNOWN, ARCHMAP]) {
        const text = read(doc);
        if (text == null) {
          problems.push(`${doc} is missing — cannot check monolith counts.`);
          continue;
        }
        for (const m of text.matchAll(/\b7,\d{3}\b/g)) {
          if (!expected.has(m[0])) {
            problems.push(
              `${doc} states monolith count "${m[0]}", but the ratchet baseline ` +
                `(docs/validation/monolith-size-baseline.json) says ${expectedList}. ` +
                `Update the doc to the current line counts.`,
            );
          }
        }
        for (const f of Object.values(base.files)) {
          if (!text.includes(withSep(f.lines))) {
            problems.push(`${doc} never states the current count ${withSep(f.lines)} for a monolith.`);
          }
        }
      }
    }
  }

  // ── 1b. Links on the release page ──────────────────────────────────────────
  // The notes of a stable version are the text of its GitHub release page,
  // where a link relative to docs/releases/ leads nowhere.
  if (!currentPre) {
    for (const m of (read(RELEASE_NOTES) ?? '').matchAll(/\]\((?!https?:\/\/|#|mailto:)([^)\s]+)\)/g)) {
      problems.push(`${RELEASE_NOTES} links to "${m[1]}"; the release page needs the full address at the v${version} tag.`);
    }
  }

  // ── 2. Present-tense prior-release identifiers in current truth docs ───────
  // Runs for STABLE versions too: a stable doc saying "DISABLED in alpha.3"
  // is a present-tense claim about a superseded release — the exact blind
  // spot the v0.6.0 promotion exposed (rule was gated on currentPre, so it
  // switched itself off at the release that needed it most).
  {
    const say = currentPre ?? `v${version}`;
    for (const doc of [KNOWN, VALREPORT]) {
      const text = read(doc);
      if (text == null) continue;
      for (const m of text.matchAll(/DISABLED in (alpha|beta|rc)\.(\d+)/g)) {
        const pre = `${m[1]}.${m[2]}`;
        if (pre !== currentPre) {
          problems.push(
            `${doc} says "DISABLED in ${pre}" — this is a present-tense claim about ` +
              `the current release, which is ${say}. Say "${say}".`,
          );
        }
      }
    }
  }

  // ── 3. "nothing is E4" wording vs the actual registry ─────────────────────
  let suppliedSlots = 0;
  const cc = read('src/validation/crossCheck.ts');
  if (cc == null) problems.push('src/validation/crossCheck.ts unreadable — cannot verify E4 wording.');
  else suppliedSlots = (cc.match(/status:\s*'supplied'/g) || []).length;

  let e4Claims = 0;
  const reg = read(CLAIMS);
  if (reg == null) problems.push(`${CLAIMS} unreadable — cannot verify E4 wording.`);
  else e4Claims = (reg.match(/currentEvidence:\s*E4_/g) || []).length;

  const STALE_E4 = /nothing (?:here )?is E4|no claim (?:reaches|is at) E4|every reference slot is pending|all reference slots are pending/i;
  if (suppliedSlots >= 1 || e4Claims >= 1) {
    for (const doc of [CLAIMS, EVTEST, VALREPORT, KNOWN]) {
      const text = read(doc);
      if (text == null) continue;
      const m = STALE_E4.exec(text);
      if (m) {
        problems.push(
          `${doc} says "${m[0]}", but the registry has ${e4Claims} E4 claim(s) and ` +
            `${suppliedSlots} supplied reference slot(s) (src/validation/crossCheck.ts). ` +
            `Correct the wording.`,
        );
      }
    }
  }

  // ── 3b. "promotes no grade" wording vs this cycle's actual promotions ─────
  // A release whose VALIDATION_REPORT states promotions this cycle must not also
  // carry "promotes no grade" in any of its truth docs. This is the exact
  // contradiction v0.6.7 shipped: REPRODUCIBILITY said "v0.6.7 promotes no
  // grade" (scoped to the inherited snapshot, but read as a global claim) while
  // the validation report promoted five claims to E4. No prior gate caught it.
  {
    const REPRO = `docs/releases/REPRODUCIBILITY_v${version}.md`;
    const valText = read(VALREPORT) ?? '';
    const promotedThisCycle =
      /reach(?:es)? [^.]*E4[^.]* this cycle|promotes? \w+ evidence claim|to seventeen products at E4|from twelve to seventeen/i.test(
        valText,
      );
    if (promotedThisCycle) {
      const NO_GRADE = /promotes? no (?:new )?grade/i;
      for (const doc of [REPRO, KNOWN, RELEASE_NOTES]) {
        const text = read(doc);
        if (text == null) continue;
        const m = NO_GRADE.exec(text);
        if (m) {
          problems.push(
            `${doc} says "${m[0]}", but VALIDATION_REPORT_v${version}.md states this cycle promoted ` +
              `claims. Scope or remove the "no grade" wording so the release docs do not contradict.`,
          );
        }
      }
    }
  }

  // ── 4. Dependencies doc names the current release ─────────────────────
  {
    const text = read(DEPS);
    if (text == null) problems.push(`${DEPS} is missing.`);
    else {
      const h = text.match(/^#\s*Dependencies\s*(?:[—-]\s*|\()v([0-9][0-9A-Za-z.\-]*)/m);
      if (!h) problems.push(`${DEPS} has no "# Dependencies (vX.Y.Z)" heading to check.`);
      else if (h[1] !== version) {
        problems.push(`${DEPS} is headed "v${h[1]}", expected v${version} — it is a stale dependencies record.`);
      }
    }
  }

  // ── 4b. Dependency audit names the canonical toolchain, not a stale one ──
  // The heading check above catches a document still titled for the previous
  // release. It does not catch one titled correctly while recording the wrong
  // runtime. Derive the expected strings from .nvmrc and the
  // packageManager pin so this check moves when the pins move.
  {
    const text = read(DEPS);
    if (text != null) {
      const nvmrc = (read('.nvmrc') ?? '').trim();
      if (/^\d+\.\d+\.\d+$/.test(nvmrc) && !text.includes(nvmrc)) {
        problems.push(`${DEPS} never names the canonical Node ${nvmrc} (.nvmrc).`);
      }
      const pmNpm = String(pkg.packageManager ?? '').split('@')[1];
      if (pmNpm && !text.includes(pmNpm)) {
        problems.push(`${DEPS} never names the canonical npm ${pmNpm} (package.json packageManager).`);
      }
      const lockText = read('package-lock.json');
      if (lockText) {
        const lockfileVersion = JSON.parse(lockText).lockfileVersion;
        const row = new RegExp(`lockfileVersion[^\n]*\\b${lockfileVersion}\\b`);
        if (!row.test(text)) {
          problems.push(`${DEPS} does not state lockfileVersion ${lockfileVersion} from package-lock.json.`);
        }
      }
    }
  }

  // ── 5. THIRD_PARTY_NOTICES direct-dep rows agree with the manifest ────────
  {
    const text = read(NOTICES);
    const declared = { ...pkg.dependencies, ...pkg.devDependencies };
    if (text == null) problems.push(`${NOTICES} is missing.`);
    else {
      const listed = new Map();
      for (const line of text.split('\n')) {
        const m = line.match(/^\|\s*([@A-Za-z0-9/._-]+)\s*\|\s*([~^]?[0-9][0-9A-Za-z.\-]*)\s*\|/);
        if (m && declared[m[1]]) listed.set(m[1], m[2]);
      }
      for (const [name, range] of Object.entries(declared)) {
        if (!listed.has(name)) {
          problems.push(`${NOTICES} is missing a row for direct dependency "${name}" (declared ${range}).`);
        } else if (listed.get(name) !== range) {
          problems.push(
            `${NOTICES} lists "${name}" declared range ${listed.get(name)}, but package.json declares ${range}.`,
          );
        }
      }
    }
  }

  // ── 6. Validation report does not claim ALL terrain evidence is unchanged ──
  {
    const text = read(VALREPORT);
    if (text != null) {
      const overclaim = /terrain and contour (?:correctness )?claims are\s*(?:\*\*)?inherited unchanged/i;
      if (overclaim.test(text)) {
        problems.push(
          `${VALREPORT} says the terrain and contour claims are "inherited unchanged" — ` +
            `alpha.3 changed the evidence state of SLOPE-RASTER (E3->E4). Distinguish ` +
            `inherited ALGORITHMS from the new E4 evidence.`,
        );
      }
    }
  }

  // ── 6b. No blanket "carried forward unchanged" claim while the release adds ─
  // The three public surfaces each carry their own copy of this claim and drift
  // apart. Scoped statements ("contour geometry is unchanged unless the mode is
  // selected", "Unchanged from vX" under Compatibility) are true and are
  // deliberately not matched; only claims whose subject is the whole
  // application or its algorithms are.
  //
  // Scope, stated plainly: this compares a release's prose against its own
  // Added list. It cannot see a feature that merged and was never written down
  // anywhere, which is how v0.6.6 first drifted. That needs release history,
  // which an extracted archive does not carry.
  {
    const BLANKET = [
      /carries the v[\d.]+ application forward unchanged/i,
      /(?:terrain and measurement )?algorithms are inherited from v[\d.]+,? unchanged/i,
      /is the v[\d.]+ application,? unchanged/i,
    ];
    const changelog = read('CHANGELOG.md') ?? '';
    const section = changelog.split(`## [${version}]`)[1]?.split('\n## [')[0] ?? '';
    const added = section.split('### Added')[1]?.split('\n### ')[0] ?? '';
    const addedCount = (added.match(/^- /gm) ?? []).length;
    if (addedCount > 0) {
      for (const doc of [RELEASE_NOTES, `docs-site/releases/v${version}.md`, 'CHANGELOG.md']) {
        const text = doc === 'CHANGELOG.md' ? section : read(doc);
        if (text == null) continue;
        for (const re of BLANKET) {
          const hit = re.exec(text);
          if (!hit) continue;
          problems.push(
            `${doc} says "${hit[0]}" while CHANGELOG.md lists ${addedCount} addition(s) ` +
              `under v${version}. Say what changed, or scope the claim to the part that ` +
              `genuinely did not.`,
          );
        }
      }
    }
  }

  // ── 7. The shipped asset index documents the full asset set ───────────────
  // The public, shipped index of what a release attaches is
  // docs/release/RELEASE_ASSETS.md. Assert the asset set there, so this lint
  // passes from inside the extracted archive too.
  {
    const text = read(RELEASE_ASSETS);
    if (text == null) problems.push(`${RELEASE_ASSETS} is missing.`);
    else {
      const required = [
        ['source ZIP', /source[- ][^\n]*\.zip/i],
        ['deploy ZIP', /deploy[- ][^\n]*\.zip/i],
        ['sbom.json', /sbom\.json/i],
        ['release manifest', /release[- ]manifest/i],
        ['SHA256SUMS', /SHA256SUMS/],
        ['gate.log', /gate\.log/],
        ['gate.log.sha256', /gate\.log\.sha256/],
        ['test-evidence.json', /test-evidence\.json/],
        ['release notes', /RELEASE_NOTES/],
      ];
      for (const [label, re] of required) {
        if (!re.test(text)) problems.push(`${RELEASE_ASSETS} does not document the "${label}" release asset.`);
      }
    }
  }

  // ── 8. The shipped mount flag agrees with the current truth docs ──────────
  // PR #238 flipped MULTI_LAYER_MOUNT_ENABLED on AFTER v0.6.3 tagged, while all
  // three truth docs still say multi-layer mounting is disabled — a live
  // contradiction the mount wording above never saw, because rule 2 only
  // matched alpha/beta/rc phrasing. Assert the shipped flag and the docs
  // describe the same state, in both directions.
  {
    const svc = read('src/app/LayerService.ts');
    if (svc == null) {
      problems.push('src/app/LayerService.ts unreadable — cannot verify the mount flag.');
    } else {
      const flagMatch = svc.match(/export const MULTI_LAYER_MOUNT_ENABLED\s*=\s*(true|false)\s*;/);
      if (!flagMatch) {
        problems.push('src/app/LayerService.ts has no "export const MULTI_LAYER_MOUNT_ENABLED = true|false;" declaration to check.');
      } else {
        const mountEnabled = flagMatch[1] === 'true';
        // A doc asserting mounting is OFF. Bounded by sentence/line so the span
        // stays within one claim.
        const MOUNT_DISABLED_CLAIM =
          /(?:multi-layer mount\w*|mounting)[^.\n]*\b(?:disabled|remains disabled)\b|MULTI_LAYER_MOUNT_ENABLED\s*=\s*false/i;
        // A doc asserting mounting is ON. Requires "is" so "Turning mounting on
        // waits …" and "mounting is off" do not read as an enabled claim.
        const MOUNT_ENABLED_CLAIM =
          /(?:multi-layer mount\w*|mounting)\s+is(?:\s+now)?\s+(?:enabled|on)\b|MULTI_LAYER_MOUNT_ENABLED\s*=\s*true/i;
        // Published release documents are exempt for the same reason rule 1
        // exempts the limitations doc: they state the flag as it shipped at
        // their release, and the flag can move afterwards under the same
        // package version. Before the deposit all three are still drafts and
        // must agree with the code.
        for (const doc of published ? [] : [KNOWN, VALREPORT, RELEASE_NOTES]) {
          const text = read(doc);
          if (text == null) continue;
          if (mountEnabled) {
            const m = MOUNT_DISABLED_CLAIM.exec(text);
            if (m) {
              problems.push(
                `${doc} says "${m[0]}", but src/app/LayerService.ts ships ` +
                  `MULTI_LAYER_MOUNT_ENABLED = true. Re-disable the flag or correct the doc.`,
              );
            }
          } else {
            const m = MOUNT_ENABLED_CLAIM.exec(text);
            if (m) {
              problems.push(
                `${doc} says "${m[0]}", but src/app/LayerService.ts ships ` +
                  `MULTI_LAYER_MOUNT_ENABLED = false. Enable the flag or correct the doc.`,
              );
            }
          }
        }
      }
    }
  }

  return { problems, version, currentPre, e4Claims, suppliedSlots, published };
}

// ── CLI ─────────────────────────────────────────────────────────────────────
function isMain() {
  return isCliEntry(import.meta.url);
}

if (isMain()) {
  const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (p) => (existsSync(resolve(ROOT, p)) ? readFileSync(resolve(ROOT, p), 'utf8') : null);
  const { problems, version, currentPre, e4Claims, suppliedSlots, published } = collectReleaseTruthProblems(read);

  if (problems.length === 0) {
    console.log(
      `lint:release-truth OK — monolith counts${published ? ' (limitations doc published, map only)' : ''}, ${currentPre ?? 'release'} identifiers, ` +
        `E4 wording (${e4Claims} E4 / ${suppliedSlots} supplied), dependency audit, ` +
        `THIRD_PARTY versions, validation wording, and the checklist asset set all agree ` +
        `with the machine state for v${version}.`,
    );
    process.exit(0);
  }

  console.error('lint:release-truth FAILED');
  console.error('');
  console.error(`Public truth documents contradict the machine state (v${version}):`);
  for (const p of problems) console.error(`  • ${p}`);
  console.error('');
  process.exit(1);
}
