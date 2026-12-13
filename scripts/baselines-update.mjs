#!/usr/bin/env node
/**
 * baselines-update.mjs: bank a drop in the size and coupling baselines and
 * bring the documents that state those numbers up to date, in one step.
 *
 * One change to src/main.ts fails several steps together: lint:monolith-size
 * and lint:module-graph against their baselines, lint:architecture-truth
 * against docs/architecture/architecture-map.md and the current
 * KNOWN_LIMITATIONS document, and lint:release-truth on the same counts.
 *
 * Usage:
 *   node scripts/baselines-update.mjs            (npm run baselines:update)
 *   node scripts/baselines-update.mjs --dry-run  print what would change, write nothing
 *
 * Steps:
 *   1. `lint:module-graph --update` into a copy of its baseline, then the
 *      same for the real file, and `lint:monolith-size --update`. Both lints
 *      refuse to bank a number that grew; so does this script, which stops
 *      before writing anything.
 *   2. Both lints re-bank their watched modules in either direction. A watched
 *      module that grew keeps the value it had, so nothing here raises a
 *      baseline. Raising one stays a hand edit. A watched module that is not
 *      in the tree keeps its banked entry too.
 *   3. lint:architecture-truth is run, and each number it reports as stale in
 *      a document is rewritten to the value it reports from the tree. The
 *      monolith counts the KNOWN_LIMITATIONS document states for
 *      lint:release-truth follow the banked counts.
 *   4. lint:monolith-size, lint:module-graph, lint:architecture-truth and
 *      lint:release-truth run again. Anything still failing is printed.
 */

import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './lib/isCliEntry.mjs';
import { releaseDocsFor } from './lib/releaseDocs.mjs';
import { escapeRegExp } from './regex-escape.mjs';
import { isPublishedRelease } from './lint-release-truth.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const MONOLITH_BASELINE = 'docs/validation/monolith-size-baseline.json';
export const GRAPH_BASELINE = 'docs/validation/module-graph-baseline.json';
export const MAP = 'docs/architecture/architecture-map.md';

/** A number as a document writes it: 4156 or 4,156, never a trailing comma. */
const NUM = '\\d{1,3}(?:,\\d{3})+|\\d+';

/** Write a count the way the document wrote the number it replaces. */
const like = (stated, n) => (String(stated).includes(',') ? n.toLocaleString('en-US') : String(n));

/**
 * Watched entries whose banked value would rise. `before` and `after` are the
 * baseline documents; `pick` names the watched map and the number in it.
 */
export function watchedRises(before, after, { map, value }) {
  const rises = [];
  for (const [file, entry] of Object.entries(after?.[map] ?? {})) {
    const old = before?.[map]?.[file];
    if (old === undefined) continue;
    if (entry[value] > old[value]) rises.push({ file, banked: old[value], current: entry[value] });
  }
  return rises;
}

/**
 * Watched entries that `after` records without a number while `before` banked
 * one. lint:monolith-size --update writes `{}` for a watched module it cannot
 * read, so a module that was moved or deleted would lose its banked count.
 */
export function missingWatched(before, after, { map, value }) {
  const missing = [];
  for (const [file, entry] of Object.entries(after?.[map] ?? {})) {
    const old = before?.[map]?.[file];
    if (typeof old?.[value] === 'number' && typeof entry?.[value] !== 'number') missing.push({ file, banked: old[value] });
  }
  return missing;
}

/**
 * `after` with every watched entry that rose, or that lost its number because
 * the module is not in the tree, put back to its `before` value.
 */
export function keepWatchedValues(before, after, { map, value }) {
  const out = structuredClone(after);
  for (const { file } of [...watchedRises(before, after, { map, value }), ...missingWatched(before, after, { map, value })]) {
    out[map][file] = structuredClone(before[map][file]);
  }
  return out;
}

/** Enforced numbers of the module graph that rose between two baselines. */
export function graphRises(before, after) {
  const rises = [];
  for (const [id, e] of Object.entries(after.edges ?? {})) {
    const b = before.edges?.[id]?.runtime;
    if (b !== undefined && e.runtime > b) rises.push(`${id}: ${b} -> ${e.runtime} runtime edges`);
  }
  for (const [f, e] of Object.entries(after.fanOut ?? {})) {
    const b = before.fanOut?.[f]?.runtime;
    if (b !== undefined && e.runtime > b) rises.push(`${f}: fan-out ${b} -> ${e.runtime}`);
  }
  const bc = before.cycles?.count;
  if (bc !== undefined && after.cycles?.count > bc) rises.push(`cycles: ${bc} -> ${after.cycles.count}`);
  return rises;
}

/** Monolith files above their banked count. `lines(path)` counts as the lint does. */
export function monolithGrowth(baseline, lines) {
  const grown = [];
  for (const [file, entry] of Object.entries(baseline.files ?? {})) {
    const now = lines(file);
    if (now !== null && now > entry.lines) grown.push({ file, banked: entry.lines, current: now });
  }
  return grown;
}

/** The baseline lint:monolith-size --update writes, with watched rises kept at their banked value. */
export function nextMonolithBaseline(baseline, lines) {
  const next = structuredClone(baseline);
  for (const [file, entry] of Object.entries(next.files ?? {})) {
    const now = lines(file);
    if (now !== null) entry.lines = now;
  }
  for (const [file, entry] of Object.entries(next.watch ?? {})) {
    const now = lines(file);
    if (now !== null) entry.lines = now;
  }
  return keepWatchedValues(baseline, next, { map: 'watch', value: 'lines' });
}

/**
 * The problem lines of a lint:architecture-truth run, sorted into the number
 * rewrites this script makes and everything else.
 */
export function parseArchitectureProblems(lines) {
  const rewrites = [];
  const other = [];
  for (const raw of lines) {
    const line = raw.replace(/^\s*•\s*/, '').trim();
    if (line === '') continue;
    let m;
    if ((m = /^(\S+): states src\/(main\.ts|render\/Viewer\.ts) at ([\d,]+) lines; the tree has (\d+)\./.exec(line))) {
      rewrites.push({ kind: 'monolith', doc: m[1], file: m[2], stated: m[3], value: Number(m[4]) });
    } else if ((m = /^(\S+): the (.+?) row states a size the tree does not have; it is \d+ lines, which this table writes as "([^"]+)"\./.exec(line))) {
      rewrites.push({ kind: 'layer', doc: m[1], paths: m[2].split(' + '), value: m[3] });
    } else if ((m = /^(\S+): states "across ([\d,]+) modules"; the module graph scans (\d+)\./.exec(line))) {
      rewrites.push({ kind: 'modules', doc: m[1], stated: m[2], value: Number(m[3]) });
    } else if ((m = /^(\S+): states the (shell|renderer)'s runtime fan-out as (\d+); the tree has (\d+)\./.exec(line))) {
      rewrites.push({ kind: m[2], doc: m[1], stated: m[3], value: Number(m[4]) });
    } else if ((m = /^(\S+): states (\d+) worker modules; the tree has (\d+)\./.exec(line))) {
      rewrites.push({ kind: 'workers', doc: m[1], stated: m[2], value: Number(m[3]) });
    } else {
      other.push(line);
    }
  }
  return { rewrites, other };
}

/** Replace the first match of `re` whose number group equals `stated`. */
function replaceNumber(text, re, stated, value) {
  let done = false;
  const out = text.replace(re, (whole, lead, num, tail) => {
    if (done || num !== stated) return whole;
    done = true;
    return `${lead}${like(stated, value)}${tail}`;
  });
  return done ? out : null;
}

/**
 * Apply one rewrite to a document's text. Returns the new text, or null when
 * the stated number is not where the lint read it.
 */
export function applyRewrite(text, r) {
  switch (r.kind) {
    case 'monolith': {
      const re = new RegExp(`(\`src/${escapeRegExp(r.file)}\`\\s*[|(]\\s*)(${NUM})`, 'g');
      let hit = false;
      const out = text.replace(re, (whole, lead, num) => {
        if (num !== r.stated) return whole;
        hit = true;
        return `${lead}${like(r.stated, r.value)}`;
      });
      return hit ? out : null;
    }
    case 'layer': {
      const lines = text.split('\n');
      const i = lines.findIndex((l) => l.startsWith('|') && r.paths.every((p) => l.includes(`\`${p}\``)));
      if (i < 0) return null;
      const cells = lines[i].split('|');
      const at = cells.findIndex((c) => /^\s*~\d+(?:\.\d)?k?\s*$/.test(c));
      if (at < 0) return null;
      cells[at] = cells[at].replace(/~\d+(?:\.\d)?k?/, r.value);
      lines[i] = cells.join('|');
      return lines.join('\n');
    }
    case 'modules':
      return replaceNumber(text, new RegExp(`(across\\s+)(${NUM})(\\s+modules\\b)`, 'gi'), r.stated, r.value);
    case 'shell':
      return replaceNumber(text, /(fan-out\s+is\s+)(\d+)(\s+for\s+the\s+shell)/gi, r.stated, r.value);
    case 'renderer':
      return replaceNumber(text, /(fan-out\s+is\s+\d+\s+for\s+the\s+shell,\s+)(\d+)(\s+for\s+the\s+renderer)/gi, r.stated, r.value);
    case 'workers':
      return replaceNumber(text, /()(\d+)(\s+worker\s+modules?\b)/gi, r.stated, r.value);
    default:
      return null;
  }
}

/**
 * The monolith counts a KNOWN_LIMITATIONS document states, moved to the banked
 * counts: "`src/main.ts` is 4,156 lines", and the "N lines below its vX count
 * of M" that follows a count.
 */
export function rewriteMonolithCounts(text, changes) {
  let out = text;
  for (const { file, from, to } of changes) {
    if (from === to) continue;
    const re = new RegExp(`(\`${escapeRegExp(file)}\`\\s+is\\s+)(${NUM})(?!\\d)`, 'g');
    out = out.replace(re, (whole, lead, num) => (Number(num.replace(/,/g, '')) === from ? `${lead}${like(num, to)}` : whole));
    const below = new RegExp(`(?<![\\d,])(${escapeRegExp(like('0,0', to))}|${to}), (${NUM}) lines below its (\\S+) count of (${NUM})`, 'g');
    out = out.replace(below, (whole, stated, gap, release, count) => {
      const diff = Number(count.replace(/,/g, '')) - to;
      return diff > 0 ? `${stated}, ${like(gap, diff)} lines below its ${release} count of ${count}` : whole;
    });
  }
  return out;
}

/**
 * Every document edit for one lint:architecture-truth result.
 *
 * The lint prints one line per place a monolith figure is stated, and the
 * monolith rewrite replaces every place with that figure at once, so repeated
 * lines are applied once: a second pass would find nothing left to replace.
 *
 * @param {{ read: (path: string) => string | null, problems: string[], monolithChanges?: Array<{file:string,from:number,to:number}>, limitationsDoc?: string | null }} opts
 * @returns {{ files: Map<string, {before: string, after: string}>, unhandled: string[], leftovers: string[] }}
 */
export function planDocRewrites({ read, problems, monolithChanges = [], limitationsDoc = null }) {
  const parsed = parseArchitectureProblems(problems);
  const other = parsed.other;
  const seen = new Set();
  const rewrites = parsed.rewrites.filter((r) => {
    const key = JSON.stringify([r.doc, r.kind, r.file ?? null, r.stated ?? null, r.paths ?? null]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const files = new Map();
  const unhandled = [...other];
  const leftovers = [];
  const current = (doc) => files.get(doc)?.after ?? read(doc);
  const put = (doc, after) => {
    const before = files.get(doc)?.before ?? read(doc);
    files.set(doc, { before, after });
  };
  for (const r of rewrites) {
    const text = current(r.doc);
    const after = text === null ? null : applyRewrite(text, r);
    if (after === null) {
      unhandled.push(`${r.doc}: could not find the stated ${r.kind} figure to rewrite`);
      continue;
    }
    put(r.doc, after);
    // A figure of three digits or more still written elsewhere in the same
    // document is listed for a hand check; smaller ones match too much.
    if (r.stated !== undefined && Number(r.stated.replace(/,/g, '')) >= 100) {
      const left = after.split('\n').flatMap((l, i) => (new RegExp(`(?<![\\d,.])${escapeRegExp(r.stated)}(?![\\d,]*\\d)`).test(l) ? [`${r.doc}:${i + 1}: ${l.trim().slice(0, 110)}`] : []));
      leftovers.push(...left);
    }
  }
  if (limitationsDoc !== null && monolithChanges.some((c) => c.from !== c.to)) {
    const text = current(limitationsDoc);
    if (text !== null) {
      const after = rewriteMonolithCounts(text, monolithChanges);
      if (after !== text) put(limitationsDoc, after);
    }
  }
  for (const [doc, f] of files) if (f.before === f.after) files.delete(doc);
  return { files, unhandled, leftovers: [...new Set(leftovers)] };
}

// ── command line ────────────────────────────────────────────────────────────

const readTree = (rel) => {
  try {
    return readFileSync(resolve(ROOT, rel), 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
};
const countLines = (rel) => readTree(rel)?.split('\n').length ?? null;
const writeJson = (rel, value) => writeFileSync(resolve(ROOT, rel), `${JSON.stringify(value, null, 2)}\n`);

function lint(script, args = [], { quiet = false } = {}) {
  const r = spawnSync(process.execPath, [resolve(ROOT, 'scripts', script), ...args], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (!quiet) process.stdout.write(output);
  return { ok: r.status === 0, output };
}

const problemLines = (output) => output.split('\n').filter((l) => /^\s*•/.test(l));

function stop(message, detail = '') {
  console.error(`baselines:update stopped: ${message}${detail ? `\n${detail}` : ''}`);
  console.error('Nothing was banked. A number that grew is raised only by a hand edit to its baseline file, so the rise shows in the diff.');
  process.exit(1);
}

function main() {
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => a !== '--dry-run');
  if (unknown.length > 0) {
    console.error(`baselines:update: unknown argument ${unknown[0]}\nUsage: node scripts/baselines-update.mjs [--dry-run]`);
    process.exit(2);
  }
  const dryRun = args.includes('--dry-run');

  // 1. Module graph, into a copy first.
  const graphBefore = JSON.parse(readTree(GRAPH_BASELINE));
  const tmp = mkdtempSync(join(tmpdir(), 'olv-baselines-'));
  let graphAfter = null;
  let refused = null;
  try {
    const copy = join(tmp, 'module-graph-baseline.json');
    copyFileSync(resolve(ROOT, GRAPH_BASELINE), copy);
    const r = lint('lint-module-graph.mjs', ['--update', '--baseline', copy], { quiet: true });
    if (r.ok) graphAfter = JSON.parse(readFileSync(copy, 'utf8'));
    else refused = r.output.trim();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  if (refused !== null) stop('lint:module-graph --update refused, or its scan reported a problem.', refused);
  const rises = graphRises(graphBefore, graphAfter);
  if (rises.length > 0) stop('the module graph grew.', rises.map((x) => `  • ${x}`).join('\n'));
  const keptGraph = watchedRises(graphBefore, graphAfter, { map: 'watchFanOut', value: 'runtime' });
  graphAfter = keepWatchedValues(graphBefore, graphAfter, { map: 'watchFanOut', value: 'runtime' });

  // 2. Monolith sizes.
  const monoBefore = JSON.parse(readTree(MONOLITH_BASELINE));
  const grown = monolithGrowth(monoBefore, countLines);
  if (grown.length > 0) {
    stop('a monolith grew.', grown.map((g) => `  • ${g.file}: ${g.current} lines, banked ${g.banked}`).join('\n'));
  }
  const monoNext = nextMonolithBaseline(monoBefore, countLines);
  const keptMono = Object.entries(monoNext.watch ?? {})
    .filter(([f, e]) => (countLines(f) ?? 0) > e.lines)
    .map(([file, e]) => ({ file, banked: e.lines, current: countLines(file) }));
  const goneMono = Object.entries(monoBefore.watch ?? {})
    .filter(([f, e]) => typeof e?.lines === 'number' && countLines(f) === null)
    .map(([file, e]) => ({ file, banked: e.lines }));
  const monolithChanges = Object.keys(monoBefore.files ?? {}).map((file) => ({ file, from: monoBefore.files[file].lines, to: monoNext.files[file].lines }));

  console.log('baselines:update' + (dryRun ? ' (dry run, nothing written)' : ''));
  for (const c of monolithChanges) console.log(`  ${c.file}: ${c.from} -> ${c.to} lines`);
  for (const [f, e] of Object.entries(graphAfter.fanOut ?? {})) console.log(`  ${f}: fan-out ${graphBefore.fanOut?.[f]?.runtime} -> ${e.runtime}`);
  console.log(`  modules scanned: ${graphBefore.context?.filesScanned} -> ${graphAfter.context?.filesScanned}`);
  for (const k of [...keptMono.map((x) => ({ ...x, what: 'lines' })), ...keptGraph.map((x) => ({ ...x, what: 'fan-out' }))]) {
    console.log(`  kept: ${k.file} ${k.what} stays banked at ${k.banked} (now ${k.current}, inside its watch band)`);
  }
  for (const g of goneMono) {
    console.log(`  kept: ${g.file} lines stay banked at ${g.banked} (the file is not in the tree; remove it from the watch list in scripts/lint-monolith-size.mjs and the baseline by hand)`);
  }

  // 3. The lints' own --update, then the watched values put back.
  if (!dryRun) {
    const g = lint('lint-module-graph.mjs', ['--update']);
    if (!g.ok) stop('lint:module-graph --update failed.');
    const m = lint('lint-monolith-size.mjs', ['--update']);
    if (!m.ok) {
      writeFileSync(resolve(ROOT, GRAPH_BASELINE), JSON.stringify(graphBefore, null, 2) + '\n');
      stop('lint:monolith-size --update refused; the module-graph baseline was put back.');
    }
    const written = JSON.parse(readTree(MONOLITH_BASELINE));
    writeJson(MONOLITH_BASELINE, keepWatchedValues(monoBefore, written, { map: 'watch', value: 'lines' }));
    const graphWritten = JSON.parse(readTree(GRAPH_BASELINE));
    writeJson(GRAPH_BASELINE, keepWatchedValues(graphBefore, graphWritten, { map: 'watchFanOut', value: 'runtime' }));
  }

  // 4. Documents.
  const truth = lint('lint-architecture-truth.mjs', [], { quiet: true });
  const pkg = JSON.parse(readTree('package.json'));
  const limitations = releaseDocsFor(pkg.version).knownLimitations;
  const published = isPublishedRelease(readTree('CITATION.cff'), pkg.version);
  const docs = planDocRewrites({
    read: readTree,
    problems: problemLines(truth.output),
    monolithChanges,
    limitationsDoc: published ? null : limitations,
  });
  // The baseline line is settled by --update above; in a dry run it is still reported.
  const unhandled = docs.unhandled.filter((u) => !(dryRun && u.startsWith(`${MONOLITH_BASELINE}: records`)));
  for (const [doc, f] of docs.files) {
    console.log(`\nedit ${doc}`);
    const a = f.before.split('\n');
    const b = f.after.split('\n');
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] !== b[i]) console.log(`  - ${i + 1}: ${(a[i] ?? '').slice(0, 110)}\n  + ${i + 1}: ${(b[i] ?? '').slice(0, 110)}`);
    }
    if (!dryRun) writeFileSync(resolve(ROOT, doc), f.after);
  }
  if (docs.leftovers.length > 0) {
    console.log('\ncheck by hand (the old figure is still written here):');
    for (const l of docs.leftovers) console.log(`  ${l}`);
  }
  if (unhandled.length > 0) {
    console.log('\nnot rewritten (lint:architecture-truth reports these; correct them by hand):');
    for (const u of unhandled) console.log(`  ${u}`);
  }
  if (dryRun) process.exit(0);

  // 5. The lints again.
  console.log('');
  const failed = [];
  for (const [name, script] of [
    ['lint:monolith-size', 'lint-monolith-size.mjs'],
    ['lint:module-graph', 'lint-module-graph.mjs'],
    ['lint:architecture-truth', 'lint-architecture-truth.mjs'],
    ['lint:release-truth', 'lint-release-truth.mjs'],
  ]) {
    console.log(`$ npm run ${name}`);
    if (!lint(script).ok) failed.push(name);
  }
  if (failed.length > 0) {
    console.error(`\nbaselines:update: still failing: ${failed.join(', ')}`);
    process.exit(1);
  }
  console.log('\nbaselines:update: done; the four lints pass.');
}

if (isCliEntry(import.meta.url)) main();
