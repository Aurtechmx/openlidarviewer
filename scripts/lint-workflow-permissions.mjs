#!/usr/bin/env node
/**
 * lint-workflow-permissions.mjs: every job in .github/workflows/*.yml must
 * carry its own `permissions` key.
 *
 * A job with no `permissions` key takes the workflow's top-level grant, or the
 * repository default token grant when the workflow sets none. Several
 * workflows set `permissions: {}` at the top, so a job added there without its
 * own key gets no token at all, and its checkout fails only when the job first
 * runs. Elsewhere the same omission quietly hands the job whatever the top
 * level grants. Requiring the key on every job keeps each job's access stated
 * where the job is, and catches the omission in the test suite instead.
 *
 * The workflows are read as text, not parsed as YAML: the repository has no
 * YAML parser among its dependencies, and the shape checked here is fixed by
 * indentation. A job is a key one level under the top-level `jobs:` key; its
 * own keys sit one level further in, and only a `permissions:` key at exactly
 * that level counts. A `permissions` line inside a step, a `with:` block or a
 * script is deeper and is ignored.
 *
 * Run: node scripts/lint-workflow-permissions.mjs
 */

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCliEntry } from './lib/isCliEntry.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOWS = '.github/workflows';

const indentOf = (line) => line.length - line.trimStart().length;
/** Blank lines and comment-only lines carry no structure. */
const isStructural = (line) => line.trim() !== '' && !line.trimStart().startsWith('#');
const KEY = /^\s*([A-Za-z0-9_.-]+|'[^']*'|"[^"]*"):(?:\s+#.*)?\s*$/;

/**
 * The ids of the jobs in one workflow's text that have no `permissions` key.
 * @param {string} text
 * @returns {string[]}
 */
export function jobsWithoutPermissions(text) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^jobs:(?:\s+#.*)?\s*$/.test(l));
  if (start === -1) return [];

  // The block under `jobs:` ends at the next top-level key.
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (isStructural(lines[i]) && indentOf(lines[i]) === 0) { end = i; break; }
  }
  const body = [];
  for (let i = start + 1; i < end; i++) if (isStructural(lines[i])) body.push(lines[i]);
  if (body.length === 0) return [];

  const jobIndent = indentOf(body[0]);
  /** @type {{ id: string, keys: string[] }[]} */
  const jobs = [];
  let keyIndent = -1;
  for (const line of body) {
    const indent = indentOf(line);
    if (indent === jobIndent) {
      const m = KEY.exec(line);
      jobs.push({ id: m ? m[1].replace(/^['"]|['"]$/g, '') : line.trim(), keys: [] });
      keyIndent = -1;
      continue;
    }
    const job = jobs[jobs.length - 1];
    if (!job || indent < jobIndent) continue;
    // The first line under a job sets the indentation of that job's keys.
    if (keyIndent === -1) keyIndent = indent;
    if (indent !== keyIndent) continue;
    const k = /^\s*([A-Za-z0-9_-]+):/.exec(line);
    if (k) job.keys.push(k[1]);
  }
  return jobs.filter((j) => !j.keys.includes('permissions')).map((j) => j.id);
}

/**
 * Check every workflow file under .github/workflows.
 * @param {{ root?: string }} [opts]
 * @returns {{ problems: string[], checked: number }}
 */
export function collectWorkflowPermissionProblems(opts = {}) {
  const dir = resolve(opts.root ?? ROOT, WORKFLOWS);
  if (!existsSync(dir)) return { problems: [`${WORKFLOWS} not found`], checked: 0 };
  const files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort();
  const problems = [];
  for (const f of files) {
    for (const id of jobsWithoutPermissions(readFileSync(resolve(dir, f), 'utf8'))) {
      problems.push(`${WORKFLOWS}/${f}: job "${id}" has no permissions key`);
    }
  }
  return { problems, checked: files.length };
}

if (isCliEntry(import.meta.url)) {
  const { problems, checked } = collectWorkflowPermissionProblems();
  if (problems.length === 0) {
    console.log(`lint:workflow-permissions OK: every job in ${checked} workflow file(s) names its permissions.`);
    process.exit(0);
  }
  console.error('lint:workflow-permissions FAILED');
  for (const p of problems) console.error(`  • ${p}`);
  console.error('Give the job a permissions block naming what it needs, or `permissions: {}` for none.');
  process.exit(1);
}
