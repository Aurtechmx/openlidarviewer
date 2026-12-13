#!/usr/bin/env node
/**
 * verify-reference-reproducibility.mjs — re-run each committed reference command
 * and check the bytes still match.
 *
 * WHY THIS EXISTS. Two reproducibility failures happened on one machine within
 * an hour, and no gate noticed either. A Homebrew upgrade moved GDAL from 3.13.1
 * to 3.13.3 while the validation corpus cited 3.13.1 in about 390 places; and
 * PDAL began aborting in dyld because a transitive library had been upgraded
 * underneath it, leaving the primary oracle for several E4 claims silently
 * unusable. The cross-check tests did not fail, because they read committed
 * bytes rather than re-running the tool. That is the right design for a test,
 * and it means nothing at all was watching the tool.
 *
 * WHY THIS CHECKS BYTES AND NOT VERSIONS. The obvious guard compares the live
 * tool version against the recorded one. It was tried and rejected: GDAL 3.13.3
 * reproduces every committed gdaldem reference here byte for byte, so a version
 * guard would fail today over a drift that provably changes nothing. A gate that
 * cries wolf gets switched off. What matters is whether the reference is still
 * reproducible, so that is what is measured.
 *
 * WHAT A MISSING TOOL MEANS. In a development run a reference whose tool is not
 * installed is reported `skipped`. With --release (or OLV_GATE_MODE=release) it
 * is an error, because the release check has to run every reference in
 * EXPECTED_REFERENCES. In both modes a missing or unregistered fixture, a
 * command that cannot be parsed, and a run that executed nothing are errors.
 *
 * ANOTHER PLATFORM. GDAL's arithmetic differs in the last digits between
 * processors, so off the recorded platform a difference is measured instead:
 * grid, NoData and vector structure exactly, values within the documented
 * tolerances in lib/referenceCompare.mjs. The committed references stay.
 *
 * Usage: verify-reference-reproducibility.mjs [--release] [--dir <reference directory>]
 * Exit 0 = every reference that had to run reproduced; exit 1 otherwise.
 */

import { spawnSync } from 'node:child_process';
import { readdirSync, existsSync, readFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { compareReference, EXPECTED_REFERENCES } from './lib/referenceCompare.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const argvIn = process.argv.slice(2);
const dirFlag = argvIn.indexOf('--dir');
const REF_DIR = dirFlag >= 0 ? resolve(argvIn[dirFlag + 1]) : join(ROOT, 'tests/fixtures/reference');
const RELEASE = argvIn.includes('--release') || process.env.OLV_GATE_MODE === 'release';

const sha256 = (p) => createHash('sha256').update(readFileSync(p)).digest('hex');

/** Split a recorded command line into argv, honouring nothing exotic. */
function argvOf(line) {
  return line.trim().split(/\s+/).filter(Boolean);
}

/** The bytes of a file, or null when there is none. */
const textOf = (f) => (existsSync(f) ? readFileSync(f, 'utf8') : null);

/** Whether this host is the platform the reference was recorded on, where the bytes must match. */
function onRecordedPlatform(dir) {
  const f = join(dir, 'environment.json');
  if (!existsSync(f)) return true;
  const env = JSON.parse(readFileSync(f, 'utf8'));
  const os = /^(macos|darwin)/i.test(env.platform ?? '') ? 'darwin' : /^linux/i.test(env.platform ?? '') ? 'linux' : /^win/i.test(env.platform ?? '') ? 'win32' : null;
  const arch = { x86_64: 'x64', amd64: 'x64', aarch64: 'arm64' }[env.architecture] ?? env.architecture;
  if (!os || !arch) return true;
  return os === process.platform && arch === process.arch;
}

const results = [];
const present = existsSync(REF_DIR) ? readdirSync(REF_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
for (const name of present) {
  if (!(name in EXPECTED_REFERENCES)) results.push({ name, status: 'unregistered', detail: 'not in EXPECTED_REFERENCES' });
}
for (const [name, { tool: expectedTool, output: out }] of Object.entries(EXPECTED_REFERENCES)) {
  const dir = join(REF_DIR, name);
  const missing = ['command.txt', out, 'environment.json'].filter((f) => !existsSync(join(dir, f)));
  if (missing.length) { results.push({ name, status: 'missing', detail: `no ${missing.join(', ')}` }); continue; }

  const lines = readFileSync(join(dir, 'command.txt'), 'utf8').split('\n').filter((l) => l.trim() !== '');
  const argv = lines.length === 1 ? argvOf(lines[0]) : [];
  const tool = argv[0];
  if (tool !== expectedTool) { results.push({ name, status: 'unparsed', detail: lines.length === 1 ? `the command runs ${tool}, not ${expectedTool}` : `${lines.length} command lines` }); continue; }
  if (argv.filter((a) => a === out).length !== 1) { results.push({ name, status: 'unparsed', detail: `output ${out} not in command` }); continue; }
  const where = spawnSync('/usr/bin/which', [tool], { encoding: 'utf8' });
  if (where.status !== 0) { results.push({ name, status: RELEASE ? 'no-tool' : 'skipped', detail: `${tool} not installed` }); continue; }

  const tmp = mkdtempSync(join(tmpdir(), 'olv-refcheck-'));
  try {
    const outIdx = argv.indexOf(out);
    const rerunArgv = argv.slice(1);
    rerunArgv[outIdx - 1] = join(tmp, out);
    const r = spawnSync(tool, rerunArgv, { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) {
      results.push({ name, status: 'tool-failed', detail: (r.stderr || '').trim().split('\n')[0] || `exit ${r.status}` });
      continue;
    }
    const produced = join(tmp, out);
    if (!existsSync(produced)) { results.push({ name, status: 'tool-failed', detail: 'no output written' }); continue; }
    // The CRS of an ASCII grid travels beside it.
    const prj = (p) => textOf(p.replace(/\.asc$/, '.prj'));
    if (out.endsWith('.asc') && prj(produced) !== prj(join(dir, out))) { results.push({ name, status: 'drifted', detail: 'the CRS differs' }); continue; }
    const same = sha256(produced) === sha256(join(dir, out));
    if (same) results.push({ name, status: 'reproduced', detail: out });
    else if (onRecordedPlatform(dir)) results.push({ name, status: 'drifted', detail: `${out} differs` });
    else {
      const c = compareReference(name, readFileSync(join(dir, out), 'utf8'), readFileSync(produced, 'utf8'));
      results.push(c.ok
        ? { name, status: 'equivalent', detail: `${out} within tolerance, largest difference ${c.max}` }
        : { name, status: 'drifted', detail: `${out}: ${c.reason}` });
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const drifted = results.filter((r) => r.status === 'drifted');
const failed = results.filter((r) => r.status === 'tool-failed');
const incomplete = results.filter((r) => ['missing', 'unregistered', 'unparsed', 'no-tool'].includes(r.status));
const ran = results.filter((r) => r.status === 'reproduced' || r.status === 'equivalent');
for (const r of results) {
  const mark = r.status === 'reproduced' || r.status === 'equivalent' ? 'ok' : r.status === 'skipped' ? '--' : '!!';
  console.log(`  ${mark} ${r.name.padEnd(12)} ${r.status.padEnd(12)} ${r.detail}`);
}
if (drifted.length || failed.length || incomplete.length || ran.length === 0) {
  console.error('\nverify:reference-reproducibility FAILED');
  for (const r of drifted) {
    console.error(`  • ${r.name}: the committed reference no longer reproduces. The tool that`);
    console.error(`    generated it has changed behaviour. Do not regenerate the fixture to make`);
    console.error(`    this pass: record which tool version produced which bytes, and decide`);
    console.error(`    whether the claim resting on it still holds.`);
  }
  for (const r of failed) {
    console.error(`  • ${r.name}: the tool is installed but failed to run (${r.detail}).`);
    console.error(`    An oracle that cannot execute is not an oracle. Fix the install.`);
  }
  for (const r of incomplete) console.error(`  • ${r.name}: ${r.status}, ${r.detail}.`);
  if (ran.length === 0) console.error('  • no reference was rerun, so nothing was checked.');
  process.exit(1);
}
const n = results.filter((r) => r.status === 'reproduced').length;
const s = results.filter((r) => r.status === 'skipped').length;
const e = results.filter((r) => r.status === 'equivalent').length;
console.log(`\nverify:reference-reproducibility OK — ${n} reference(s) reproduced, ${e} within tolerance on this platform, ${s} skipped for an absent tool.`);
