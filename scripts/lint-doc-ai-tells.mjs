#!/usr/bin/env node
/**
 * lint-doc-ai-tells.mjs: public prose avoids a fixed list of stock words,
 * chat phrases and dash punctuation.
 *
 * What fails:
 *   em-dash               U+2014 anywhere in prose, headings included
 *   double-hyphen         a spaced "--" standing in for a dash
 *   tier1-word            a word or phrase from the fixed list below
 *   chatbot-phrase        a phrase from a chat reply ("Feel free to", ...)
 *   lets-opener           a sentence that opens with "Let's"
 *   heading-emoji         an emoji in a heading
 *   escape-without-reason an escape comment that gives no reason
 *
 * What warns (printed, never fails):
 *   title-case-heading    a level 2+ heading with more than three capitalised
 *                         words that are not short function words
 *
 * What is not read: fenced code, inline code, HTML comments and tags, link
 * URLs, bare URLs, reference definitions, quoted UI strings ("Save", or the
 * curly-quoted form), citation lines (a DOI) and reference-list sections.
 * In DEPENDENCIES.md the table rows are not read.
 *
 * A line can be exempted with a trailing comment that says why:
 *
 *   A robust estimator of scale. <!-- ai-tells: allow statistics term -->
 *
 * In CITATION.cff the escape is a YAML comment: `# ai-tells: allow <reason>`.
 * An escape with no reason exempts nothing and is itself an error.
 *
 * Scope: README.md and the other root Markdown files except the licence
 * files; only the [Unreleased] section of CHANGELOG.md; .github/CONTRIBUTING.md
 * and .github/SECURITY.md; every Markdown file under docs/ except archived
 * reports, notes for a past version, generated files and licence texts; and
 * the prose fields of CITATION.cff (message, title, abstract, description,
 * keywords).
 *
 * The tree is walked from the filesystem, not asked of git, so this runs the
 * same in a checkout and in the extracted source archive.
 *
 * Usage:
 *   node scripts/lint-doc-ai-tells.mjs          # list hits, exit 1 on any error
 *   node scripts/lint-doc-ai-tells.mjs --json   # the same hits as JSON
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, relative, basename, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './lib/isCliEntry.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** The release these docs describe, as major.minor.patch ("0.7.3"). */
function currentVersion(root = ROOT) {
  try {
    const v = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    const m = /^(\d+\.\d+\.\d+)/.exec(String(v));
    if (m) return m[1];
  } catch {
    // fall through
  }
  throw new Error('lint:doc-ai-tells could not read a version from package.json');
}

// ---------------------------------------------------------------------------
// Scope
// ---------------------------------------------------------------------------

/** Root-level files read in full (CHANGELOG.md is sliced, CITATION.cff filtered). */
const EXTRA_FILES = ['.github/CONTRIBUTING.md', '.github/SECURITY.md', 'CITATION.cff'];

/** Licence and notice texts: legal wording, never edited for style. */
const LICENCE_NAME = /^(LICEN[CS]E|LICEN[CS]ING|COMMERCIAL-LICEN[CS]ING|THIRD_PARTY_NOTICES|NOTICE|COPYING)\b/i;

/** A header that marks a file as written by a script. */
const GENERATED_MARK = /Generated\.\s*Do not edit|AUTO-GENERATED|DO NOT EDIT/i;

/**
 * Whether one repository-relative path is in scope, by path alone. Content
 * checks (a generated-file header) are made by `scopeFiles`.
 */
export function isInScope(rel, version = currentVersion()) {
  const p = rel.split(sep).join('/');
  const name = basename(p);
  if (!/\.(md|cff)$/i.test(name)) return false;
  if (LICENCE_NAME.test(name)) return false;
  if (/(^|\/)upstream-licen[cs]es?(\/|$)/i.test(p)) return false;

  if (!p.includes('/')) return name.endsWith('.md') || name === 'CITATION.cff';
  if (EXTRA_FILES.includes(p)) return true;
  if (!p.startsWith('docs/')) return false;

  if (/(^|\/)archive(\/|$)/.test(p)) return false;
  if (p.startsWith('docs/validation/evidence/')) return false;

  // A file named for a release other than the current one is a past-version note.
  const semver = /v(\d+\.\d+\.\d+)/.exec(name);
  if (semver && semver[1] !== version) return false;
  const compact = /^V(\d)(\d)(\d)_/.exec(name);
  if (compact && compact.slice(1).join('.') !== version) return false;
  // Every release note that is not for the current version is history.
  if (p.startsWith('docs/releases/') && !name.includes(`v${version}`)) return false;
  return true;
}

/** Every in-scope file under `root`, repository-relative, in a stable order. */
export function scopeFiles(root = ROOT) {
  const version = currentVersion(root);
  const out = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isFile() && isInScope(entry.name, version)) out.push(entry.name);
  }
  for (const rel of EXTRA_FILES) {
    if (rel.includes('/') && existsSync(join(root, rel)) && isInScope(rel, version)) out.push(rel);
  }
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else {
        const rel = relative(root, full).split(sep).join('/');
        if (isInScope(rel, version)) out.push(rel);
      }
    }
  };
  if (existsSync(join(root, 'docs'))) walk(join(root, 'docs'));
  return [...new Set(out)]
    .filter((rel) => !isGenerated(readFileSync(join(root, rel), 'utf8')))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function isGenerated(text) {
  return GENERATED_MARK.test(text.split('\n').slice(0, 20).join('\n'));
}

// ---------------------------------------------------------------------------
// Slicing: keep line numbers, blank what is out of scope
// ---------------------------------------------------------------------------

const blank = (s) => s.replace(/[^\n]/g, ' ');

/** CHANGELOG.md with everything outside the [Unreleased] section blanked. */
export function unreleasedSection(text) {
  const lines = text.split('\n');
  let inside = false;
  return lines
    .map((line) => {
      if (/^##\s+\[/.test(line)) inside = /^##\s+\[Unreleased\]/i.test(line);
      return inside ? line : blank(line);
    })
    .join('\n');
}

/** CITATION.cff keys whose values are prose. */
const CFF_TEXT_KEYS = new Set(['message', 'title', 'abstract', 'description', 'keywords']);

/**
 * CITATION.cff with every line blanked except the values of prose keys:
 * the key itself is blanked, a block scalar's lines are kept, and the items
 * of a `keywords:` list are kept.
 */
export function cffTextOnly(text) {
  const lines = text.split('\n');
  const out = [];
  let blockIndent = -1; // indent of the key whose block or list is being read
  for (const line of lines) {
    const indent = line.length - line.trimStart().length;
    if (blockIndent >= 0) {
      if (line.trim() === '' || indent > blockIndent || (/^\s*-\s/.test(line) && indent >= blockIndent)) {
        out.push(line.trim().startsWith('#') ? blank(line) : line);
        continue;
      }
      blockIndent = -1;
    }
    const m = /^(\s*(?:-\s+)?)([A-Za-z][\w-]*):(\s*)(.*)$/.exec(line);
    if (!m || !CFF_TEXT_KEYS.has(m[2])) {
      out.push(blank(line));
      continue;
    }
    const value = m[4];
    if (value === '' || /^[>|][-+]?\s*(#.*)?$/.test(value)) {
      blockIndent = indent;
      out.push(blank(line));
    } else {
      out.push(blank(m[1] + m[2] + ':' + m[3]) + value);
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Masking: replace what is not prose with spaces, keeping offsets
// ---------------------------------------------------------------------------

const maskRe = (text, re) => text.replace(re, (m) => blank(m));

function maskFences(text) {
  const lines = text.split('\n');
  let fence = null;
  return lines
    .map((line) => {
      const open = /^\s*(`{3,}|~{3,})/.exec(line);
      if (fence) {
        if (open && open[1][0] === fence[0] && open[1].length >= fence.length && line.trim() === open[1]) fence = null;
        return blank(line);
      }
      if (open) {
        fence = open[1];
        return blank(line);
      }
      return line;
    })
    .join('\n');
}

function maskFrontMatter(text) {
  const m = /^---\n[\s\S]*?\n---\n/.exec(text);
  return m ? blank(m[0]) + text.slice(m[0].length) : text;
}

/** Inline code spans, never across a blank line. */
function maskInlineCode(text) {
  return text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (m) => (m.includes('\n\n') ? m : blank(m)));
}

/** Sections whose heading names a reference list, to the next heading at the same or a higher level. */
const REFERENCE_HEADING = /^(?:references|bibliography|citations?|works cited|how to cite|citing(?: this| openlidarviewer)?|cite(?: this)?(?: software| work)?|further reading)\b/i;

function maskReferenceSections(text) {
  const lines = text.split('\n');
  let level = 0;
  return lines
    .map((line) => {
      const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (h) {
        if (level && h[1].length <= level) level = 0;
        if (!level && REFERENCE_HEADING.test(h[2])) {
          level = h[1].length;
          return line; // the heading itself is still prose
        }
      }
      return level ? blank(line) : line;
    })
    .join('\n');
}

function maskTableRows(text) {
  return text
    .split('\n')
    .map((line) => (/^\s*\|/.test(line) ? blank(line) : line))
    .join('\n');
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

/** Tier 1 words and phrases, each with the forms it is matched in. */
const TIER1 = [
  ['delve', /\bdelv(?:e|es|ed|ing)\b/gi],
  ['tapestry', /\btapestr(?:y|ies)\b/gi],
  ['realm', /\brealms?\b/gi],
  ['paradigm', /\bparadigms?\b/gi],
  ['embark', /\bembark(?:s|ed|ing)?\b/gi],
  ['beacon', /\bbeacons?\b/gi],
  ['testament to', /\btestament to\b/gi],
  ['robust', /\brobust(?:ly|ness)?\b/gi],
  ['comprehensive', /\bcomprehensive(?:ly)?\b/gi],
  ['cutting-edge', /\bcutting[- ]edge\b/gi],
  ['leverage', /\bleverag(?:e|es|ed|ing)\b/gi],
  ['pivotal', /\bpivotal\b/gi],
  // Only the verb: "underscores the need". "Names use underscores" is a character.
  ['underscores', /\bunderscor(?:e|es|ed|ing)\s+(?=(?:the|a|an|that|this|these|those|how|why|what|its|their|our|both|each)\b)/gi],
  ['meticulous', /\bmeticulous(?:ly)?\b/gi],
  ['seamless', /\bseamless(?:ly)?\b/gi],
  ['game-changer', /\bgame[- ]chang(?:er|ers|ing)\b/gi],
  ['utilize', /\butili[sz](?:e|es|ed|ing)\b/gi],
  ['nestled', /\bnestled\b/gi],
  ['vibrant', /\bvibrant\b/gi],
  ['thriving', /\bthriving\b/gi],
  ['showcasing', /\bshowcasing\b/gi],
  ['deep dive', /\bdeep[- ]dives?\b/gi],
  ['unpack', /\bunpack(?:s|ed|ing)?\b/gi],
  ['bustling', /\bbustling\b/gi],
  ['intricate', /\bintricate(?:ly)?\b/gi],
  ['ever-evolving', /\bever[- ]evolving\b/gi],
  ['daunting', /\bdaunting\b/gi],
  ['holistic', /\bholistic(?:ally)?\b/gi],
  ['actionable', /\bactionable\b/gi],
  ['impactful', /\bimpactful\b/gi],
  ['learnings', /\blearnings\b/gi],
  ['thought leader', /\bthought[- ]leader(?:s|ship)?\b/gi],
  ['best practices', /\bbest[- ]practices?\b/gi],
  ['at its core', /\bat its core\b/gi],
  ['synergy', /\bsynerg(?:y|ies)\b/gi],
  ['interplay', /\binterplay\b/gi],
  ['in order to', /\bin order to\b/gi],
  ['due to the fact that', /\bdue to the fact that\b/gi],
  ['serves as', /\bserv(?:e|es|ed|ing) as\b/gi],
];

/** "the leverage", "more leverage": the noun, which is not the tell. */
const LEVERAGE_NOUN_BEFORE = /\b(?:the|a|an|of|more|less|no|some|any|much|enough|financial|mechanical)\s+$/i;
/** "unpack the zip": opening an archive, which is not the tell. */
const UNPACK_ARCHIVE_AFTER = /^\s+(?:\S+\s+){0,2}?(?:zip|zips|archives?|tarballs?|tar|files?|bundles?|folders?|packages?|downloads?|assets?|release)\b/i;

const CHATBOT = [
  ['I hope this helps', /\bI hope this helps\b/gi],
  ['Feel free to', /\bfeel free to\b/gi],
  ["Let's dive", /\blet['\u2019]s dive\b/gi],
  ['In this article we will', /\bin this (?:article|document|guide|page|post|section),? we will\b/gi],
  ['Great question', /\bgreat question\b/gi],
  ['As of my last update', /\bas of my last (?:update|knowledge update|training)\b/gi],
];

const LETS_OPENER = /(?:^\s*(?:[-*+]\s+|\d+[.)]\s+|>\s*|#{1,6}\s+)?|[.!?:]\s+)(?:\*\*|_)?(Let['\u2019]s)\b/g;
const EM_DASH = /\u2014/g;
const DOUBLE_HYPHEN = /(?<=^|\s)--(?=\s|$)/g;
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;

/** Short function words a sentence-case heading may still capitalise. */
const TRIVIAL = new Set(
  'a an the and or but nor of to in on for with at by from as is are be vs via per into onto than then if'.split(' '),
);

/** Capitalised words in a heading that are not function words; acronyms and mixed-case names do not count. */
function capitalisedWords(heading) {
  return heading
    .split(/\s+/)
    .map((w) => w.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, '').split('-')[0])
    .filter((w) => w && !TRIVIAL.has(w.toLowerCase()) && /^\p{Lu}\p{Ll}+(?:['\u2019]\p{Ll}+)?$/u.test(w));
}

const ESCAPE_MD = /<!--\s*ai-tells:\s*allow\b([\s\S]*?)-->/;
const ESCAPE_CFF = /#\s*ai-tells:\s*allow\b(.*)$/;

/**
 * Every hit in one document. `kind` is 'md' (default) or 'cff' (already
 * passed through cffTextOnly). `maskTables` drops Markdown table rows.
 * Returns { rule, severity, line, match, text } sorted by line.
 */
export function findAiTells(text, { kind = 'md', maskTables = false } = {}) {
  const raw = text.replace(/\r\n?/g, '\n');
  let masked = kind === 'md' ? maskInlineCode(maskFences(maskFrontMatter(raw))) : raw;

  // Escapes are read after code is masked, so one shown inside code is not live.
  const rawLines = raw.split('\n');
  const preLines = masked.split('\n');
  const escaped = new Set();
  const hits = [];
  preLines.forEach((line, i) => {
    const m = (kind === 'md' ? ESCAPE_MD : ESCAPE_CFF).exec(line);
    if (!m) return;
    const reason = m[1].replace(/^[\s:,-]+/, '').trim();
    if (reason) escaped.add(i);
    else hits.push(hit('escape-without-reason', 'error', i, m.index, m[0], rawLines[i]));
  });

  if (kind === 'md') {
    masked = maskRe(masked, /<!--[\s\S]*?-->/g);
    masked = maskReferenceSections(masked);
    if (maskTables) masked = maskTableRows(masked);
    masked = maskRe(masked, /^\s{0,3}\[[^\]\n]+\]:[^\n]*$/gm); // reference definitions and footnotes
    masked = maskRe(masked, /<\/?[A-Za-z][^<>\n]*>/g); // HTML tags and <autolinks>
    masked = masked.replace(/(\]\()([^()\s]*(?:\([^()\s]*\)[^()\s]*)*(?:\s+"[^"\n]*")?)(\))/g, (_m, a, b, c) => a + blank(b) + c);
    masked = maskRe(masked, /\bhttps?:\/\/[^\s)>\]]+/g);
    masked = maskRe(masked, /"[^"\n]{1,120}"/g);
    masked = maskRe(masked, /\u201c[^\u201d\n]{1,120}\u201d/g);
  } else {
    masked = maskRe(masked, /(^|\s)#.*$/gm);
    masked = maskRe(masked, /\bhttps?:\/\/\S+/g);
  }

  masked.split('\n').forEach((line, i) => {
    if (escaped.has(i) || !line.trim()) return;
    if (/\bdoi(?::\s*|\.org\/)10\./i.test(rawLines[i] ?? '')) return; // a citation line
    const rawLine = rawLines[i] ?? '';
    const add = (rule, severity, index, match) => hits.push(hit(rule, severity, i, index, match, rawLine));

    for (const m of line.matchAll(EM_DASH)) add('em-dash', 'error', m.index, m[0]);
    for (const m of line.matchAll(DOUBLE_HYPHEN)) add('double-hyphen', 'error', m.index, m[0]);

    for (const [term, re] of TIER1) {
      for (const m of line.matchAll(re)) {
        if (term === 'leverage' && m[0].toLowerCase() === 'leverage' && LEVERAGE_NOUN_BEFORE.test(line.slice(0, m.index))) continue;
        if (term === 'unpack' && UNPACK_ARCHIVE_AFTER.test(line.slice(m.index + m[0].length))) continue;
        add('tier1-word', 'error', m.index, m[0].trim());
      }
    }
    for (const [, re] of CHATBOT) for (const m of line.matchAll(re)) add('chatbot-phrase', 'error', m.index, m[0]);
    if (kind === 'md') {
      for (const m of line.matchAll(LETS_OPENER)) add('lets-opener', 'error', m.index + m[0].length - m[1].length, m[1]);
      const h = HEADING.exec(line);
      if (h) {
        if (EMOJI.test(h[2])) add('heading-emoji', 'error', 0, h[2].match(EMOJI)[0]);
        if (h[1].length >= 2) {
          const caps = capitalisedWords(h[2]);
          if (caps.length > 3) add('title-case-heading', 'warning', 0, caps.join(' '));
        }
      }
    }
  });

  return hits.sort((a, b) => a.line - b.line || a.col - b.col);
}

function hit(rule, severity, lineIndex, col, match, rawLine) {
  const start = Math.max(0, col - 50);
  const end = Math.min(rawLine.length, col + match.length + 50);
  const text = (start > 0 ? '...' : '') + rawLine.slice(start, end).trim() + (end < rawLine.length ? '...' : '');
  return { rule, severity, line: lineIndex + 1, col: col + 1, match, text };
}

/** Hits for one in-scope file, applying that file's slice. */
export function hitsForFile(rel, root = ROOT) {
  const text = readFileSync(join(root, rel), 'utf8');
  if (rel === 'CITATION.cff') return findAiTells(cffTextOnly(text), { kind: 'cff' });
  if (rel === 'CHANGELOG.md') return findAiTells(unreleasedSection(text));
  return findAiTells(text, { maskTables: basename(rel) === 'DEPENDENCIES.md' });
}

function main() {
  const json = process.argv.includes('--json');
  const files = scopeFiles();
  const byFile = [];
  let errorCount = 0;
  let warningCount = 0;
  for (const rel of files) {
    const hits = hitsForFile(rel);
    if (hits.length === 0) continue;
    byFile.push({ file: rel, hits });
    for (const h of hits) h.severity === 'error' ? errorCount++ : warningCount++;
  }

  if (json) {
    console.log(JSON.stringify({ files: files.length, errors: errorCount, warnings: warningCount, byFile }, null, 2));
    process.exit(errorCount > 0 ? 1 : 0);
  }

  const failingFiles = byFile.filter((f) => f.hits.some((h) => h.severity === 'error')).length;
  for (const { file, hits } of byFile) {
    console.log(`\n${file}`);
    for (const h of hits) {
      const tag = h.severity === 'warning' ? `${h.rule} (warning)` : h.rule;
      console.log(`  ${String(h.line).padStart(5)}  ${tag.padEnd(28)} ${JSON.stringify(h.match)}  ${h.text}`);
    }
  }
  if (errorCount > 0) {
    console.error(
      `\nlint:doc-ai-tells FAILED: ${errorCount} error(s) in ${failingFiles} of ${files.length} file(s), ${warningCount} warning(s).\n` +
        'Rewrite the line in plain words. Where the word is the right technical term, add\n' +
        '<!-- ai-tells: allow <reason> --> to the end of the line.',
    );
    process.exit(1);
  }
  console.log(`\nlint:doc-ai-tells OK: ${files.length} file(s), 0 errors, ${warningCount} warning(s).`);
}

if (isCliEntry(import.meta.url)) main();
