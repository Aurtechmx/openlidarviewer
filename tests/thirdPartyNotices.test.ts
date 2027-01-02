/**
 * thirdPartyNotices.test.ts: the generated copyright and licence-text section.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
// @ts-expect-error plain .mjs script, no types
import { buildBlock, copyrightLines, spliceBlock, UPSTREAM_LICENCE, BEGIN, END, BINARY_ONLY } from '../scripts/gen-third-party-notices.mjs';

const ROOT = resolve(__dirname, '..');

const MIT = 'MIT License\n\nCopyright (c) 2020 Someone\n\nPermission is hereby granted, free of charge.\nThe above copyright notice and this permission notice shall be included.';
const APACHE = 'Apache License\n                           Version 2.0, January 2004\n\n"Licensor" shall mean the copyright owner.\n(c) You must retain';

describe('gen-third-party-notices', () => {
  it('keeps copyright statements and drops licence boilerplate', () => {
    expect(copyrightLines(MIT)).toEqual(['Copyright (c) 2020 Someone']);
    expect(copyrightLines(APACHE)).toEqual([]);
  });

  it('reproduces each distinct text once and lists every package under it', () => {
    const { block, missing } = buildBlock(
      [
        { name: 'a', version: '1.0.0', licence: 'MIT' },
        { name: 'b', version: '2.0.0', licence: 'MIT' },
        { name: 'c', version: '3.0.0', licence: 'Apache-2.0' },
        { name: 'd', version: '4.0.0', licence: 'Apache-2.0' },
      ],
      (name: string) =>
        ({
          a: { licences: [{ file: 'LICENSE', text: MIT }], notices: [] },
          b: { licences: [{ file: 'LICENSE', text: MIT }], notices: [] },
          c: { licences: [{ file: 'LICENSE', text: APACHE }], notices: [{ file: 'NOTICE', text: 'Copyright 2024 C Org' }] },
          d: { licences: [], notices: [] },
        })[name] ?? null,
    );
    expect(missing).toEqual([]);
    expect(block.match(/Permission is hereby granted/g)).toHaveLength(1);
    expect(block).toContain('Applies to: a 1.0.0, b 2.0.0.');
    expect(block).toContain('#### NOTICE file of c 3.0.0 (NOTICE)');
    expect(block).toContain('- Copyright 2024 C Org');
    // A package with no licence file gets the standard text of its licence.
    expect(block).toMatch(/#### d 4\.0\.0\n\nLicence: Apache-2\.0\. Text: T2\. The published package ships no licence file/);
  });

  it('names the upstream licence file and keeps its copyright lines', () => {
    const { block } = buildBlock([{ name: '@scope/e', version: '5.0.0', licence: 'MIT' }], () => ({
      licences: [{ file: 'docs/project/upstream-licences/scope-LICENSE.txt', text: MIT }],
      notices: [],
      upstream: 'docs/project/upstream-licences/scope-LICENSE.txt',
    }));
    expect(block).toContain(
      'Licence: MIT. Text: T1. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/scope-LICENSE.txt.',
    );
    expect(block).toContain('- Copyright (c) 2020 Someone');
  });

  it('keeps a committed upstream licence file, with a copyright line, for every listed scope', () => {
    for (const u of UPSTREAM_LICENCE as { scope: string; file: string }[]) {
      expect(u.scope).toMatch(/^@[a-z0-9.-]+\/$/);
      const text = readFileSync(join(ROOT, u.file), 'utf8');
      expect(copyrightLines(text).length, u.file).toBeGreaterThan(0);
    }
  });

  it('reports a package that is not installed', () => {
    const { missing } = buildBlock([{ name: 'gone', version: '1.0.0', licence: 'MIT' }], () => null);
    expect(missing).toEqual(['gone']);
  });

  it('treats as binary-only exactly the canvas platform builds the lockfile installs', () => {
    // A pdf.js update that adds a platform build must add it here too, after checking its tarball.
    const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, unknown> };
    const builds = Object.keys(lock.packages).filter((k) => /node_modules\/@napi-rs\/canvas-/.test(k)).map((k) => k.slice(k.lastIndexOf('node_modules/') + 'node_modules/'.length));
    expect([...(BINARY_ONLY as Set<string>)].sort()).toEqual(builds.sort());
  });

  it('lists every production package of the lockfile by name and version, a second copy under another package included', () => {
    const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { version: string; dev?: boolean }> };
    const at = 'node_modules/';
    const installed = Object.entries(lock.packages).filter(([k, e]) => k.includes(at) && !e.dev).map(([k, e]) => `${k.slice(k.lastIndexOf(at) + at.length)} ${e.version}`);
    const doc = readFileSync(join(ROOT, 'docs/project/THIRD_PARTY_NOTICES.md'), 'utf8');
    const list = doc.slice(doc.indexOf('### Complete bundled set'), doc.indexOf('## Vendored font'));
    const listed = [...list.matchAll(/^- (\S+ \d[\w.-]*\w)/gm)].map((m) => m[1]);
    expect(listed.sort()).toEqual(installed.sort());
    // The count beside each licence is the number of packages under it.
    for (const [, n, items] of list.matchAll(/\((\d+) packages?\):\n\n((?:- .*\n)+)/g)) expect(items!.trim().split('\n')).toHaveLength(Number(n));
  });

  it('has LICENSING.md name every production package under another licence than MIT, the fonts aside', () => {
    const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')) as { packages: Record<string, { license?: string; dev?: boolean }> };
    const at = 'node_modules/';
    const others = Object.entries(lock.packages).filter(([k, e]) => k.includes(at) && !e.dev && !['MIT', 'OFL-1.1'].includes(e.license ?? '')).map(([k]) => k.slice(k.lastIndexOf(at) + at.length));
    const page = readFileSync(join(ROOT, 'LICENSING.md'), 'utf8');
    expect(others.length).toBeGreaterThan(0);
    expect(others.filter((name) => !page.includes(name))).toEqual([]);
  });

  it('replaces only the text between the markers', () => {
    const doc = `head\n\n${BEGIN}\nold\n${END}\ntail\n`;
    expect(spliceBlock(doc, `${BEGIN}\nnew\n${END}`)).toBe(`head\n\n${BEGIN}\nnew\n${END}\ntail\n`);
  });
});
