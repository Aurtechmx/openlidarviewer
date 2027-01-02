/**
 * prepareRelease.test.ts: scripts/prepare-release.mjs on a fixture tree.
 *
 * The fixture is a small copy of the files a release bump touches, under a
 * temporary directory, at a made-up version (9.8.7-alpha.1) so the test does
 * not depend on the version the repository is at. The plan is applied there
 * and the result is read back with the pure rule functions of the lints that
 * guard those files (lint-archive-metadata, lint-sbom, releaseNotesState).
 */

import { describe, it, expect } from 'vitest';
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import {
  applyPlan,
  bumpChangelog,
  bumpCitation,
  changedPaths,
  compareVersions,
  describePlan,
  dirtyTreeRefusal,
  editJson,
  lineDiff,
  parseArgs,
  planRelease,
  replaceVersion,
} from '../scripts/prepare-release.mjs';
// @ts-expect-error - plain .mjs script, no types
import { collectMetadataProblems, parseCff } from '../scripts/lint-archive-metadata.mjs';
// @ts-expect-error - plain .mjs script, no types
import { collectSbomProblems } from '../scripts/lint-sbom.mjs';
// @ts-expect-error - plain .mjs script, no types
import { releaseNotesProblem } from '../scripts/lib/releaseNotesState.mjs';
import { useTempDirs } from './helpers/tempDirs';

const tempDir = useTempDirs();

const OLD = '9.8.7-alpha.1';
const NEW = '9.8.7';
const DATE = '2031-02-03';
const DOI = '10.5281/zenodo.777';
const PREV_DOI = '10.5281/zenodo.666';
const CONCEPT = '10.5281/zenodo.100';
const SWH = 'swh:1:snp:0000000000000000000000000000000000000000';
const ROOT_REF = `openlidarviewer@${OLD}`;

const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;

function fixtureFiles(): Record<string, string> {
  return {
    'package.json': json({ name: 'openlidarviewer', version: OLD, license: 'AGPL-3.0-only', dependencies: { dep: '^1.0.0' } }),
    'package-lock.json': json({
      name: 'openlidarviewer',
      version: OLD,
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { name: 'openlidarviewer', version: OLD, license: 'AGPL-3.0-only', dependencies: { dep: '^1.0.0' } },
        'node_modules/dep': { version: '1.0.0' },
      },
    }),
    'sbom.json': json({
      bomFormat: 'CycloneDX',
      specVersion: '1.6',
      metadata: {
        component: {
          type: 'application',
          name: 'openlidarviewer',
          version: OLD,
          'bom-ref': ROOT_REF,
          licenses: [{ license: { id: 'AGPL-3.0-only' } }],
          purl: `pkg:npm/openlidarviewer@${OLD}?vcs_url=x`,
        },
      },
      components: [{ type: 'library', name: 'dep', version: '1.0.0', 'bom-ref': `${ROOT_REF}|dep@1.0.0`, purl: 'pkg:npm/dep@1.0.0' }],
      dependencies: [
        { ref: ROOT_REF, dependsOn: [`${ROOT_REF}|dep@1.0.0`] },
        { ref: `${ROOT_REF}|dep@1.0.0`, dependsOn: [] },
      ],
    }),
    'CITATION.cff': [
      'cff-version: 1.2.0',
      'title: "OpenLiDARViewer"',
      'authors:',
      '  - given-names: "A."',
      '    family-names: "Urias"',
      '    orcid: "https://orcid.org/0000-0000-0000-0000"',
      `version: "${OLD}"`,
      'date-released: "2031-01-01"',
      'identifiers:',
      '  - type: doi',
      `    value: "${PREV_DOI}"`,
      '    description: "Version DOI for the archived v9.8.6 release"',
      '  - type: doi',
      `    value: "${CONCEPT}"`,
      '    description: "Concept DOI, resolves to the newest version"',
      '  - type: swh',
      `    value: "${SWH}"`,
      '    description: "Software Heritage snapshot"',
      '',
    ].join('\n'),
    'codemeta.json': json({
      identifier: [`https://doi.org/${CONCEPT}`, `https://doi.org/${PREV_DOI}`, `https://archive.softwareheritage.org/${SWH}`],
      version: OLD,
      softwareVersion: OLD,
      dateModified: '2031-01-01',
      datePublished: '2031-01-01',
    }),
    '.zenodo.json': json({ title: 'OpenLiDARViewer', version: OLD }),
    'CHANGELOG.md': [
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      '### Added',
      '',
      '- A new tool.',
      '',
      `## [${OLD}] - 2031-01-01`,
      '',
      'A development cut on the way to v9.8.7.',
      '',
      '## [9.8.6] - 2030-12-01',
      '',
      '### Fixed',
      '',
      '- An old fix.',
      '',
    ].join('\n'),
    'README.md': [
      '# OpenLiDARViewer',
      '',
      `The current release is **v${OLD}**, a development cut on the way to v9.8.7; the latest published release is v9.8.6 ([notes](docs/releases/RELEASE_NOTES_v9.8.6.md)). The dated history is in [CHANGELOG.md](CHANGELOG.md).`,
      '',
      `- [KNOWN_LIMITATIONS_v${OLD}.md](docs/releases/KNOWN_LIMITATIONS_v${OLD}.md): the documented limits.`,
      '',
    ].join('\n'),
    'public/sw.js': `const VERSION = 'olv-shell-${OLD}';\n// 'olv-shell-${OLD}@/a/' is a cache name.\n`,
    [`docs/releases/RELEASE_NOTES_v${OLD}.md`]: [
      `# OpenLiDARViewer v${OLD}`,
      '',
      '<!-- release-notes: draft -->',
      '',
      '**This is a development cut on the way to v9.8.7.** It has no tag.',
      '',
      `See [KNOWN_LIMITATIONS_v${OLD}.md](KNOWN_LIMITATIONS_v${OLD}.md).`,
      '',
    ].join('\n'),
    [`docs/releases/KNOWN_LIMITATIONS_v${OLD}.md`]: `# Known limitations: OpenLiDARViewer ${OLD}\n\nSome limits.\n`,
    'docs/releases/RELEASE_NOTES_v9.8.6.md': '# OpenLiDARViewer v9.8.6\n\nPublished. Next is 9.8.7-alpha.1.\n',
    [`docs-site/releases/v${OLD}.md`]: `# v${OLD}\n\nFull notes: [RELEASE_NOTES_v${OLD}.md](x/RELEASE_NOTES_v${OLD}.md).\n`,
    'docs/validation/claim-register.yaml': [
      '# The register.',
      `softwareVersion: ${OLD}`,
      'generated: 2030-10-18',
      'claims:',
      '  - claimId: MEAS-X',
      '    product: Distance',
      '    algorithm: Euclidean',
      '    algorithmVersion: v1',
      '    currentEvidenceLevel: E3_SYNTHETICALLY_VALIDATED',
      '    requiredEvidenceLevel: E5_EXTERNALLY_VALIDATED',
      '    approvedClaim: Geometric distance.',
      '',
    ].join('\n'),
    'docs-site/validation/claim-register.generated.md': `_Register last reviewed at software version **${OLD}**, dated 2030-10-18. 1 claims._\n`,
    'docs/validation/test-evidence.json': json({ version: OLD }),
    'docs/project/DEPENDENCIES.md': `| SBOM | root \`openlidarviewer@${OLD}\`, 1 components besides the root and 0 nested in them |\n`,
    'docs/project/THIRD_PARTY_NOTICES.md': '| dep | ^1.0.0 | 1.0.0 |\n\n<!-- generated:licence-texts:begin -->\n\n#### dep 1.0.0\n\nMIT\n',
  };
}

function makeTree(files: Record<string, string>): string {
  const root = tempDir('olv-prepare-release-');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

function walk(root: string, dir = root): string[] {
  return readdirSync(dir).flatMap((name) => {
    const abs = join(dir, name);
    return statSync(abs).isDirectory() ? walk(root, abs) : [relative(root, abs).split('\\').join('/')];
  });
}

function access(root: string) {
  const read = (rel: string): string | null => {
    try {
      return readFileSync(join(root, rel), 'utf8');
    } catch {
      return null;
    }
  };
  return {
    read,
    listTracked: () => walk(root),
    listContaining: (needle: string) => walk(root).filter((p) => (read(p) ?? '').includes(needle)),
  };
}

const move = (root: string) => (from: string, to: string) => {
  mkdirSync(dirname(join(root, to)), { recursive: true });
  renameSync(join(root, from), join(root, to));
};

function release(root: string, opts: { from?: string; to?: string; date?: string; doi?: string | null; tags?: string[] } = {}) {
  const tree = access(root);
  const plan = planRelease({
    ...tree,
    listTags: () => opts.tags ?? [],
    from: opts.from ?? OLD,
    to: opts.to ?? NEW,
    date: opts.date ?? DATE,
    doi: opts.doi === undefined ? DOI : opts.doi,
  });
  applyPlan(root, plan, { move: move(root) });
  return { plan, read: tree.read };
}

/** Every file under `root` with its text, for comparing two trees. */
const snapshot = (root: string) => Object.fromEntries(walk(root).sort().map((p) => [p, readFileSync(join(root, p), 'utf8')]));

describe('parseArgs', () => {
  it('reads both value spellings and the switches', () => {
    expect(parseArgs(['--version', '0.7.2', '--date=2026-12-01', '--doi', '10.5281/zenodo.1', '--dry-run'])).toMatchObject({
      version: '0.7.2', date: '2026-12-01', doi: '10.5281/zenodo.1', dryRun: true, allowDirty: false,
    });
    expect(parseArgs(['--version', '0.7.2', '--date', '2026-12-01', '--allow-dirty'])).toMatchObject({ allowDirty: true });
  });

  it('refuses a DOI that cannot be written back as it was given', () => {
    const doi = (d: string) => () => parseArgs(['--version', '0.7.2', '--date', '2026-12-01', '--doi', d]);
    // lint:archive-metadata drops trailing punctuation, so a rerun would not
    // find this DOI in codemeta.json and would add it a second time.
    expect(doi('10.5281/zenodo.1.')).toThrow(/ends in punctuation/);
    expect(doi('10.5281/zenodo.1)')).toThrow(/ends in punctuation/);
    // CITATION.cff writes the DOI inside double quotes.
    expect(doi('10.5281/zenodo"1')).toThrow(/quote/);
    expect(doi("10.5281/zenodo'1")).toThrow(/quote/);
    expect(doi('10.5281/zenodo\\1')).toThrow(/backslash/);
    expect(doi('10.5281/zenodo.1234567')).not.toThrow();
  });

  it('refuses what it cannot use', () => {
    expect(() => parseArgs(['--date', '2026-12-01'])).toThrow(/--version is required/);
    expect(() => parseArgs(['--version', '0.7', '--date', '2026-12-01'])).toThrow(/not a version/);
    expect(() => parseArgs(['--version', '0.7.2', '--date', '2026-02-30'])).toThrow(/not a calendar date/);
    expect(() => parseArgs(['--version', '0.7.2', '--date', '2026-12-01', '--doi', 'zenodo'])).toThrow(/not a DOI/);
    expect(() => parseArgs(['--version', '0.7.2-alpha.2', '--date', '2026-12-01', '--doi', '10.5281/zenodo.1'])).toThrow(/no version DOI/);
    expect(() => parseArgs(['--version', '0.7.2', '--date', '2026-12-01', '--tag'])).toThrow(/unknown argument/);
    expect(() => parseArgs(['--version', '--date', '2026-12-01'])).toThrow(/--version needs a value/);
  });
});

describe('replaceVersion', () => {
  it('replaces the whole version token only', () => {
    expect(replaceVersion('a 0.7.2-alpha.1 b 0.7.2-alpha.10 c v0.7.2-alpha.1.md d 10.7.2-alpha.1 e @0.7.2-alpha.1|', '0.7.2-alpha.1', '0.7.2'))
      .toBe('a 0.7.2 b 0.7.2-alpha.10 c v0.7.2.md d 10.7.2-alpha.1 e @0.7.2|');
    expect(replaceVersion('0.7.2 0.7.20 0.7.2-alpha.1 0.7.2.1 end 0.7.2.', '0.7.2', '0.7.3'))
      .toBe('0.7.3 0.7.20 0.7.2-alpha.1 0.7.2.1 end 0.7.3.');
  });
});

describe('planRelease on a fixture tree', () => {
  it('moves the versioned documents and rewrites every pointer to the release', () => {
    const root = makeTree(fixtureFiles());
    const { plan, read } = release(root);

    expect(plan.moves).toEqual(expect.arrayContaining([
      { from: `docs/releases/RELEASE_NOTES_v${OLD}.md`, to: `docs/releases/RELEASE_NOTES_v${NEW}.md` },
      { from: `docs/releases/KNOWN_LIMITATIONS_v${OLD}.md`, to: `docs/releases/KNOWN_LIMITATIONS_v${NEW}.md` },
      { from: `docs-site/releases/v${OLD}.md`, to: `docs-site/releases/v${NEW}.md` },
    ]));
    expect(read(`docs/releases/RELEASE_NOTES_v${OLD}.md`)).toBeNull();

    expect(JSON.parse(read('package.json')!).version).toBe(NEW);
    const lock = JSON.parse(read('package-lock.json')!);
    expect([lock.version, lock.packages[''].version]).toEqual([NEW, NEW]);
    expect(JSON.parse(read('.zenodo.json')!).version).toBe(NEW);
    expect(read('public/sw.js')).toBe(`const VERSION = 'olv-shell-${NEW}';\n// 'olv-shell-${NEW}@/a/' is a cache name.\n`);

    const notes = read(`docs/releases/RELEASE_NOTES_v${NEW}.md`)!;
    expect(notes.startsWith(`# OpenLiDARViewer v${NEW}\n\n**This is`)).toBe(true);
    expect(releaseNotesProblem(notes, 'notes', true)).toBeNull();
    expect(notes).toContain(`[KNOWN_LIMITATIONS_v${NEW}.md](KNOWN_LIMITATIONS_v${NEW}.md)`);
    expect(read(`docs-site/releases/v${NEW}.md`)).toContain(`# v${NEW}\n`);

    const readme = read('README.md')!;
    expect(readme).toContain(`The current release is **v${NEW}**. The dated history is in`);
    expect(readme).toContain(`docs/releases/KNOWN_LIMITATIONS_v${NEW}.md`);
    expect(readme).not.toContain(OLD);

    // The [Unreleased] entries become the release section, and the pre-release
    // section, which holds only its intro, goes: no pre-release section is left
    // above a release, as at v0.7.1.
    expect(read('CHANGELOG.md')).toBe([
      '# Changelog',
      '',
      '## [Unreleased]',
      '',
      `## [${NEW}] - ${DATE}`,
      '',
      '### Added',
      '',
      '- A new tool.',
      '',
      '## [9.8.6] - 2030-12-01',
      '',
      '### Fixed',
      '',
      '- An old fix.',
      '',
    ].join('\n'));
    expect(plan.notes).toContain(`CHANGELOG.md: the [${OLD}] section had no entries of its own and is removed. Its intro read: A development cut on the way to v9.8.7.`);

    // Only the version is stamped: the register's review date stays, since
    // preparing a release reviews no claim.
    expect(read('docs/validation/claim-register.yaml')).toContain(`softwareVersion: ${NEW}\ngenerated: 2030-10-18\n`);
    expect(read('docs-site/validation/claim-register.generated.md')).toContain(`software version **${NEW}**, dated 2030-10-18. 1 claims.`);

    // History and regenerated records are left alone, and the evidence is named.
    expect(read('docs/releases/RELEASE_NOTES_v9.8.6.md')).toContain('Next is 9.8.7-alpha.1.');
    expect(read('docs/validation/test-evidence.json')).toContain(OLD);
    expect(plan.untouched.map((u) => u.path).sort()).toEqual(['docs/releases/RELEASE_NOTES_v9.8.6.md', 'docs/validation/test-evidence.json']);
    expect(plan.review.some((r) => r.startsWith(`docs/releases/RELEASE_NOTES_v${NEW}.md:3: **This is a development cut`))).toBe(true);
  });

  it('leaves the metadata and the SBOM in the state their lints accept', () => {
    const root = makeTree(fixtureFiles());
    const { read } = release(root);

    const cff = read('CITATION.cff')!;
    expect(cff).toContain(`version: "${NEW}"\ndate-released: "${DATE}"`);
    expect(cff).toContain(`  - type: doi\n    value: "${DOI}"\n    description: "Version DOI for the archived v${NEW} release"\n  - type: doi\n    value: "${CONCEPT}"`);
    const codemeta = JSON.parse(read('codemeta.json')!);
    expect(codemeta.identifier).toEqual([`https://doi.org/${CONCEPT}`, `https://doi.org/${DOI}`, `https://archive.softwareheritage.org/${SWH}`]);
    expect([codemeta.dateModified, codemeta.datePublished]).toEqual([DATE, DATE]);
    const versionAndDoi = collectMetadataProblems({
      cff: parseCff(cff),
      codemeta,
      zenodo: JSON.parse(read('.zenodo.json')!),
      support: '',
      pkgVersion: NEW,
    }).filter((p: string) => /^Z[12] /.test(p));
    expect(versionAndDoi).toEqual([]);

    expect(collectSbomProblems(read).problems).toEqual([]);
    const sbom = JSON.parse(read('sbom.json')!);
    expect(sbom.dependencies[0]).toEqual({ ref: `openlidarviewer@${NEW}`, dependsOn: [`openlidarviewer@${NEW}|dep@1.0.0`] });
  });

  it('adds a DOI given late on a second run at the same version, and changes nothing else', () => {
    const root = makeTree(fixtureFiles());
    release(root, { doi: null });
    const { plan, read } = release(root, { from: NEW, to: NEW });
    expect(plan.moves).toEqual([]);
    expect([...plan.files.keys()].sort()).toEqual(['CITATION.cff', 'codemeta.json']);
    expect(plan.notes).toEqual([]);
    expect(read('CHANGELOG.md')).toContain(`## [${NEW}] - ${DATE}`);
    expect(read('CITATION.cff')!.match(/zenodo\.777/g)).toHaveLength(1);
    expect(JSON.parse(read('codemeta.json')!).identifier.filter((id: string) => id.includes('zenodo.777'))).toHaveLength(1);
    const third = planRelease({ ...access(root), from: NEW, to: NEW, date: DATE, doi: DOI });
    expect(third.files.size).toBe(0);
  });

  it('never moves the dates of a release that is dated or tagged', () => {
    const root = makeTree(fixtureFiles());
    release(root);
    const tree = access(root);
    const rerun = (date: string, tags: string[] = []) => () => planRelease({ ...tree, listTags: () => tags, from: NEW, to: NEW, date, doi: DOI });
    expect(rerun('2031-02-05')).toThrow(/CHANGELOG\.md already dates 9\.8\.7 as 2031-02-03/);
    expect(rerun(DATE, ['v9.8.6', 'v9.8.7'])).toThrow(/v9\.8\.7 is tagged/);
    expect(rerun(DATE, ['v9.8.6', 'v9.8.7-alpha.1', 'v9.8.70'])).not.toThrow();
    // A tag also stops the move from the pre-release.
    const fresh = access(makeTree(fixtureFiles()));
    expect(() => planRelease({ ...fresh, listTags: () => ['v9.8.7'], from: OLD, to: NEW, date: DATE })).toThrow(/v9\.8\.7 is tagged/);
  });

  it('refuses a published release, a different patch, a lower pre-release and a target that exists', () => {
    const files = fixtureFiles();
    const tree = access(makeTree(files));
    const plan = (from: string, to: string) => () => planRelease({ ...tree, from, to, date: DATE });
    expect(plan('9.8.6', '9.8.7')).toThrow(/a published release/);
    expect(plan(OLD, '9.9.0')).toThrow(/can become 9\.8\.7 or another 9\.8\.7 pre-release/);
    expect(plan(OLD, '9.8.7-alpha.0')).toThrow(/9\.8\.7-alpha\.0 does not come after 9\.8\.7-alpha\.1/);
    expect(plan(OLD, '9.8.7-alpha')).toThrow(/does not come after/);
    expect(plan(OLD, '9.8.7-alpha.2')).not.toThrow();
    const clash = access(makeTree({ ...files, [`docs/releases/RELEASE_NOTES_v${NEW}.md`]: 'x' }));
    expect(() => planRelease({ ...clash, from: OLD, to: NEW, date: DATE })).toThrow(/already exists/);
    expect(() => planRelease({ ...tree, from: OLD, to: NEW, date: DATE, doi: '10.5281/zenodo.7.' })).toThrow(/ends in punctuation/);
  });

  it('keeps a pre-release section with entries of its own and lists its intro for a hand check', () => {
    const files = fixtureFiles();
    files['CHANGELOG.md'] = files['CHANGELOG.md']!.replace(
      'A development cut on the way to v9.8.7.\n',
      'A development cut on the way to v9.8.7.\n\n### Fixed\n\n- An alpha fix.\n',
    );
    const root = makeTree(files);
    const { plan, read } = release(root);
    const changelog = read('CHANGELOG.md')!;
    expect(changelog).toContain(`## [${NEW}] - ${DATE}\n\n### Added\n\n- A new tool.\n\n## [${OLD}] - 2031-01-01\n\nA development cut`);
    const line = changelog.split('\n').indexOf('A development cut on the way to v9.8.7.') + 1;
    expect(plan.review).toContain(`CHANGELOG.md:${line}: A development cut on the way to v9.8.7.`);
  });

  it('prints each change and writes nothing while planning', () => {
    const root = makeTree(fixtureFiles());
    const tree = access(root);
    const plan = planRelease({ ...tree, from: OLD, to: NEW, date: DATE, doi: DOI });
    const text = describePlan(plan).join('\n');
    expect(text).toContain(`  docs/releases/RELEASE_NOTES_v${OLD}.md -> docs/releases/RELEASE_NOTES_v${NEW}.md`);
    expect(text).toContain(`  - 3:   "version": "${OLD}",\n  + 3:   "version": "${NEW}",`);
    expect(text).toContain('docs/validation/test-evidence.json: `npm run evidence` rewrites it');
    expect(tree.read('package.json')).toBe(fixtureFiles()['package.json']);
  });
});

describe('applyPlan', () => {
  it('checks every move before the first and moves nothing when one cannot be made', () => {
    const root = makeTree(fixtureFiles());
    const plan = planRelease({ ...access(root), from: OLD, to: NEW, date: DATE, doi: DOI });
    // A target that appeared after the plan was made.
    const last = plan.moves[plan.moves.length - 1]!;
    writeFileSync(join(root, last.to), 'x');
    const before = snapshot(root);
    const moved: string[] = [];
    const record = (a: string, b: string) => {
      moved.push(a);
      move(root)(a, b);
    };
    expect(() => applyPlan(root, plan, { move: record })).toThrow(/nothing was moved or written/);
    expect(moved).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  });

  it('finishes on a second run after a move failed part-way', () => {
    const clean = makeTree(fixtureFiles());
    release(clean);

    const root = makeTree(fixtureFiles());
    const first = planRelease({ ...access(root), from: OLD, to: NEW, date: DATE, doi: DOI });
    expect(first.moves.length).toBeGreaterThan(1);
    let calls = 0;
    const failLast = (a: string, b: string) => {
      calls += 1;
      if (calls === first.moves.length) throw new Error('index.lock exists');
      move(root)(a, b);
    };
    expect(() => applyPlan(root, first, { move: failLast })).toThrow(/failed \(index\.lock exists\)/);
    // The documents moved before the failure carry the new name and the old version.
    const done = first.moves.slice(0, -1).map((m) => m.to);
    for (const p of done) expect(access(root).read(p)).toContain(OLD);

    const { plan } = release(root);
    expect([...plan.resumed].sort()).toEqual([...done].sort());
    expect(describePlan(plan).join('\n')).toContain(`already moved, edited as a moved document\n  ${[...plan.resumed][0]}`);
    expect(snapshot(root)).toEqual(snapshot(clean));
  });
});

describe('the working tree check', () => {
  it('reads the paths git status -z reports, a rename by its new path', () => {
    expect(changedPaths([' M README.md', 'R  b.md', 'a.md', '?? new file.txt', 'C  d.md', 'c.md'])).toEqual(['README.md', 'b.md', 'new file.txt', 'd.md']);
  });

  it('refuses a tree with changes unless they are let in', () => {
    expect(dirtyTreeRefusal([], false)).toBeNull();
    expect(dirtyTreeRefusal(['README.md'], true)).toBeNull();
    const refusal = dirtyTreeRefusal(['README.md', 'docs/x.md'], false)!;
    expect(refusal).toMatch(/^the working tree has 2 changed path\(s\)/);
    expect(refusal).toContain('  README.md\n  docs/x.md');
    expect(refusal).toContain('--allow-dirty');
  });
});

describe('compareVersions', () => {
  it('orders versions by semver precedence', () => {
    const order = ['9.8.6', '9.8.7-alpha', '9.8.7-alpha.0', '9.8.7-alpha.1', '9.8.7-alpha.2', '9.8.7-alpha.10', '9.8.7-alpha.beta', '9.8.7-beta.1', '9.8.7-rc.1', '9.8.7', '9.8.10'];
    for (let i = 0; i < order.length; i++) {
      for (let j = 0; j < order.length; j++) {
        expect(Math.sign(compareVersions(order[i]!, order[j]!)), `${order[i]} vs ${order[j]}`).toBe(Math.sign(i - j));
      }
    }
  });
});

describe('single rewrites', () => {
  it('renames a pre-release changelog section when [Unreleased] is empty', () => {
    const text = '# Changelog\n\n## [Unreleased]\n\n## [1.2.3-alpha.1] - 2031-01-01\n\nAn alpha.\n\n### Added\n\n- x\n';
    const r = bumpChangelog(text, { from: '1.2.3-alpha.1', to: '1.2.3', date: DATE });
    expect(r.how).toBe('renamed');
    expect(r.text).toBe(`# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - ${DATE}\n\nAn alpha.\n\n### Added\n\n- x\n`);
    expect(() => bumpChangelog('# Changelog\n\n## [Unreleased]\n\n', { from: '1.2.3-alpha.1', to: '1.2.3', date: DATE })).toThrow(/no "## \[1\.2\.3\]" heading/);
  });

  it('drops a pre-release section without entries when [Unreleased] holds them, also as the last section', () => {
    const text = '# Changelog\n\n## [Unreleased]\n\n### Added\n\n- x\n\n## [1.2.3-alpha.1] - 2031-01-01\n\nAn alpha.\nMore of it.\n\n';
    const r = bumpChangelog(text, { from: '1.2.3-alpha.1', to: '1.2.3', date: DATE });
    expect(r).toEqual({
      text: `# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - ${DATE}\n\n### Added\n\n- x\n`,
      how: 'from-unreleased',
      dropped: ['An alpha.', 'More of it.'],
    });
  });

  it('refuses a second DOI for the same version', () => {
    const cff = bumpCitation(fixtureFiles()['CITATION.cff'], { version: NEW, date: DATE, doi: DOI });
    expect(() => bumpCitation(cff, { version: NEW, date: DATE, doi: '10.5281/zenodo.888' })).toThrow(/already names 10\.5281\/zenodo\.777/);
  });

  it('refuses JSON in a layout it would reformat', () => {
    expect(() => editJson('{"version": "1"}\n', 'x.json', () => {})).toThrow(/two-space JSON layout/);
  });

  it('shows two separate changes as two', () => {
    const before = ['a', 'b', 'c', 'd', 'e'].join('\n');
    const after = ['A', 'b', 'c', 'd', 'E', 'f'].join('\n');
    expect(lineDiff(before, after)).toEqual(['  - 1: a', '  + 1: A', '  - 5: e', '  + 5: E', '  + 6: f']);
  });
});
