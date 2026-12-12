/**
 * docAiTells.test.ts: the public-prose word and punctuation check.
 *
 * Each rule is shown firing on a sample, and staying quiet on the same text
 * inside a fenced code block, inside inline code, and on a line carrying the
 * escape comment with a reason. The scope tests pin which files are read, so a
 * past-version note or a generated file cannot slip into the list.
 */
import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import {
  findAiTells,
  unreleasedSection,
  cffTextOnly,
  isInScope,
  scopeFiles,
} from '../scripts/lint-doc-ai-tells.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EM = '\u2014';

type Hit = { rule: string; severity: string; line: number; match: string };
const rules = (text: string): string[] => (findAiTells(text) as Hit[]).map((h) => h.rule);
const errors = (text: string): Hit[] => (findAiTells(text) as Hit[]).filter((h) => h.severity === 'error');

/** One sample per rule, each a line that should fail. */
const SAMPLES: [rule: string, line: string][] = [
  ['em-dash', `The grid is fixed ${EM} it never moves.`],
  ['double-hyphen', 'The grid is fixed -- it never moves.'],
  ['tier1-word', 'A robust filter removes the outliers.'],
  ['tier1-word', 'We delve into the header.'],
  ['tier1-word', 'The step is done in order to keep the grid.'],
  ['tier1-word', 'The panel serves as the entry point.'],
  ['tier1-word', 'The viewers leverage the GPU.'],
  ['chatbot-phrase', 'Feel free to open an issue.'],
  ['chatbot-phrase', 'I hope this helps with the export.'],
  ['chatbot-phrase', 'In this article, we will cover the export.'],
  ['lets-opener', "Let's open the file first."],
  ['heading-emoji', '## \u{1F680} Getting started'],
];

describe('each rule fires on a sample', () => {
  for (const [rule, line] of SAMPLES) {
    it(`${rule}: ${line}`, () => {
      expect(rules(line)).toContain(rule);
    });
  }

  it('flags a title-case subheading as a warning, not an error', () => {
    const hits = findAiTells('## How The Release Gate Works') as Hit[];
    expect(hits.map((h) => h.rule)).toEqual(['title-case-heading']);
    expect(hits[0].severity).toBe('warning');
  });

  it('leaves a sentence-case subheading and the top title alone', () => {
    expect(rules('## How the release gate works')).toEqual([]);
    expect(rules('# The Open LiDAR Viewer User Guide')).toEqual([]);
    expect(rules('## Open a COPC file in Safari on iOS')).toEqual([]);
  });

  it('reports the line number of the hit', () => {
    const hits = findAiTells(`clean\nclean\nA robust filter.`) as Hit[];
    expect(hits[0].line).toBe(3);
  });
});

describe('each rule stays quiet inside code and on an escaped line', () => {
  for (const [rule, line] of SAMPLES) {
    it(`${rule} in a fenced block`, () => {
      expect(rules(`Text.\n\n\`\`\`text\n${line}\n\`\`\`\n`)).toEqual([]);
      expect(rules(`Text.\n\n~~~\n${line}\n~~~\n`)).toEqual([]);
    });

    if (rule !== 'heading-emoji') {
      it(`${rule} in inline code`, () => {
        expect(rules(`Run \`${line}\` to see it.`)).toEqual([]);
      });
    }

    it(`${rule} with the escape comment and a reason`, () => {
      expect(rules(`${line} <!-- ai-tells: allow quoted from a standard -->`)).toEqual([]);
    });
  }

  it('an escape with no reason does not exempt the line and is itself an error', () => {
    const got = rules('A robust filter. <!-- ai-tells: allow -->');
    expect(got).toContain('tier1-word');
    expect(got).toContain('escape-without-reason');
  });

  it('an escape exempts only its own line', () => {
    const text = 'A robust filter. <!-- ai-tells: allow statistics term -->\nA robust filter.';
    expect((findAiTells(text) as Hit[]).map((h) => h.line)).toEqual([2]);
  });
});

describe('what it leaves alone', () => {
  it('a link URL', () => {
    expect(rules('See [the guide](https://example.org/robust--in-order-to).')).toEqual([]);
    expect(rules('[guide]: https://example.org/delve')).toEqual([]);
    expect(rules('<https://example.org/seamless>')).toEqual([]);
  });

  it('a quoted UI string', () => {
    expect(rules('Press "Leverage the GPU" to switch.')).toEqual([]);
    expect(rules('The button reads \u201cIn order to save\u201d.')).toEqual([]);
  });

  it('a reference list and a DOI citation line', () => {
    expect(rules('## References\n\n- Smith (2020). A robust estimator. J. Stat.\n')).toEqual([]);
    expect(rules('Huber, P. A robust estimator. doi:10.1000/182')).toEqual([]);
  });

  it('a CLI flag, a table rule and a horizontal rule', () => {
    expect(rules('| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n')).toEqual([]);
    expect(rules('Pass --serial to run one at a time.')).toEqual([]);
  });

  it('a noun use of leverage and of underscores, and unpacking an archive', () => {
    expect(rules('The lever gives more leverage.')).toEqual([]);
    expect(rules('File names use underscores for spaces.')).toEqual([]);
    expect(rules('Unpack the zip into a folder.')).toEqual([]);
  });

  it('but flags the verb forms', () => {
    expect(rules('This underscores the need for a check.')).toContain('tier1-word');
    expect(rules('Before you unpack the idea, read the spec.')).toContain('tier1-word');
  });

  it('an HTML comment', () => {
    expect(rules('<!-- a robust note in order to remember -->')).toEqual([]);
  });

  it('a Let\'s inside a sentence is not an opener', () => {
    expect(rules("The tool says let's go when it is ready.")).not.toContain('lets-opener');
    expect(rules("Done. Let's go on.")).toContain('lets-opener');
    expect(rules("- Let's start with the header.")).toContain('lets-opener');
  });

  it('a heading with a copyright sign is not an emoji heading', () => {
    expect(rules('## Licence \u00a9 2026')).toEqual([]);
  });
});

describe('the CHANGELOG and CITATION.cff slices', () => {
  it('reads only the [Unreleased] section of the CHANGELOG, keeping line numbers', () => {
    const text = `# Changelog\n\n## [Unreleased]\n\nA robust fix.\n\n## [0.7.1] - 2026-11-11\n\nA robust old fix.\n`;
    const sliced = unreleasedSection(text);
    const hits = errors(sliced);
    expect(hits).toHaveLength(1);
    expect(hits[0].line).toBe(5);
  });

  it('reads only the text fields of CITATION.cff', () => {
    const cff = [
      'cff-version: 1.2.0',
      'message: "Please cite this in order to credit it."',
      'repository-code: "https://example.org/robust"',
      'abstract: >-',
      '  A viewer that is robust',
      '  on phones.',
      'keywords:',
      '  - seamless streaming',
      'license: AGPL-3.0-only',
    ].join('\n');
    const hits = findAiTells(cffTextOnly(cff), { kind: 'cff' }) as Hit[];
    expect(hits.map((h) => h.line).sort()).toEqual([2, 5, 8]);
  });

  it('a quoted CITATION.cff value is still read as prose', () => {
    const hits = findAiTells(cffTextOnly('title: "A seamless viewer"'), { kind: 'cff' }) as Hit[];
    expect(hits.map((h) => h.rule)).toEqual(['tier1-word']);
  });
});

describe('scope', () => {
  it('reads current docs and leaves out past, archived, generated and licence files', () => {
    expect(isInScope('README.md')).toBe(true);
    expect(isInScope('docs/governance/REVIEWER_QUICKSTART.md')).toBe(true);
    expect(isInScope('.github/CONTRIBUTING.md')).toBe(true);
    expect(isInScope('.github/SECURITY.md')).toBe(true);
    expect(isInScope('docs/USER_GUIDE.md')).toBe(true);
    expect(isInScope('docs/architecture/float64-transform.md')).toBe(true);
    expect(isInScope('docs/releases/RELEASE_NOTES_v0.7.2.md')).toBe(true);
    expect(isInScope('docs/releases/KNOWN_LIMITATIONS_v0.7.2-alpha.1.md')).toBe(true);

    expect(isInScope('docs/releases/RELEASE_NOTES_v0.7.1.md')).toBe(false);
    expect(isInScope('docs/releases/V070_IMPLEMENTATION_LEDGER.md')).toBe(false);
    expect(isInScope('docs/releases/archive/RELEASE_NOTES_v0.6.9.md')).toBe(false);
    expect(isInScope('docs/release/ERRATUM_v0.6.2.md')).toBe(false);
    expect(isInScope('docs/validation/evidence/release-gate-v0.6.3/summary.md')).toBe(false);
    expect(isInScope('docs/project/THIRD_PARTY_NOTICES.md')).toBe(false);
    expect(isInScope('docs/upstream-licences/proj.md')).toBe(false);
    expect(isInScope('LICENSE.md')).toBe(false);
  });

  it('finds files in the tree, including the ones directly in docs/', () => {
    const files = scopeFiles(ROOT) as string[];
    expect(files).toContain('README.md');
    expect(files).toContain('CHANGELOG.md');
    expect(files).toContain('CITATION.cff');
    expect(files).toContain('docs/USER_GUIDE.md');
    expect(files.some((f) => f.startsWith('docs/architecture/'))).toBe(true);
    expect(files.some((f) => f.includes('/archive/'))).toBe(false);
    expect(files).not.toContain('docs/releases/V070_CURRENT_STATUS.md');
  });
});
