/**
 * tests/support/evidenceFiles.ts — write a committed evidence file, or prove
 * the committed one is what this run produces.
 *
 * The scientific suites (raster matrix, PDAL agreement, ground-filter truth
 * recall, classifier corpus) recompute their products and once wrote them over
 * the committed files on every run. A run then restored an edited or deleted
 * reference and passed, so the evidence could not be checked by its own
 * procedure. Verifying is the default: a missing file or a changed one is
 * reported, and nothing is written. Each suite's update command sets its write
 * variable and is the only way to regenerate.
 *
 * JSON is compared semantically: numbers within a relative epsilon far tighter
 * than any real change and far looser than a libm ulp difference on another
 * CPU, everything else exactly. Other files are compared line by line.
 *
 * Drift is collected rather than asserted, because the suites compute at
 * module scope where an `expect` would surface as a collection error naming no
 * test. Each suite asserts the list is empty inside a test.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const NUM_REL_EPS = 1e-9;
const NUM_ABS_EPS = 1e-12;

/** Deep equality where numbers are compared within a tolerance. */
export function sameValue(a: unknown, b: unknown, path: string, out: string[]): void {
  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return;
    const tol = Math.max(NUM_ABS_EPS, NUM_REL_EPS * Math.max(Math.abs(a), Math.abs(b)));
    if (!(Math.abs(a - b) <= tol)) out.push(`${path}: ${b} committed, ${a} produced`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) { out.push(`${path}: ${b.length} entries committed, ${a.length} produced`); return; }
    for (let i = 0; i < a.length; i++) sameValue(a[i], b[i], `${path}[${i}]`, out);
    return;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const ka = Object.keys(a as object).sort((x, y) => x.localeCompare(y));
    const kb = Object.keys(b as object).sort((x, y) => x.localeCompare(y));
    if (ka.join() !== kb.join()) { out.push(`${path}: key set differs`); return; }
    for (const k of ka) {
      sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, out);
    }
    return;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(b)} committed, ${JSON.stringify(a)} produced`);
}

export interface EvidenceFiles {
  /** In write mode write `content` to `path`; otherwise compare it with the committed file. */
  writeOrVerify(path: string, content: string, label: string): void;
  /** What is missing or differs from the committed files; empty when all match. */
  readonly drift: string[];
}

/**
 * The evidence files of one suite. `write` is that suite's write variable;
 * `updateCommand` is named in every drift message.
 */
export function evidenceFiles(opts: { readonly write: boolean; readonly updateCommand: string }): EvidenceFiles {
  const drift: string[] = [];
  const writeOrVerify = (path: string, content: string, label: string): void => {
    if (opts.write) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, content, 'utf8');
      return;
    }
    if (!existsSync(path)) {
      drift.push(`${label} is missing. Run \`${opts.updateCommand}\` to generate it, then commit it.`);
      return;
    }
    const committed = readFileSync(path, 'utf8');
    if (committed === content) return;

    if (label.endsWith('.json')) {
      const diffs: string[] = [];
      try {
        sameValue(JSON.parse(content), JSON.parse(committed), label, diffs);
      } catch {
        diffs.push(`${label}: committed file is not parseable JSON`);
      }
      // Byte-different but numerically equal is the platform case, not a change.
      if (diffs.length === 0) return;
      drift.push(...diffs.slice(0, 12));
      if (diffs.length > 12) drift.push(`${label}: ${diffs.length - 12} further differences`);
      drift.push(`${label}: if the change is intended, run \`${opts.updateCommand}\` and commit the diff.`);
      return;
    }

    // Line-oriented files. Name the lines, not the blob.
    const cl = committed.split('\n');
    const nl = content.split('\n');
    const changed: string[] = [];
    for (let i = 0; i < Math.max(cl.length, nl.length) && changed.length < 8; i++) {
      if (cl[i] !== nl[i]) changed.push(`line ${i + 1}`);
    }
    drift.push(
      `${label} differs from this run at ${changed.join(', ')}`
      + `. If the change is intended, run \`${opts.updateCommand}\` and commit the diff.`,
    );
  };
  return { writeOrVerify, drift };
}
