/**
 * The known limitations say how many CI jobs block a merge. They said four
 * while `ci-green` in ci.yml needed nine, so the statement is held to the
 * workflow.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = process.cwd();
const WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

describe('the blocking CI jobs in the known limitations', () => {
  it('match the jobs ci-green needs', () => {
    const ci = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const block = ci.slice(ci.indexOf('\n  ci-green:'));
    const needs = block.match(/^\s+needs:\s*\[([^\]]+)\]/m)?.[1].split(',').map((s) => s.trim()) ?? [];
    expect(needs.length).toBeGreaterThan(0);
    const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version as string;
    const doc = join(ROOT, `docs/releases/KNOWN_LIMITATIONS_v${version}.md`);
    if (!existsSync(doc)) return;
    const text = readFileSync(doc, 'utf8');
    const heading = text.match(/^## (\w+) CI jobs block a merge.*$/im);
    if (!heading) return;
    expect(heading[1]!.toLowerCase()).toBe(WORDS[needs.length]);
    const section = text.slice(heading.index!, text.indexOf('\n## ', heading.index! + 1));
    for (const job of needs) expect(section, job).toContain(`\`${job}\``);
  });
});
