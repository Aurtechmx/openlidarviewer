#!/usr/bin/env node
/**
 * acquire-dataset.mjs — fetch an `acquired` dataset and check it is the bytes
 * the register names.
 *
 * `storage: acquired` means the bytes live outside this repository and the
 * record carries the hash they must match. Until now nothing could perform that
 * match: the verifier confirms an acquired record does not need a local file,
 * which is a check about the record, not about the data. So the hash was a
 * promise with no way to collect on it, and a study citing the dataset had no
 * route from the id to the bytes.
 *
 * This closes that. It reads the register, fetches `sourceUrl`, and compares
 * length and sha256 against `sourceBytes` and `sourceSha256`. A mismatch is a
 * failure and says which field disagreed, because "the file moved" and "the
 * file changed" need different responses.
 *
 * Deliberately NOT in the release gate. It reaches the network, and a gate that
 * depends on someone else's bucket fails for reasons that have nothing to do
 * with this repository. Run it when adding a record, and when a study is about
 * to cite one.
 *
 *   node scripts/acquire-dataset.mjs                    # every acquired record
 *   node scripts/acquire-dataset.mjs OLV-DS-019-...     # one record
 *   node scripts/acquire-dataset.mjs --out ./downloads  # keep what passed the check
 *   node scripts/acquire-dataset.mjs OLV-DS-046-... --file ./quick_pc.laz
 *                                                       # check a file fetched by hand
 *
 * Only a record whose `sourceUrlKind` is `file` is fetched. A `page` record
 * names a landing page or collection, not the bytes, so it is listed and not
 * fetched; get the file from the page and check it with `--file`.
 *
 * With `--out`, a file is streamed to a temporary file beside its final name
 * and renamed into place only after its length and SHA-256 match. A file that
 * fails is deleted, and a copy verified earlier stays as it was.
 *
 * EXAMPLE- records are skipped. They document the required shape with an
 * invented host, so fetching them is expected to fail and that failure would
 * say nothing.
 */

import { readFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname, basename, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

import { fetchAndCheck, hashLocalFile } from './lib/acquireFile.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REGISTER = resolve(ROOT, 'validation/datasets/dataset-register.yaml');

const args = process.argv.slice(2);
// An option's value index is -1 when the option is absent; an unguarded
// `i !== idx + 1` would then drop argv[0], so a mistyped id was silently read
// as "no filter" and the run passed over every record instead of failing.
const valueIdx = (name) => { const i = args.indexOf(name); return i === -1 ? -1 : i + 1; };
const outValueIdx = valueIdx('--out');
const fileValueIdx = valueIdx('--file');
const outDir = outValueIdx === -1 ? null : args[outValueIdx];
const localFile = fileValueIdx === -1 ? null : args[fileValueIdx];
const wanted = args.filter((a, i) => !a.startsWith('--') && i !== outValueIdx && i !== fileValueIdx);

/**
 * The acquired records, read without a YAML dependency.
 *
 * The register is a flat list of `- datasetId:` blocks with two-space keys, and
 * this reads exactly those five fields. A parser that silently returned nothing
 * on a format change would make this script pass over zero records, so an
 * unparseable field on an acquired record is an error rather than a skip.
 */
function acquiredRecords() {
  const text = readFileSync(REGISTER, 'utf8');
  const out = [];
  for (const block of text.split(/^ {2}- datasetId:/m).slice(1)) {
    const id = block.split('\n')[0].trim();
    // Read a 4-space-indented scalar the way the canonical verify-dataset-
    // register.mjs does: trim, then strip a matched surrounding quote pair.
    const field = (name) => {
      const m = new RegExp(`^\\s{4}${name}:\\s*(.+?)\\s*$`, 'm').exec(block);
      if (!m) return null;
      const v = m[1].trim();
      if (v.length > 1 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
        return v.slice(1, -1);
      }
      return v;
    };
    // Classify by the PARSED storage value, not a raw-line regex. The detector
    // used to be `/^\s*storage:\s*acquired\s*$/m`, which matches only the bare
    // token — so a schema-valid `storage: "acquired"` was silently dropped:
    // never fetched, never hashed, while the script still printed OK. Quoting
    // is an established convention in this register (title, citation are
    // quoted), and the canonical gate counts the quoted record as acquired via
    // its parseScalar, so the two tools disagreed about what a record IS. A
    // dropped record also slips past the empty-selection guard as long as one
    // other record matches. Keying off the same parsed value the gate uses
    // closes that.
    if (field('storage') !== 'acquired') continue;
    out.push({
      id,
      url: field('sourceUrl'),
      kind: field('sourceUrlKind'),
      landingPage: field('landingPage'),
      sha256: field('sourceSha256'),
      bytes: field('sourceBytes'),
    });
  }
  return out;
}

const records = acquiredRecords().filter((r) => !r.id.startsWith('EXAMPLE-'));
const selected = wanted.length > 0 ? records.filter((r) => wanted.includes(r.id)) : records;

if (wanted.length > 0 && selected.length !== wanted.length) {
  const missing = wanted.filter((w) => !selected.some((r) => r.id === w));
  console.error(`acquire-dataset FAILED — not an acquired record in the register: ${missing.join(', ')}`);
  process.exit(1);
}

if (selected.length === 0) {
  // A run over zero records is not a pass. Either the register lost its
  // acquired entries or the block parser stopped matching; both are failures,
  // and reporting OK here is exactly the vacuous-check shape this repository
  // keeps finding.
  console.error(
    'acquire-dataset FAILED — no acquired records selected. The register has none, '
    + 'or the parser no longer matches its format.',
  );
  process.exit(1);
}

const problems = [];

if (localFile !== null) {
  // A file fetched by hand, checked against one record.
  if (selected.length !== 1) {
    console.error('acquire-dataset FAILED — --file checks one record; name exactly one datasetId.');
    process.exit(1);
  }
  const [rec] = selected;
  let got;
  try {
    got = await hashLocalFile(resolve(process.cwd(), localFile));
  } catch (err) {
    console.error(`acquire-dataset FAILED — ${localFile} could not be read: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
  if (got.bytes !== Number(rec.bytes)) problems.push(`${rec.id}: sourceBytes says ${rec.bytes}, ${localFile} is ${got.bytes}.`);
  if (got.sha256 !== rec.sha256) problems.push(`${rec.id}: sourceSha256 says ${rec.sha256}, ${localFile} hashes to ${got.sha256}.`);
  if (problems.length === 0) {
    console.log(`acquire-dataset OK — ${localFile} is the file ${rec.id} records.`);
    process.exit(0);
  }
}

const pages = [];
let fetched = 0;

for (const rec of localFile !== null ? [] : selected) {
  if (!rec.url || !rec.sha256 || !rec.bytes) {
    problems.push(`${rec.id}: record is missing sourceUrl, sourceSha256 or sourceBytes.`);
    continue;
  }
  if (rec.sha256 === 'not-fetched') {
    problems.push(`${rec.id}: sourceSha256 is "not-fetched", which is legal only for storage: restricted or planned.`);
    continue;
  }
  if (rec.kind !== 'file') {
    // A landing page or collection is not the bytes. Fetching it and hashing
    // the HTML can only fail, and kept with --out it would sit beside the data
    // under a data file's name.
    const note = `${rec.id}: ${rec.url} is ${rec.kind === 'page' ? 'a page' : 'not marked as a direct file'}, not the file. Get the file from ${rec.landingPage ?? rec.url} and check it with --file.`;
    if (wanted.length > 0) problems.push(note);
    else pages.push(rec.id);
    continue;
  }

  let target = null;
  if (outDir) {
    const dir = resolve(ROOT, outDir);
    mkdirSync(dir, { recursive: true });
    // The filename is built from record data (path-injection sink). Reduce both
    // parts to a safe charset, then resolve the target and assert it stays
    // inside `dir` — so a record id or url basename carrying `..` or a
    // separator cannot write outside the requested directory.
    const safe = (v) => v.replace(/[^A-Za-z0-9._-]/g, '_');
    const name = `${safe(rec.id)}__${safe(basename(new URL(rec.url).pathname))}`;
    target = resolve(dir, name);
    if (target === dir || !target.startsWith(dir + sep)) {
      problems.push(`${rec.id}: refusing to write outside ${outDir} (resolved to ${target}).`);
      continue;
    }
  }

  process.stdout.write(`${rec.id} … `);
  const result = await fetchAndCheck({ url: rec.url, wantBytes: Number(rec.bytes), wantSha256: rec.sha256, target });
  for (const p of result.problems) problems.push(`${rec.id}: ${p}`);
  if (result.ok) fetched++;
  const verdict = result.gotBytes === null ? 'failed' : `MISMATCH${target ? ', not saved' : ''}`;
  console.log(result.ok ? (result.wrote ? 'ok, saved' : 'ok') : verdict);
}

if (pages.length > 0) {
  console.log(`\nNot fetched, ${pages.length} record(s) whose sourceUrl is a page and not the file: ${pages.join(', ')}.`);
  console.log('Get each file from its page and check it with: node scripts/acquire-dataset.mjs <datasetId> --file <path>');
}

if (problems.length > 0) {
  console.error('\nacquire-dataset FAILED\n');
  for (const p of problems) console.error(`  • ${p}`);
  console.error('');
  process.exit(1);
}

if (fetched === 0) {
  console.error('\nacquire-dataset FAILED — no record with a direct file URL was selected, so nothing was checked.');
  process.exit(1);
}

console.log(
  `\nacquire-dataset OK — ${fetched} acquired record(s) match the bytes their host serves today.`,
);
process.exit(0);
