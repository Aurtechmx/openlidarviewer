/**
 * sbomLint.test.ts — the SBOM describes THIS release's lockfile.
 *
 * `lint:release-sync` already checks the SBOM's root identity, which caught an
 * archive shipping an alpha.2 root. It does not check the component SET, and an
 * SBOM can carry a correct version header while listing dependencies from an
 * older release. These tests cover that gap, and pin the scoped-package case
 * that made the first version of this lint report every `@scope/pkg` as missing.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-expect-error — plain .mjs script, no types
import { collectSbomProblems } from '../scripts/lint-sbom.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const realRead = (p: string): string | null =>
  existsSync(resolve(ROOT, p)) ? readFileSync(resolve(ROOT, p), 'utf8') : null;

const problemsFor = (read: (p: string) => string | null): string[] =>
  collectSbomProblems(read).problems as string[];

/** The real tree with sbom.json swapped for a mutated copy. */
function withSbom(mutate: (sbom: Record<string, unknown>) => void) {
  const sbom = JSON.parse(realRead('sbom.json')!);
  mutate(sbom);
  return (p: string): string | null => (p === 'sbom.json' ? JSON.stringify(sbom) : realRead(p));
}

type RootLicensed = { metadata: { component: { licenses: Array<{ license: { id?: string } }> } } };

describe('lint:sbom', () => {
  it('passes on the committed SBOM', () => {
    expect(problemsFor(realRead)).toEqual([]);
  });

  it('fails when a bundled package has no generated copyright and licence entry', () => {
    const read = (p: string): string | null =>
      p === 'docs/project/THIRD_PARTY_NOTICES.md'
        ? realRead(p)!.replace('\n#### three ', '\n#### three-removed ')
        : realRead(p);
    const problems = problemsFor(read);
    expect(problems.some((p) => /no copyright and licence-text entry for "three /.test(p))).toBe(true);
  });

  it('fails when the lockfile ships a transitive package the SBOM does not list', () => {
    const lock = JSON.parse(realRead('package-lock.json')!);
    lock.packages['node_modules/three/node_modules/left-pad'] = { version: '1.3.0' };
    lock.packages['node_modules/some-dev-tool'] = { version: '2.0.0', dev: true };
    const read = (p: string): string | null => (p === 'package-lock.json' ? JSON.stringify(lock) : realRead(p));
    const problems = problemsFor(read);
    expect(problems).toContain('sbom.json does not list production package left-pad@1.3.0 from package-lock.json.');
    expect(problems.some((p) => p.includes('some-dev-tool'))).toBe(false);
  });

  it('fails when the SBOM lists a package the lockfile no longer installs for production', () => {
    const problems = problemsFor(withSbom((s) => {
      (s.components as Array<Record<string, unknown>>).push({ type: 'library', name: 'gone', version: '0.0.1' });
    }));
    expect(problems).toContain('sbom.json lists gone@0.0.1, which package-lock.json does not install for production.');
  });

  it('accepts scoped packages stored as group + name', () => {
    // Regression: CycloneDX writes "@loaders.gl/core" as group "@loaders.gl",
    // name "core". Keying on `name` alone failed every scoped dependency.
    const sbom = JSON.parse(realRead('sbom.json')!);
    const scoped = sbom.components.filter((c: { group?: string }) => c.group);
    expect(scoped.length).toBeGreaterThan(0);
    expect(problemsFor(realRead)).toEqual([]);
  });

  it('fails when the root component license is MIT on the AGPL release', () => {
    const problems = problemsFor(
      withSbom((s) => {
        (s as unknown as RootLicensed).metadata.component.licenses[0].license.id = 'MIT';
      }),
    );
    expect(problems.some((p) => /root component license/.test(p))).toBe(true);
  });

  it('fails when the root component carries a different SPDX id', () => {
    const problems = problemsFor(
      withSbom((s) => {
        (s as unknown as RootLicensed).metadata.component.licenses[0].license.id = 'GPL-3.0-only';
      }),
    );
    expect(problems.some((p) => /root component license/.test(p))).toBe(true);
  });

  it('fails when the root component has no license', () => {
    const problems = problemsFor(
      withSbom((s) => {
        delete (s as unknown as { metadata: { component: { licenses?: unknown } } }).metadata.component.licenses;
      }),
    );
    expect(problems.some((p) => /root component license/.test(p))).toBe(true);
  });

  it('fails when a direct production dependency is absent', () => {
    const problems = problemsFor(
      withSbom((s) => {
        const c = s.components as Array<{ name: string }>;
        s.components = c.filter((x) => x.name !== 'three');
      }),
    );
    expect(problems.some((p) => p.includes('three'))).toBe(true);
  });

  it('fails when a component version disagrees with the lockfile', () => {
    const problems = problemsFor(
      withSbom((s) => {
        const c = (s.components as Array<{ name: string; version: string }>).find(
          (x) => x.name === 'three',
        )!;
        c.version = '0.999.0';
      }),
    );
    expect(problems.some((p) => p.includes('three') && p.includes('0.999.0'))).toBe(true);
  });

  it('fails when DEPENDENCIES.md states other component counts than the SBOM holds', () => {
    const DEPS = 'docs/project/DEPENDENCIES.md';
    const withDeps = (edit: (text: string) => string | null) => (p: string): string | null => (p === DEPS ? edit(realRead(DEPS)!) : realRead(p));
    const { components } = JSON.parse(realRead('sbom.json')!) as { components: Array<{ components?: unknown[] }> };
    const nested = components.reduce((n, c) => n + (c.components?.length ?? 0), 0);
    const holds = `sbom.json holds ${components.length} components and ${nested} nested`;
    const counts = /\d+ components besides the root and \d+ nested in them/;
    expect(realRead(DEPS)).toMatch(counts);
    expect(problemsFor(withDeps((t) => t.replace(counts, `${components.length - 1} components besides the root and ${nested} nested in them`)))).toEqual([expect.stringContaining(holds)]);
    expect(problemsFor(withDeps((t) => t.replace(counts, `${components.length} components besides the root and ${nested + 1} nested in them`)))).toEqual([expect.stringContaining(holds)]);
    expect(problemsFor(withDeps((t) => t.replace(counts, 'many components')))).toEqual([expect.stringContaining(holds)]);
    expect(problemsFor(withDeps(() => null))).toEqual([expect.stringContaining('DEPENDENCIES.md is missing')]);
  });

  it('fails on a superseded root version', () => {
    const problems = problemsFor(
      withSbom((s) => {
        (s.metadata as { component: { version: string } }).component.version = '0.6.0-alpha.2';
      }),
    );
    expect(problems.some((p) => p.includes('root version'))).toBe(true);
  });

  it('fails on a wrong root name', () => {
    const problems = problemsFor(
      withSbom((s) => {
        (s.metadata as { component: { name: string } }).component.name = 'not-openlidarviewer';
      }),
    );
    expect(problems.some((p) => p.includes('root component name'))).toBe(true);
  });

  it('fails when bom-ref or purl does not identify this version', () => {
    const problems = problemsFor(
      withSbom((s) => {
        (s.metadata as { component: Record<string, string> }).component['bom-ref'] =
          'openlidarviewer@0.0.1';
      }),
    );
    expect(problems.some((p) => p.includes('bom-ref'))).toBe(true);
  });

  it('fails on a non-CycloneDX document', () => {
    const problems = problemsFor(
      withSbom((s) => {
        s.bomFormat = 'SPDX';
      }),
    );
    expect(problems.some((p) => p.includes('bomFormat'))).toBe(true);
  });

  it('fails on an empty component set', () => {
    const problems = problemsFor(
      withSbom((s) => {
        s.components = [];
      }),
    );
    expect(problems.some((p) => p.includes('zero components'))).toBe(true);
  });

  it('fails on unparseable JSON rather than throwing', () => {
    const read = (p: string): string | null => (p === 'sbom.json' ? '{ not json' : realRead(p));
    expect(problemsFor(read).some((p) => p.includes('not valid JSON'))).toBe(true);
  });

  it('reports a missing SBOM', () => {
    const read = (p: string): string | null => (p === 'sbom.json' ? null : realRead(p));
    expect(problemsFor(read).some((p) => p.includes('missing'))).toBe(true);
  });
});
