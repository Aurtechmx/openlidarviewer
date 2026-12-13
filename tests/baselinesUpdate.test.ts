/**
 * baselinesUpdate.test.ts: scripts/baselines-update.mjs.
 *
 * The document rewrite runs on a fixture tree under a temporary directory,
 * fed with problem lines in the exact form lint:architecture-truth prints.
 * The last block checks that the lint still prints them in that form, so a
 * change of wording there fails here instead of leaving numbers unrewritten.
 */

import { describe, it, expect } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import {
  graphRises,
  keepWatchedValues,
  missingWatched,
  monolithGrowth,
  nextMonolithBaseline,
  parseArchitectureProblems,
  planDocRewrites,
  rewriteMonolithCounts,
} from '../scripts/baselines-update.mjs';
import { useTempDirs } from './helpers/tempDirs';

const tempDir = useTempDirs();
const MAP = 'docs/architecture/architecture-map.md';
const KL = 'docs/releases/KNOWN_LIMITATIONS_v9.8.7-alpha.1.md';

const MAP_TEXT = [
  '# Architecture map',
  '',
  '| Layer | Path | Size | Role |',
  '| --- | --- | --- | --- |',
  '| Model | `src/model` | ~4.8k | `PointCloud`, layer model. Plain data. |',
  '| UI | `src/ui` | ~52k | Panels. |',
  '| Shell | `src/main.ts` | 4,156 | Wiring. A monolith under decomposition. |',
  '',
  '`src/main.ts` (4,156): the largest blocks.',
  '',
  '`src/render/Viewer.ts` (5,924): the constructor.',
  '',
  'The tree has 9 worker modules.',
  '',
].join('\n');

const KL_TEXT = [
  '## The two monoliths are still monoliths',
  '',
  '`src/main.ts` is 4,156 lines and `src/render/Viewer.ts` is 5,924, 299 lines below its v0.6.9 count of 6,223. Both fell.',
  'Fan-out is 95 for the shell, 73 for the renderer, across 1335 modules with no',
  'dependency cycles. The shell and the renderer figures are held',
  'shrink-only by `lint:module-graph`, which reads 1335 source files.',
  '',
].join('\n');

/**
 * The problem lines lint:architecture-truth prints for this fixture against
 * the new tree. The map states main.ts twice, in the table and in a section
 * header, and the lint prints one line for each.
 */
const PROBLEMS = [
  `  • ${MAP}: states src/main.ts at 4,156 lines; the tree has 4100. Update the stated current size.`,
  `  • ${MAP}: states src/main.ts at 4,156 lines; the tree has 4100. Update the stated current size.`,
  `  • ${MAP}: states src/render/Viewer.ts at 5,924 lines; the tree has 5900. Update the stated current size.`,
  `  • ${MAP}: the src/model row states a size the tree does not have; it is 5320 lines, which this table writes as "~5.3k". Update the Size cell.`,
  `  • ${KL}: states "across 1335 modules"; the module graph scans 1340. Run "npm run lint:module-graph" for the live figure.`,
  `  • ${KL}: states the shell's runtime fan-out as 95; the tree has 94.`,
  `  • ${KL}: states the renderer's runtime fan-out as 73; the tree has 71.`,
  `  • ${MAP}: states 9 worker modules; the tree has 10.`,
  '  • src/io/session.ts: something this script does not rewrite.',
];

function tree(files: Record<string, string>): string {
  const root = tempDir('olv-baselines-update-');
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const reader = (root: string) => (rel: string): string | null => {
  try {
    return readFileSync(join(root, rel), 'utf8');
  } catch {
    return null;
  }
};

describe('the document rewrite on a fixture tree', () => {
  it('moves every reported figure to the value the lint reports, and nothing else', () => {
    const root = tree({ [MAP]: MAP_TEXT, [KL]: KL_TEXT });
    const read = reader(root);
    const { files, unhandled, leftovers } = planDocRewrites({
      read,
      problems: PROBLEMS,
      monolithChanges: [
        { file: 'src/main.ts', from: 4156, to: 4100 },
        { file: 'src/render/Viewer.ts', from: 5924, to: 5900 },
      ],
      limitationsDoc: KL,
    });
    for (const [doc, f] of files) writeFileSync(join(root, doc), f.after);

    expect(read(MAP)).toBe(MAP_TEXT
      .replace('| ~4.8k |', '| ~5.3k |')
      .replace('| 4,156 |', '| 4,100 |')
      .replace('(4,156)', '(4,100)')
      .replace('(5,924)', '(5,900)')
      .replace('9 worker modules', '10 worker modules'));
    expect(read(KL)).toBe(KL_TEXT
      .replace('is 4,156 lines', 'is 4,100 lines')
      .replace('is 5,924, 299 lines below', 'is 5,900, 323 lines below')
      .replace('Fan-out is 95 for the shell, 73 for the renderer, across 1335 modules', 'Fan-out is 94 for the shell, 71 for the renderer, across 1340 modules'));
    expect(unhandled).toEqual(['src/io/session.ts: something this script does not rewrite.']);
    // The same figure in a sentence the lint does not read is listed, not changed.
    expect(leftovers).toEqual([`${KL}:6: shrink-only by \`lint:module-graph\`, which reads 1335 source files.`]);
  });

  it('reports a figure it cannot find instead of guessing', () => {
    const root = tree({ [MAP]: MAP_TEXT.replace('| 4,156 |', '| 4156 |').replace('(4,156)', '(about 4k)') });
    const { files, unhandled } = planDocRewrites({
      read: reader(root),
      problems: [`  • ${MAP}: states src/main.ts at 4,111 lines; the tree has 4100. Update the stated current size.`],
    });
    expect(files.size).toBe(0);
    expect(unhandled).toEqual([`${MAP}: could not find the stated monolith figure to rewrite`]);
  });

  it('leaves a published limitations document alone', () => {
    const root = tree({ [KL]: KL_TEXT });
    const { files } = planDocRewrites({
      read: reader(root),
      problems: [],
      monolithChanges: [{ file: 'src/main.ts', from: 4156, to: 4100 }],
      limitationsDoc: null,
    });
    expect(files.size).toBe(0);
  });

  it('keeps the plain number style and does not touch a trailing comma', () => {
    expect(rewriteMonolithCounts('`src/main.ts` is 4156 lines, `src/render/Viewer.ts` is 5,924, more.', [
      { file: 'src/main.ts', from: 4156, to: 4099 },
      { file: 'src/render/Viewer.ts', from: 5924, to: 5924 },
    ])).toBe('`src/main.ts` is 4099 lines, `src/render/Viewer.ts` is 5,924, more.');
  });

  it('rewrites each of two different stated figures for the same file', () => {
    const text = MAP_TEXT.replace('(4,156)', '(4,150)');
    const root = tree({ [MAP]: text });
    const { files, unhandled } = planDocRewrites({
      read: reader(root),
      problems: [
        `  • ${MAP}: states src/main.ts at 4,156 lines; the tree has 4100. Update the stated current size.`,
        `  • ${MAP}: states src/main.ts at 4,150 lines; the tree has 4100. Update the stated current size.`,
      ],
    });
    expect(unhandled).toEqual([]);
    expect(files.get(MAP)?.after).toBe(text.replace('| 4,156 |', '| 4,100 |').replace('(4,150)', '(4,100)'));
  });

  it('sorts the problem lines into rewrites and the rest', () => {
    const { rewrites, other } = parseArchitectureProblems(PROBLEMS);
    expect(rewrites.map((r) => r.kind)).toEqual(['monolith', 'monolith', 'monolith', 'layer', 'modules', 'shell', 'renderer', 'workers']);
    expect(rewrites[3]).toMatchObject({ doc: MAP, paths: ['src/model'], value: '~5.3k' });
    expect(other).toHaveLength(1);
  });
});

describe('nothing that grew is banked', () => {
  const lines = (counts: Record<string, number>) => (f: string) => counts[f] ?? null;
  const baseline = {
    files: { 'src/main.ts': { lines: 4156, goal: 2500 } },
    watch: { 'src/ui/AnalysePanel.ts': { lines: 3511 }, 'src/ui/Inspector.ts': { lines: 2779 } },
  };

  it('reports a monolith above its banked count', () => {
    expect(monolithGrowth(baseline, lines({ 'src/main.ts': 4161 }))).toEqual([{ file: 'src/main.ts', banked: 4156, current: 4161 }]);
    expect(monolithGrowth(baseline, lines({ 'src/main.ts': 4100 }))).toEqual([]);
  });

  it('banks a drop and keeps a watched module that grew at its banked value', () => {
    const next = nextMonolithBaseline(baseline, lines({ 'src/main.ts': 4100, 'src/ui/AnalysePanel.ts': 3550, 'src/ui/Inspector.ts': 2700 }));
    expect(next).toEqual({
      files: { 'src/main.ts': { lines: 4100, goal: 2500 } },
      watch: { 'src/ui/AnalysePanel.ts': { lines: 3511 }, 'src/ui/Inspector.ts': { lines: 2700 } },
    });
  });

  it('keeps the banked entry of a watched module that is not in the tree', () => {
    // lint:monolith-size --update writes `{}` for a watched module it cannot read.
    const written = {
      files: { 'src/main.ts': { lines: 4100, goal: 2500 } },
      watch: { 'src/ui/AnalysePanel.ts': {}, 'src/ui/Inspector.ts': { lines: 2700 } },
    };
    const pick = { map: 'watch', value: 'lines' };
    expect(missingWatched(baseline, written, pick)).toEqual([{ file: 'src/ui/AnalysePanel.ts', banked: 3511 }]);
    expect(keepWatchedValues(baseline, written, pick)).toEqual({
      files: { 'src/main.ts': { lines: 4100, goal: 2500 } },
      watch: { 'src/ui/AnalysePanel.ts': { lines: 3511 }, 'src/ui/Inspector.ts': { lines: 2700 } },
    });
    // The dry run's own computation keeps it too.
    expect(nextMonolithBaseline(baseline, lines({ 'src/main.ts': 4100, 'src/ui/Inspector.ts': 2700 })).watch['src/ui/AnalysePanel.ts']).toEqual({ lines: 3511 });
  });

  it('finds a module-graph number that rose and keeps a watched fan-out that rose', () => {
    const before = {
      edges: { 'render->ui': { runtime: 5 } },
      fanOut: { 'src/main.ts': { runtime: 95 } },
      watchFanOut: { 'src/ui/AnalysePanel.ts': { runtime: 29, modules: ['a'] }, 'src/ui/Inspector.ts': { runtime: 17, modules: ['b'] } },
      cycles: { count: 0 },
    };
    const after = {
      edges: { 'render->ui': { runtime: 6 } },
      fanOut: { 'src/main.ts': { runtime: 94 } },
      watchFanOut: { 'src/ui/AnalysePanel.ts': { runtime: 32, modules: ['a', 'c'] }, 'src/ui/Inspector.ts': { runtime: 16, modules: [] } },
      cycles: { count: 1 },
    };
    expect(graphRises(before, after)).toEqual(['render->ui: 5 -> 6 runtime edges', 'cycles: 0 -> 1']);
    expect(keepWatchedValues(before, after, { map: 'watchFanOut', value: 'runtime' }).watchFanOut).toEqual({
      'src/ui/AnalysePanel.ts': { runtime: 29, modules: ['a'] },
      'src/ui/Inspector.ts': { runtime: 16, modules: [] },
    });
  });
});

describe('lint:architecture-truth still prints the lines this script reads', () => {
  const src = readFileSync(resolve(__dirname, '../scripts/lint-architecture-truth.mjs'), 'utf8');
  it.each([
    '`${MAP}: states src/${m[1]} at ${m[2]} lines; the tree has ${expected[m[1]]}. `',
    'row states a size the tree does not have; it is ${lines} lines, `',
    '`which this table writes as "${stated}". Update the Size cell.`',
    '`${doc}: states "across ${mods[1]} modules"; the module graph scans ${modules}. `',
    "`${doc}: states the shell's runtime fan-out as ${fo[1]}; the tree has ${shell}.`",
    "`${doc}: states the renderer's runtime fan-out as ${fo[2]}; the tree has ${renderer}.`",
    '`${rel}: states ${claim[1]} worker modules; the tree has ${workers}.`',
  ])('%s', (template) => {
    expect(src).toContain(template);
  });
});
