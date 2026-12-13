#!/usr/bin/env node
/**
 * lint-doc-narration.mjs
 *
 * Holds shipped documentation to the same rule as a pull request body: say
 * what the software does, not how the change was arrived at.
 *
 * `pr-hygiene` enforces this on PR bodies and commit messages. Documentation
 * goes into the source archive, so it is held to the same patterns here.
 *
 * The patterns are imported from `pr-hygiene` rather than restated. A second
 * copy would be free to drift, and the rule a reviewer is held to and the rule
 * a document is held to should not be able to disagree.
 *
 * Scope is every Markdown file under docs/. There is no list of exceptions,
 * so a new violation is the only way it fails.
 *
 * What this does NOT check is style. Whether prose reads as machine-written is
 * a judgement about rhythm and vocabulary, and a hard gate on it would fail on
 * ordinary technical writing. This gate catches only constructions that are
 * hard to write by accident when describing software.
 *
 * Exit 0 = clean; exit 1 = a document narrates its own authoring.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NARRATION_PATTERNS } from './pr-hygiene.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/**
 * Every Markdown file under docs/, at any depth.
 *
 * Walked from the filesystem rather than asked of git, for two reasons. A
 * glob of `docs/**\/*.md` matches only files at least one directory deep, so
 * it skips the documents directly in docs/. And `git ls-files` works only in
 * a checkout, while the published source archive has the documents and no
 * repository around them. A walk gives the same answer in both trees.
 */
function docsInTree() {
  const out = [];
  const walk = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      throw new Error(`could not read ${dir}: ${err.message}`);
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.md')) out.push(relative(ROOT, full));
    }
  };
  walk(join(ROOT, 'docs'));
  return out;
}

/** Narration hits in one document, with the line each sits on. */
export function narrationIn(text) {
  const found = [];
  for (const pattern of NARRATION_PATTERNS) {
    const flags = pattern.re.flags.includes('g') ? pattern.re.flags : `${pattern.re.flags}g`;
    const re = new RegExp(pattern.re.source, flags);
    for (const match of text.matchAll(re)) {
      const line = text.slice(0, match.index).split('\n').length;
      found.push({ id: pattern.id, why: pattern.why, line, text: match[0].trim() });
    }
  }
  return found.sort((a, b) => a.line - b.line);
}

const files = docsInTree();
const problems = [];
// Counted rather than assumed. A read that silently failed would let this
// gate pass by inspecting nothing, which is the failure a lint cannot have:
// it reports success in the same words as a clean tree.
let scanned = 0;
for (const file of files) {
  let text;
  try {
    text = readFileSync(join(ROOT, file), 'utf8');
  } catch (err) {
    problems.push(`${file}: could not be read (${(err && err.code) || 'unknown'})`);
    continue;
  }
  scanned += 1;
  for (const hit of narrationIn(text)) {
    problems.push(`${file}:${hit.line} [${hit.id}] ${hit.why} ("${hit.text.slice(0, 60)}")`);
  }
}

if (files.length > 0 && scanned === 0) {
  console.error('lint:doc-narration FAILED\n\n  • listed documents but read none of them');
  process.exit(1);
}

if (problems.length > 0) {
  console.error('lint:doc-narration FAILED\n');
  for (const p of problems) console.error(`  • ${p}`);
  console.error(
    '\nShipped documentation describes the software, not how it came to be written.'
    + '\nThese patterns are the ones pr-hygiene applies to a PR body; the same rule holds here.',
  );
  process.exit(1);
}

console.log(
  `lint:doc-narration OK — ${scanned} document(s) read under docs/, `
  + 'no account of authoring in any of them.',
);
