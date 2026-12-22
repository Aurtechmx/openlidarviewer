#!/usr/bin/env node
/**
 * prepare-release.mjs: move the tree from the current pre-release to its next
 * version in one step.
 *
 * Usage:
 *   node scripts/prepare-release.mjs --version <v> --date <YYYY-MM-DD> [--doi <doi>] [--dry-run] [--allow-dirty]
 *   npm run release:prepare -- --version 0.7.2 --date 2026-12-01 --doi 10.5281/zenodo.123 --dry-run
 *
 * What it changes, each step printed before anything is written:
 *   - package.json and package-lock.json (`version`, `packages[""].version`);
 *   - every tracked file named with the old version, moved with `git mv`
 *     (the four release documents and the docs-site release page);
 *   - the old version string in those documents and in the files that point
 *     at the current release (README.md, REPRODUCIBILITY.md, docs/README.md,
 *     docs/project/MANIFEST.md, docs/project/DEPENDENCIES.md, public/sw.js and
 *     the others in POINTER_FILES); the README "current release" sentence;
 *   - the `<!-- release-notes: draft -->` marker, removed for a release;
 *   - CITATION.cff (version, date-released, version DOI), codemeta.json
 *     (version, dates, version DOI) and .zenodo.json (version);
 *   - CHANGELOG.md: the dated heading for the new version. When the entries
 *     sit under [Unreleased], they become the new section, and a section for
 *     the old pre-release that holds only its intro is removed;
 *   - docs/validation/claim-register.yaml (softwareVersion only: `generated`
 *     is the date the claims were last reviewed, which a release does not
 *     change) and the docs-site table rendered from it
 *     (scripts/render-claim-register.mjs);
 *   - sbom.json root version, through syncSbom (scripts/sync-provenance.mjs);
 *   - the ASCII export snapshot digests, which carry the version in their
 *     provenance header (WRITE_ASCII_SNAPSHOTS=1, tests/asciiExportSnapshots.test.ts).
 *
 * It then runs the release lints that read these files and lists the lines
 * that still read as a pre-release, for a hand edit. It does not run the gate
 * and does not regenerate docs/validation/test-evidence.json: `npm run
 * evidence` does that.
 *
 * With --dry-run nothing is written, moved or run, and git is only read. A
 * working tree with uncommitted changes is refused, since they would sit in
 * the release change; --allow-dirty lets them in.
 *
 * The old version must be a pre-release with the same major.minor.patch as the
 * new one and a lower precedence (0.7.2-alpha.1 to 0.7.2 or to 0.7.2-alpha.2),
 * or equal to it, which adds a version DOI given late and keeps the dates. A
 * version that is tagged, or whose CHANGELOG heading has another date, is
 * refused: a published release keeps its documents and dates, so the next
 * cycle starts by hand.
 *
 * If a move fails part-way, nothing is written. Run the same command again
 * with --allow-dirty (the moves made are changes in the tree): a document that
 * already has the new name and still holds the old version is edited as a
 * moved document.
 */

import './lib/confineGit.mjs';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './lib/isCliEntry.mjs';
import { requireBinaryOnPath } from './lib/binaryOnPath.mjs';
import { DRAFT_MARKER } from './lib/releaseNotesState.mjs';
import { escapeRegExp } from './regex-escape.mjs';
import { syncSbom, sha512HexFromIntegrity } from './sync-provenance.mjs';
import { parseClaimRegister, renderClaimRegisterMarkdown } from './render-claim-register.mjs';
import { versionDoiDescription } from './lint-release-truth.mjs';
import { doiOf } from './lint-archive-metadata.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Files that name the current release and take the new version as it is. */
export const POINTER_FILES = [
  'docs/governance/ARTIFACT_EVALUATION.md',
  'README.md',
  'docs/governance/REPRODUCIBILITY.md',
  'docs/governance/REVIEWER_QUICKSTART.md',
  'docs/README.md',
  'docs/limitations.md',
  'docs/project/DEPENDENCIES.md',
  'docs/project/MANIFEST.md',
  'docs-site/reproducibility/validation-report.md',
  'public/sw.js',
];

export const REGISTER = 'docs/validation/claim-register.yaml';
export const CLAIM_PAGE = 'docs-site/validation/claim-register.generated.md';
export const EVIDENCE = 'docs/validation/test-evidence.json';

/** Lines in a release document that still describe a pre-release. */
const PRERELEASE_PROSE = /development cut|on the way to v|\bno tag\b|\bno DOI\b|no publication date|not release-authoritative|published release is/i;

/** The release lints run after the change, as package.json script names. */
export const RELEASE_LINTS = [
  { name: 'lint:release-sync', releaseMode: true },
  { name: 'lint:release-truth' },
  { name: 'lint:archive-metadata' },
  { name: 'lint:sbom' },
  { name: 'gen:provenance', args: ['--check'] },
  { name: 'lint:known-limitations' },
  { name: 'lint:license' },
  { name: 'lint:canonical-urls' },
  { name: 'lint:doc-links' },
  { name: 'lint:claim-register' },
  { name: 'lint:architecture-truth' },
  { name: 'lint:standards-truth' },
];

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/;

export const USAGE = `Usage: node scripts/prepare-release.mjs --version <v> --date <YYYY-MM-DD> [--doi <doi>] [--dry-run] [--allow-dirty]

  --version <v>   the new version, for example 0.7.2
  --date <d>      the release date, YYYY-MM-DD
  --doi <doi>     the version DOI, for example 10.5281/zenodo.123 (a release only)
  --dry-run       print every change and write nothing
  --allow-dirty   run on a working tree with uncommitted changes; they end up
                  in the same change as the release edits`;

export class UsageError extends Error {}

export const isPrerelease = (v) => v.includes('-');
const coreOf = (v) => v.split('-')[0];

/**
 * Semver precedence: negative when `a` comes before `b`, 0 when they rank the
 * same, positive when `a` comes after. A release comes after each of its
 * pre-releases; pre-release fields compare numerically when both are numbers,
 * a number before a word, words in ASCII order, and a shorter list first.
 */
export function compareVersions(a, b) {
  const split = (v) => {
    const at = v.indexOf('-');
    return at < 0 ? [v, null] : [v.slice(0, at), v.slice(at + 1)];
  };
  const [ca, pa] = split(a);
  const [cb, pb] = split(b);
  const na = ca.split('.').map(Number);
  const nb = cb.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (na[i] !== nb[i]) return na[i] - nb[i];
  if (pa === null || pb === null) return pa === pb ? 0 : pa === null ? 1 : -1;
  const xa = pa.split('.');
  const xb = pb.split('.');
  for (let i = 0; i < Math.min(xa.length, xb.length); i++) {
    const x = xa[i];
    const y = xb[i];
    const dx = /^\d+$/.test(x);
    const dy = /^\d+$/.test(y);
    if (dx && dy) {
      if (Number(x) !== Number(y)) return Number(x) - Number(y);
    } else if (dx !== dy) {
      return dx ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return xa.length - xb.length;
}

/**
 * Why `doi` cannot be written as the version DOI, or null. CITATION.cff takes
 * it inside double quotes, and lint:archive-metadata reads it back through
 * doiOf, which drops trailing punctuation: a DOI that doiOf changes is not
 * found again on a second run, which then adds a second identifier.
 */
export function doiProblem(doi) {
  if (!/^10\.\d{4,9}\/\S+$/.test(doi)) return `${doi} is not a DOI such as 10.5281/zenodo.123`;
  if (/["']/.test(doi)) return `${doi} holds a quote, which CITATION.cff cannot take inside its quoted value`;
  if (doi.includes('\\')) return `${doi} holds a backslash, which CITATION.cff would read as an escape`;
  if (doiOf(doi) !== doi) return `${doi} ends in punctuation that lint:archive-metadata drops; give it as ${doiOf(doi)}`;
  return null;
}

/** Parse the command line. Throws UsageError on anything it does not accept. */
export function parseArgs(argv) {
  const out = { version: null, date: null, doi: null, dryRun: false, allowDirty: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') { out.dryRun = true; continue; }
    if (a === '--allow-dirty') { out.allowDirty = true; continue; }
    if (a === '--help' || a === '-h') { out.help = true; continue; }
    const m = /^--(version|date|doi)(?:=(.*))?$/.exec(a);
    if (!m) throw new UsageError(`unknown argument ${a}`);
    const value = m[2] ?? argv[++i];
    if (value === undefined || value === '' || value.startsWith('--')) throw new UsageError(`--${m[1]} needs a value`);
    out[m[1]] = value;
  }
  if (out.help) return out;
  if (out.version === null) throw new UsageError('--version is required');
  if (!SEMVER.test(out.version)) throw new UsageError(`--version ${out.version} is not a version such as 0.7.2`);
  if (out.date === null) throw new UsageError('--date is required');
  const real = /^\d{4}-\d{2}-\d{2}$/.test(out.date) && !Number.isNaN(Date.parse(`${out.date}T00:00:00Z`))
    && new Date(`${out.date}T00:00:00Z`).toISOString().slice(0, 10) === out.date;
  if (!real) throw new UsageError(`--date ${out.date} is not a calendar date written YYYY-MM-DD`);
  if (out.doi !== null) {
    const problem = doiProblem(out.doi);
    if (problem !== null) throw new UsageError(`--doi ${problem}`);
    if (isPrerelease(out.version)) throw new UsageError(`a pre-release (${out.version}) is not deposited and takes no version DOI`);
  }
  return out;
}

/** The version as a whole token: not a prefix of 0.7.20, 0.7.2.1 or 0.7.2-alpha.1. */
export function versionRegex(v) {
  return new RegExp(`(?<![0-9.])${escapeRegExp(v)}(?![0-9]|\\.[0-9]|-[0-9A-Za-z])`, 'g');
}

export const replaceVersion = (text, from, to) => text.replace(versionRegex(from), to);

/**
 * Edit a JSON file that is written as JSON.stringify(value, null, 2) plus a
 * newline, keeping that layout. A file in another layout is refused rather
 * than reformatted.
 */
export function editJson(text, path, mutate) {
  const value = JSON.parse(text);
  if (`${JSON.stringify(value, null, 2)}\n` !== text) {
    throw new Error(`${path} is not in the two-space JSON layout this script rewrites; edit it by hand`);
  }
  mutate(value);
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Set a top-level `key: value` scalar in YAML, quoted as the file quotes it. */
function setYamlScalar(text, key, value, path) {
  const re = new RegExp(`^(${escapeRegExp(key)}:[ \\t]*)(["']?)([^"'\\s#]*)\\2`, 'm');
  if (!re.test(text)) throw new Error(`${path} has no "${key}:" line`);
  return text.replace(re, (_, lead, quote) => `${lead}${quote}${value}${quote}`);
}

/** package-lock.json: the top-level version and the root package entry. */
export function bumpLockfile(text, version) {
  return editJson(text, 'package-lock.json', (lock) => {
    lock.version = version;
    if (!lock.packages?.['']) throw new Error('package-lock.json has no packages[""] entry');
    lock.packages[''].version = version;
  });
}

/** The DOI identifiers CITATION.cff lists, with the description of each. */
export function citationDois(text) {
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() !== '- type: doi') continue;
    const entry = { line: i, value: null, description: null };
    for (let j = i + 1; j < lines.length && !lines[j].trim().startsWith('- ') && /^\s+\S/.test(lines[j]); j++) {
      const m = /^\s+(value|description):\s*"?([^"]*)"?\s*$/.exec(lines[j]);
      if (m) entry[m[1]] = m[2];
    }
    out.push(entry);
  }
  return out;
}

/** CITATION.cff: version, date-released and, with a DOI, the version DOI entry. */
export function bumpCitation(text, { version, date, doi }) {
  let t = setYamlScalar(text, 'version', version, 'CITATION.cff');
  t = setYamlScalar(t, 'date-released', date, 'CITATION.cff');
  if (!doi) return t;
  const dois = citationDois(t);
  const description = versionDoiDescription(version).replace(/^description:\s*"|"$/g, '');
  const same = dois.find((d) => d.description === description);
  if (same && same.value === doi) return t;
  if (same) throw new Error(`CITATION.cff already names ${same.value} as the v${version} version DOI, not ${doi}`);
  if (dois.some((d) => d.value === doi)) throw new Error(`CITATION.cff already lists ${doi} for another entry`);
  const concept = dois.find((d) => /^Concept DOI/i.test(d.description ?? ''));
  if (!concept) throw new Error('CITATION.cff names no concept DOI to place the version DOI before');
  const lines = t.split('\n');
  const outer = /^(\s*)/.exec(lines[concept.line])[1];
  const inner = `${outer}  `;
  lines.splice(concept.line, 0, `${outer}- type: doi`, `${inner}value: "${doi}"`, `${inner}${versionDoiDescription(version)}`);
  return lines.join('\n');
}

/**
 * codemeta.json: version, softwareVersion, the two dates and, with a DOI, the
 * version DOI in `identifier` in place of the previous version's.
 */
export function bumpCodemeta(text, { version, date, doi, versionDois = [], conceptDoi = null }) {
  return editJson(text, 'codemeta.json', (cm) => {
    cm.version = version;
    if ('softwareVersion' in cm) cm.softwareVersion = version;
    if ('dateModified' in cm) cm.dateModified = date;
    if ('datePublished' in cm) cm.datePublished = date;
    if (!doi) return;
    const url = `https://doi.org/${doi}`;
    const ids = Array.isArray(cm.identifier) ? cm.identifier : cm.identifier ? [cm.identifier] : [];
    if (!ids.some((id) => doiOf(id) === doi)) {
      const previous = ids.findIndex((id) => versionDois.includes(doiOf(id)));
      if (previous >= 0) ids[previous] = url;
      else {
        const at = ids.findIndex((id) => conceptDoi && doiOf(id) === conceptDoi);
        ids.splice(at >= 0 ? at + 1 : ids.length, 0, url);
      }
    }
    cm.identifier = ids;
  });
}

const changelogHeading = (v) => new RegExp(`^## \\[${escapeRegExp(v)}\\][^\\n]*$`, 'm');

/**
 * The `## [v]` section of a changelog: where it starts and ends (at the next
 * `## [` heading or the end of the text), and its lines after the heading.
 */
function changelogSection(text, v) {
  const head = changelogHeading(v).exec(text);
  if (!head) return null;
  const bodyStart = head.index + head[0].length;
  const next = /^## \[/m.exec(text.slice(bodyStart));
  const end = next ? bodyStart + next.index : text.length;
  return { start: head.index, end, body: text.slice(bodyStart, end) };
}

/** Entries are `### ` groups or list items; an intro paragraph is not one. */
const hasEntries = (body) => /^(?:###\s|[-*]\s)/m.test(body);

/** The date a `## [v] - YYYY-MM-DD` heading gives, or null. */
export function changelogDate(text, v) {
  const m = new RegExp(`^## \\[${escapeRegExp(v)}\\] - (\\d{4}-\\d{2}-\\d{2})\\s*$`, 'm').exec(text ?? '');
  return m ? m[1] : null;
}

/**
 * CHANGELOG.md: the dated heading for the new version.
 *   1. a `## [to]` heading already exists: set its date;
 *   2. `## [Unreleased]` has entries: they become the new version's section,
 *      as for v0.7.0. A `## [from]` section that holds only an intro goes, so
 *      no pre-release section stays above the release, as for v0.7.1; one
 *      with entries of its own stays as history, as [0.7.0-alpha.1] did;
 *   3. otherwise the `## [from]` heading is renamed, as for v0.7.1.
 * Returns { text, how, dropped }, `dropped` being the intro lines of a removed
 * section, or null.
 */
export function bumpChangelog(text, { from, to, date }) {
  const dated = `## [${to}] - ${date}`;
  const own = changelogHeading(to).exec(text);
  if (own) return { text: text.replace(own[0], dated), how: own[0] === dated ? 'unchanged' : 'dated', dropped: null };
  const unreleased = /^## \[Unreleased\][^\n]*\n/m.exec(text);
  if (unreleased) {
    const start = unreleased.index + unreleased[0].length;
    const next = /^## \[/m.exec(text.slice(start));
    const body = text.slice(start, next ? start + next.index : undefined);
    if (body.trim() !== '') {
      let out = `${text.slice(0, start)}\n${dated}\n\n${text.slice(start).replace(/^\n+/, '')}`;
      let dropped = null;
      const old = from !== to ? changelogSection(out, from) : null;
      if (old && !hasEntries(old.body)) {
        dropped = old.body.split('\n').map((l) => l.trim()).filter(Boolean);
        out = old.end === out.length
          ? `${out.slice(0, old.start).replace(/\n+$/, '')}\n`
          : `${out.slice(0, old.start)}${out.slice(old.end)}`;
      }
      return { text: out, how: 'from-unreleased', dropped };
    }
  }
  if (from !== to) {
    const old = changelogHeading(from).exec(text);
    if (old) return { text: text.replace(old[0], dated), how: 'renamed', dropped: null };
  }
  throw new Error(`CHANGELOG.md has no "## [${to}]" heading, no entries under "## [Unreleased]" and no "## [${from}]" heading`);
}

/** README.md: the "current release" sentence of a release names only the release. */
export function rewriteCurrentRelease(text, { from, to }) {
  if (isPrerelease(to)) return text;
  const re = new RegExp(`The current release is \\*\\*v${escapeRegExp(from)}\\*\\*[^\\n]*?(?=\\s*The dated history is in)`);
  return text.replace(re, `The current release is **v${to}**.`);
}

/** Release notes: drop the draft marker line and the blank line after it. */
export function dropDraftMarker(text) {
  return text.replace(/^<!--\s*release-notes:\s*draft\s*-->[ \t]*(?:\r?\n(?:[ \t]*\r?\n)?|$)/m, '');
}

/**
 * claim-register.yaml: softwareVersion only. `generated` is the date the
 * claims were last reviewed, which the docs-site table publishes as such, and
 * preparing a release reviews no claim.
 */
export function bumpRegister(text, { version }) {
  return setYamlScalar(text, 'softwareVersion', version, REGISTER);
}

/**
 * Every change the release makes, computed without writing anything.
 *
 * @param {{
 *   read: (path: string) => string | null,
 *   listTracked: () => string[],
 *   listContaining: (needle: string) => string[],
 *   listTags?: () => string[],
 *   from: string, to: string, date: string, doi?: string | null,
 * }} opts
 */
export function planRelease({ read, listTracked, listContaining, listTags = () => [], from, to, date, doi = null }) {
  if (from !== to) {
    if (!isPrerelease(from)) {
      throw new Error(`package.json is at ${from}, a published release. Its documents stay as published; start the next cycle by hand.`);
    }
    if (coreOf(from) !== coreOf(to)) {
      throw new Error(`${from} can become ${coreOf(from)} or another ${coreOf(from)} pre-release, not ${to}`);
    }
    if (compareVersions(to, from) <= 0) {
      throw new Error(`${to} does not come after ${from}; a pre-release moves to a later pre-release or to ${coreOf(from)}`);
    }
  }
  if (listTags().includes(`v${to}`)) {
    throw new Error(`v${to} is tagged: it is a published release. Its documents and dates stay as published.`);
  }
  if (from === to && !isPrerelease(to)) {
    const dated = changelogDate(read('CHANGELOG.md'), to);
    if (dated !== null && dated !== date) {
      throw new Error(
        `CHANGELOG.md already dates ${to} as ${dated}. A dated release keeps its dates: run again with --date ${dated} `
        + `to add only a version DOI, or, if v${to} is not published yet, change the date by hand.`,
      );
    }
  }
  if (doi) {
    const problem = doiProblem(doi);
    if (problem !== null) throw new Error(problem);
  }
  if (doi && isPrerelease(to)) throw new Error(`a pre-release (${to}) takes no version DOI`);
  const release = !isPrerelease(to);
  const plan = { from, to, date, doi, moves: [], resumed: [], files: new Map(), review: [], untouched: [], notes: [] };
  const originOf = new Map();

  // 1. Files named with the old version move to the new name.
  if (from !== to) {
    const tracked = listTracked();
    const named = tracked.filter((p) => versionRegex(from).test(p));
    for (const path of named) {
      const target = path.replace(versionRegex(from), to);
      if (read(target) !== null) throw new Error(`${path} would move to ${target}, which already exists`);
      plan.moves.push({ from: path, to: target });
      originOf.set(target, path);
    }
    // A run whose moves stopped part-way wrote nothing, so the documents it
    // moved have the new name and still hold the old version. They no longer
    // match the old name, so they are found by the new one.
    for (const path of tracked) {
      if (!versionRegex(to).test(path) || originOf.has(path)) continue;
      if (read(path.replace(versionRegex(to), from)) !== null) continue;
      const text = read(path);
      if (text !== null && versionRegex(from).test(text)) plan.resumed.push(path);
    }
  }
  const documents = [...plan.moves.map((m) => m.to), ...plan.resumed];
  const current = (path) => plan.files.get(path)?.after ?? read(originOf.get(path) ?? path);
  const edit = (path, why, change) => {
    const before = current(path);
    if (before === null) return false;
    const after = change(before);
    if (after === before) return false;
    const entry = plan.files.get(path) ?? { before, after, why: [] };
    entry.after = after;
    if (!entry.why.includes(why)) entry.why.push(why);
    plan.files.set(path, entry);
    return true;
  };
  const required = (path) => {
    if (current(path) === null) throw new Error(`${path} is missing`);
  };

  // 2. Version fields.
  required('package.json');
  edit('package.json', 'version', (t) => editJson(t, 'package.json', (p) => { p.version = to; }));
  required('package-lock.json');
  edit('package-lock.json', 'version', (t) => bumpLockfile(t, to));

  // 3. Archive metadata.
  required('CITATION.cff');
  const dois = citationDois(read('CITATION.cff'));
  const versionDois = dois.filter((d) => /^Version DOI for the archived v/.test(d.description ?? '')).map((d) => d.value);
  const conceptDoi = dois.find((d) => /^Concept DOI/i.test(d.description ?? ''))?.value ?? null;
  edit('CITATION.cff', doi ? 'version, date, version DOI' : 'version, date', (t) => bumpCitation(t, { version: to, date, doi }));
  edit('codemeta.json', doi ? 'version, dates, version DOI' : 'version, dates', (t) => bumpCodemeta(t, { version: to, date, doi, versionDois, conceptDoi }));
  edit('.zenodo.json', 'version', (t) => editJson(t, '.zenodo.json', (z) => { z.version = to; }));
  const hasVersionDoi = dois.some((d) => `description: "${d.description}"` === versionDoiDescription(to));
  if (release && !doi && !hasVersionDoi) {
    plan.notes.push(`no --doi: lint:archive-metadata fails until CITATION.cff and codemeta.json name the v${to} version DOI`);
  }

  // 4. Changelog.
  required('CHANGELOG.md');
  let changelog = null;
  edit('CHANGELOG.md', 'dated heading', (t) => {
    changelog = bumpChangelog(t, { from, to, date });
    return changelog.text;
  });
  if (changelog?.how === 'from-unreleased') {
    plan.notes.push(`CHANGELOG.md: the entries under [Unreleased] are now the [${to}] section`);
    if (changelog.dropped !== null) {
      plan.notes.push(`CHANGELOG.md: the [${from}] section had no entries of its own and is removed. Its intro read: ${clip(changelog.dropped.join(' '), 220)}`);
    } else if (from !== to) {
      // A pre-release section with entries stays as history; its intro was
      // written while it was the newest section.
      plan.review.push(...reviewLines('CHANGELOG.md', current('CHANGELOG.md'), `## [${from}]`));
    }
  }
  if (changelog?.how === 'renamed') plan.review.push(...reviewLines('CHANGELOG.md', current('CHANGELOG.md'), `## [${to}]`));

  // 5. Claim register and the page rendered from it.
  edit(REGISTER, 'softwareVersion', (t) => bumpRegister(t, { version: to }));
  const register = current(REGISTER);
  if (register !== null) {
    const parsed = parseClaimRegister(register);
    if (parsed.claims.length > 0) edit(CLAIM_PAGE, 'rendered from the claim register', () => renderClaimRegisterMarkdown(parsed));
  }

  // 6. The moved documents and the files that point at the current release.
  for (const path of documents) edit(path, 'version', (t) => replaceVersion(t, from, to));
  edit('README.md', 'current release sentence', (t) => rewriteCurrentRelease(t, { from, to }));
  for (const path of POINTER_FILES) edit(path, 'version', (t) => replaceVersion(t, from, to));
  if (release) {
    for (const path of documents) {
      if (/RELEASE_NOTES_v/.test(path)) edit(path, 'draft marker removed', dropDraftMarker);
    }
  }

  // 7. SBOM root, through the provenance generator's own writer.
  const sbom = current('sbom.json');
  if (sbom !== null) {
    const pkg = JSON.parse(current('package.json'));
    const lock = JSON.parse(current('package-lock.json'));
    const entry = (name) => lock.packages?.[`node_modules/${name}`];
    edit('sbom.json', 'root version (sync-provenance)', (t) => syncSbom(t, {
      pkg,
      lockedVersion: (name) => entry(name)?.version ?? null,
      lockedSha512: (name) => sha512HexFromIntegrity(entry(name)?.integrity),
    }));
  }

  // 8. What still reads as a pre-release, and what holds the old version.
  if (release) {
    const prose = [...documents, 'README.md'].filter((p) => /\.md$/.test(p));
    for (const path of prose) {
      const text = current(path);
      if (text !== null) plan.review.push(...reviewLines(path, text));
    }
  }
  if (from !== to) {
    const handled = new Set([...plan.files.keys()].map((p) => originOf.get(p) ?? p));
    for (const m of plan.moves) handled.add(m.from);
    for (const path of listContaining(from)) {
      if (handled.has(path)) continue;
      const text = read(path);
      if (text === null || !versionRegex(from).test(text)) continue;
      plan.untouched.push({ path, why: path === EVIDENCE ? '`npm run evidence` rewrites it' : 'not a file this script edits' });
    }
  }
  return plan;
}

/** Lines of `text` that read as a pre-release, as `path:line: text`. */
function reviewLines(path, text, section = null) {
  const lines = text.split('\n');
  let start = 0;
  let end = lines.length;
  if (section !== null) {
    start = lines.findIndex((l) => l.startsWith(section));
    if (start < 0) return [];
    const next = lines.findIndex((l, i) => i > start && l.startsWith('## ['));
    end = next < 0 ? lines.length : next;
    // A renamed section keeps the old intro paragraph: list it whole.
    const intro = [];
    for (let i = start + 1; i < end && !lines[i].startsWith('### '); i++) {
      if (lines[i].trim() !== '') intro.push(`${path}:${i + 1}: ${clip(lines[i])}`);
    }
    return intro;
  }
  const out = [];
  for (let i = start; i < end; i++) if (PRERELEASE_PROSE.test(lines[i])) out.push(`${path}:${i + 1}: ${clip(lines[i])}`);
  return out;
}

const clip = (s, n = 110) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

/**
 * Changed lines between two texts, as `- n: old` / `+ n: new`. The common head
 * and tail are trimmed first; the middle is compared line by line with a
 * longest common subsequence, so a file with two separate changes shows two.
 */
export function lineDiff(before, after, limit = 14) {
  const a = before.split('\n');
  const b = after.split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const x = a.slice(head, a.length - tail);
  const y = b.slice(head, b.length - tail);
  const out = [];
  const cap = (list) => (list.length > limit ? [...list.slice(0, limit), `  ... ${list.length - limit} more changed lines`] : list);
  if (x.length === y.length) {
    // Same length: almost always values changed in place, so pair the lines.
    for (let k = 0; k < x.length; k++) {
      if (x[k] !== y[k]) out.push(`  - ${head + k + 1}: ${clip(x[k])}`, `  + ${head + k + 1}: ${clip(y[k])}`);
    }
    return cap(out);
  }
  if (x.length * y.length > 4_000_000) {
    return [`  (${x.length} lines replaced by ${y.length})`];
  }
  const w = y.length + 1;
  const lcs = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      lcs[i * w + j] = x[i] === y[j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { i++; j++; continue; }
    if (j >= y.length || (i < x.length && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) {
      out.push(`  - ${head + i + 1}: ${clip(x[i])}`);
      i++;
    } else {
      out.push(`  + ${head + j + 1}: ${clip(y[j])}`);
      j++;
    }
  }
  return cap(out);
}

/** The plan as printable lines. */
export function describePlan(plan) {
  const out = [];
  if (plan.moves.length > 0) {
    out.push('', 'move (git mv)');
    for (const m of plan.moves) out.push(`  ${m.from} -> ${m.to}`);
  }
  if (plan.resumed.length > 0) {
    out.push('', 'already moved, edited as a moved document');
    for (const p of plan.resumed) out.push(`  ${p}`);
  }
  for (const [path, f] of plan.files) {
    out.push('', `edit ${path} (${f.why.join('; ')})`);
    out.push(...lineDiff(f.before, f.after, path === 'sbom.json' ? 4 : 14));
  }
  if (plan.untouched.length > 0) {
    out.push('', `not changed, still holds ${plan.from}`);
    for (const u of plan.untouched) out.push(`  ${u.path}: ${u.why}`);
  }
  if (plan.notes.length > 0) {
    out.push('', 'notes');
    for (const n of plan.notes) out.push(`  ${n}`);
  }
  if (plan.review.length > 0) {
    out.push('', 'check by hand (reads as a pre-release)');
    for (const r of plan.review) out.push(`  ${r}`);
  }
  return out;
}

/**
 * Write the plan under `root`: moves first, then the edited text at each new
 * path. `move(from, to)` performs one move; the command line passes `git mv`.
 *
 * Every move is checked before the first one, so a target that appeared since
 * the plan was made stops the run with nothing moved. A move that fails all
 * the same leaves the earlier ones done and nothing written; planRelease picks
 * those documents up on the next run (`plan.resumed`).
 */
export function applyPlan(root, plan, { move, exists = (p) => existsSync(resolve(root, p)) }) {
  const problems = [];
  const targets = new Set();
  for (const m of plan.moves) {
    if (!exists(m.from)) problems.push(`${m.from} is missing`);
    if (exists(m.to)) problems.push(`${m.to} already exists`);
    else if (!exists(dirname(m.to))) problems.push(`the folder of ${m.to} does not exist`);
    if (targets.has(m.to)) problems.push(`two files would move to ${m.to}`);
    targets.add(m.to);
  }
  if (problems.length > 0) throw new Error(`nothing was moved or written: ${problems.join('; ')}`);
  const done = [];
  for (const m of plan.moves) {
    try {
      move(m.from, m.to);
    } catch (err) {
      throw new Error(
        `moving ${m.from} to ${m.to} failed (${err?.message ?? err}). `
        + `Moved before it: ${done.length > 0 ? done.join(', ') : 'none'}. Nothing was written. `
        + `Run the same command again, with --allow-dirty since the moves made so far are changes in the tree: `
        + `a moved document that still holds ${plan.from} is edited as one.`,
      );
    }
    done.push(m.to);
  }
  for (const [path, f] of plan.files) writeFileSync(resolve(root, path), f.after);
}

/** The paths of `git status --porcelain -z` entries; a rename or copy by its new path. */
export function changedPaths(entries) {
  const out = [];
  for (let i = 0; i < entries.length; i++) {
    out.push(entries[i].slice(3));
    // In -z output the original path of a rename or copy follows as its own field.
    if (/^[RC]/.test(entries[i])) i++;
  }
  return out;
}

/** The refusal for a working tree with changes, or null when the run may go on. */
export function dirtyTreeRefusal(paths, allowDirty) {
  if (paths.length === 0 || allowDirty) return null;
  const shown = paths.slice(0, 12).map((p) => `  ${p}`);
  if (paths.length > shown.length) shown.push(`  ... ${paths.length - shown.length} more`);
  return [
    `the working tree has ${paths.length} changed path(s), which would sit in the release change:`,
    ...shown,
    'Commit them or set them aside first, or pass --allow-dirty to keep them in the same change.',
  ].join('\n');
}

// ── command line ────────────────────────────────────────────────────────────

function readTree(rel) {
  try {
    return readFileSync(resolve(ROOT, rel), 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'EISDIR') return null;
    throw err;
  }
}

/**
 * Output fields of a git command that only reads. GIT_OPTIONAL_LOCKS=0 keeps
 * `git status` from refreshing the index, which takes index.lock, so a dry run
 * never blocks a concurrent git command and writes nothing under .git.
 */
function gitLines(GIT, args, separator = '\0') {
  try {
    return execFileSync(GIT, args, {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 << 20,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    }).split(separator).filter(Boolean);
  } catch (err) {
    if (err?.status === 1 && args[0] === 'grep') return [];
    throw err;
  }
}

/** The node arguments of a package.json script written as `node <file under scripts/> [args]`. */
function scriptCommand(scripts, name, extra = []) {
  const m = /^node (scripts\/[\w./-]+\.mjs)((?: [\w=.-]+)*)$/.exec(scripts[name] ?? '');
  if (!m) return null;
  return [resolve(ROOT, m[1]), ...m[2].split(' ').filter(Boolean), ...extra];
}

function run(label, argv, env = {}) {
  console.log(`\n$ ${label}`);
  const r = spawnSync(process.execPath, argv, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
  return r.status === 0;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`prepare-release: ${err.message}\n\n${USAGE}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const GIT = requireBinaryOnPath('git');
  const dirty = changedPaths(gitLines(GIT, ['status', '--porcelain', '-z']));
  const refusal = dirtyTreeRefusal(dirty, args.allowDirty);
  if (refusal !== null) {
    console.error(`prepare-release: ${refusal}`);
    process.exit(1);
  }
  const pkgText = readTree('package.json');
  const from = JSON.parse(pkgText).version;
  const to = args.version;
  let plan;
  try {
    plan = planRelease({
      read: readTree,
      listTracked: () => gitLines(GIT, ['ls-files', '-z']),
      listContaining: (needle) => gitLines(GIT, ['grep', '-l', '-z', '-F', '-e', needle]),
      listTags: () => gitLines(GIT, ['tag', '--list'], '\n'),
      from, to, date: args.date, doi: args.doi,
    });
  } catch (err) {
    console.error(`prepare-release: ${err.message}`);
    process.exit(1);
  }

  console.log(`prepare-release: ${from} -> ${to}, date ${args.date}${args.doi ? `, DOI ${args.doi}` : ''}${args.dryRun ? ' (dry run, nothing written)' : ''}`);
  if (dirty.length > 0) console.log(`note (--allow-dirty): the working tree already has ${dirty.length} changed path(s); they will sit in the same change.`);
  console.log(describePlan(plan).join('\n'));

  const scripts = JSON.parse(pkgText).scripts;
  const snapshots = from !== to;
  const steps = [
    ...(snapshots ? ['WRITE_ASCII_SNAPSHOTS=1 vitest run tests/asciiExportSnapshots.test.ts, then the same test to confirm'] : []),
    ...RELEASE_LINTS.map((l) => `npm run ${l.name}${l.args ? ` -- ${l.args.join(' ')}` : ''}${l.releaseMode && !isPrerelease(to) ? ' (OLV_GATE_MODE=release)' : ''}`),
  ];
  if (args.dryRun) {
    console.log('\nthen run');
    for (const s of steps) console.log(`  ${s}`);
    console.log('\nnext, by hand: the lines under "check by hand", `npm run evidence`, then the gate.');
    process.exit(0);
  }

  try {
    applyPlan(ROOT, plan, {
      move: (a, b) => execFileSync(GIT, ['mv', '--', a, b], { cwd: ROOT, stdio: 'inherit' }),
    });
  } catch (err) {
    console.error(`\nprepare-release: ${err.message}`);
    process.exit(1);
  }
  console.log(`\nwrote ${plan.files.size} file(s), moved ${plan.moves.length}.`);

  const failed = [];
  if (snapshots) {
    const vitest = resolve(ROOT, 'node_modules/vitest/vitest.mjs');
    const test = 'tests/asciiExportSnapshots.test.ts';
    if (!run('WRITE_ASCII_SNAPSHOTS=1 vitest run tests/asciiExportSnapshots.test.ts', [vitest, 'run', test], { WRITE_ASCII_SNAPSHOTS: '1', OLV_ALLOW_TREE_CHANGES: '1' })
      || !run('vitest run tests/asciiExportSnapshots.test.ts', [vitest, 'run', test])) {
      failed.push('ASCII export snapshots');
    }
  }
  for (const lint of RELEASE_LINTS) {
    const argv = scriptCommand(scripts, lint.name, lint.args);
    if (argv === null) {
      failed.push(`${lint.name} (not a node script in package.json)`);
      continue;
    }
    const env = lint.releaseMode && !isPrerelease(to) ? { OLV_GATE_MODE: 'release' } : {};
    if (!run(`npm run ${lint.name}${lint.args ? ` -- ${lint.args.join(' ')}` : ''}`, argv, env)) failed.push(lint.name);
  }

  console.log('');
  if (plan.review.length > 0) {
    console.log('check by hand (reads as a pre-release):');
    for (const r of plan.review) console.log(`  ${r}`);
  }
  console.log('next: `npm run evidence` regenerates docs/validation/test-evidence.json, then the gate.');
  if (failed.length > 0) {
    console.error(`\nprepare-release: the change is written; these did not pass: ${failed.join(', ')}`);
    process.exit(1);
  }
  console.log('\nprepare-release: done; every release lint above passed.');
}

if (isCliEntry(import.meta.url)) main();
