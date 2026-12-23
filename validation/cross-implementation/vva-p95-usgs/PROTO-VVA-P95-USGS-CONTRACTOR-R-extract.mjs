#!/usr/bin/env node
/**
 * Reads the residuals of PROTO-VVA-P95-USGS-CONTRACTOR-R from the published zip
 * and writes the table the viewer side of the study reads.
 *
 *   node PROTO-VVA-P95-USGS-CONTRACTOR-R-extract.mjs <zip> [studyDir]
 *
 * The dBASE table is decoded here, without GDAL, so the two sides of the study
 * share no reader. Every expectation comes from the -expected.json file. When
 * one differs the script stops and writes nothing: the study is then recorded
 * as not run.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ID = 'PROTO-VVA-P95-USGS-CONTRACTOR-R';
const [zip, dirArg] = process.argv.slice(2);
const stop = (why) => { console.error(`${ID}: study not run. ${why}`); process.exit(1); };
if (!zip) stop('Give the path of the downloaded zip.');
const dir = resolve(dirArg ?? dirname(fileURLToPath(import.meta.url)));
const expected = JSON.parse(readFileSync(resolve(dir, `${ID}-expected.json`), 'utf8'));

const bytes = readFileSync(zip);
if (bytes.length !== expected.sourceBytes) stop(`The zip has ${bytes.length} bytes, expected ${expected.sourceBytes}.`);

const unzip = (...args) => execFileSync('unzip', args, { maxBuffer: 64 * 1024 * 1024 });
const names = unzip('-Z1', zip).toString('utf8').split('\n').filter(Boolean);
const member = (ext) => {
  const hits = names.filter((n) => n.toLowerCase().endsWith(ext) && !n.startsWith('__MACOSX'));
  if (hits.length !== 1) stop(`The zip holds ${hits.length} ${ext} files, expected 1.`);
  return unzip('-p', zip, hits[0].replace(/[[\]*?\\]/g, '\\$&'));
};

const prj = member('.prj').toString('latin1');
if (!/Albers/i.test(prj)) stop('The projection is not Albers.');
if (!/NAD_?1983|NAD83|North_American_(Datum_)?1983/i.test(prj)) stop('The datum is not NAD83.');
// Every unit but the angular one, a vertical one included, has to be the metre.
const lengths = [...prj.matchAll(/UNIT\["([^"]*)",\s*([\d.eE+-]+)/gi)].filter(([, name]) => !/degree/i.test(name));
if (lengths.length === 0 || lengths.some(([, name, size]) => !/^met(er|re)$/i.test(name) || Number(size) !== 1)) stop('A length unit of the projection is not the metre.');

const dbf = member('.dbf');
const count = dbf.readUInt32LE(4), headerLength = dbf.readUInt16LE(8), recordLength = dbf.readUInt16LE(10);
const fields = [];
for (let at = 32, offset = 1; at < headerLength - 1 && dbf[at] !== 0x0d; at += 32) {
  const raw = dbf.toString('latin1', at, at + 11);
  fields.push({ name: raw.split('\0')[0].trim(), type: String.fromCharCode(dbf[at + 11]), offset, length: dbf[at + 16] });
  offset += dbf[at + 16];
}
if (count !== expected.points) stop(`The table has ${count} rows, expected ${expected.points}.`);
if (dbf.length < headerLength + count * recordLength) stop('The table is shorter than its header states.');
const column = (f) => Array.from({ length: count }, (_, i) => {
  const at = headerLength + i * recordLength + f.offset;
  return dbf.toString('latin1', at, at + f.length).trim();
});
for (let i = 0; i < count; i++) if (dbf[headerLength + i * recordLength] === 0x2a) stop(`Row ${i + 1} is marked deleted.`);

const residualField = fields.filter((f) => f.name === expected.residualField);
if (residualField.length !== 1) stop(`No single field ${expected.residualField}. Fields: ${fields.map((f) => f.name).join(', ')}.`);
if (!'NF'.includes(residualField[0].type)) stop(`${expected.residualField} is not numeric.`);
const residual = column(residualField[0]).map((t) => (t === '' ? NaN : Number(t)));
const bad = residual.findIndex((v) => !Number.isFinite(v));
if (bad >= 0) stop(`${expected.residualField} has no number in row ${bad + 1}.`);
const half = 0.5 * 10 ** -expected.rangeDecimals + 1e-9;
const min = Math.min(...residual), max = Math.max(...residual);
if (Math.abs(min - expected.minimum) > half || Math.abs(max - expected.maximum) > half) {
  stop(`${expected.residualField} spans ${min} to ${max}, expected ${expected.minimum} to ${expected.maximum}.`);
}

// The field that holds the vegetation class is found by its two published
// counts. The protocol fixes no name for it.
const stratumNames = Object.keys(expected.strata);
const splits = new Map();
for (const f of fields) {
  const values = column(f);
  const tally = new Map();
  for (const v of values) { tally.set(v, (tally.get(v) ?? 0) + 1); if (tally.size > 2) break; }
  if (tally.size !== 2 || tally.has('')) continue;
  const byCount = new Map([...tally].map(([v, n]) => [n, v]));
  if (!stratumNames.every((s) => byCount.has(expected.strata[s]))) continue;
  const labels = values.map((v) => stratumNames.find((s) => byCount.get(expected.strata[s]) === v));
  splits.set(labels.join(), { labels, fields: [...(splits.get(labels.join())?.fields ?? []), f.name] });
}
if (splits.size !== 1) stop(`${splits.size} fields split the rows ${Object.values(expected.strata).join(' and ')}, expected 1.`);
const [{ labels, fields: stratumFields }] = splits.values();

writeFileSync(resolve(dir, `${ID}-residuals.csv`),
  `id,stratum,elev_delta_m\n${residual.map((v, i) => `${i + 1},${labels[i]},${v}`).join('\n')}\n`);
console.log(JSON.stringify({ sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length, rows: count, stratumFields }));
