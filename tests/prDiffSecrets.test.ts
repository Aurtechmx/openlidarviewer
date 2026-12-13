/**
 * prDiffSecrets.test.ts — the pull-request secret scan reads the lines a diff
 * adds, reports each credential shape with its file, and ignores removed and
 * context lines. Fixture keys are assembled at run time so this file does not
 * itself contain one.
 */

import { describe, it, expect } from 'vitest';

// @ts-expect-error — plain .mjs script, no types
import { collectDiffSecretProblems } from '../scripts/pr-hygiene.mjs';

const awsKey = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const ghToken = 'ghp_' + 'a'.repeat(36);

const diff = (body: string) => [
  'diff --git a/tests/x.ts b/tests/x.ts',
  '--- a/tests/x.ts',
  '+++ b/tests/x.ts',
  '@@ -1,2 +1,2 @@',
  body,
].join('\n');

describe('collectDiffSecretProblems', () => {
  it('flags a credential on an added line and names the file', () => {
    const problems = collectDiffSecretProblems(diff(`+const k = '${awsKey}';`));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('tests/x.ts');
    expect(problems[0]).toContain('AWS access key id');
    expect(problems[0]).not.toContain(awsKey);
  });

  it('scans an added line that begins with two plus signs', () => {
    const problems = collectDiffSecretProblems(diff(`+++ ${ghToken}`));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('tests/x.ts');
  });

  it('ignores removed and unchanged lines', () => {
    expect(collectDiffSecretProblems(diff(`-const k = '${ghToken}';\n const j = '${ghToken}';`))).toEqual([]);
  });

  it('reports each added credential across files', () => {
    const text = diff(`+a ${awsKey}`) + '\n' + diff(`+b ${ghToken}`).replace(/tests\/x\.ts/g, 'src/y.ts');
    const problems = collectDiffSecretProblems(text);
    expect(problems).toHaveLength(2);
    expect(problems[1]).toContain('src/y.ts');
  });

  it('passes a clean diff and empty input', () => {
    expect(collectDiffSecretProblems(diff('+const token = readToken();'))).toEqual([]);
    expect(collectDiffSecretProblems('')).toEqual([]);
  });
});
