/**
 * The profile re-run notes match the committed files: every scatter station
 * that differs between the study's reference and the 2026-12-09 re-run is
 * named, with the tool versions of both runs, and the ground-first re-run
 * note gives its example fall as old against new values from the two result
 * files.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const DIR = 'validation/cross-implementation/profile';
const read = (p: string): string => readFileSync(p, 'utf8');

function differingStations(): number[] {
  const rows = (p: string): Map<string, string> => new Map(
    read(p).trim().split('\n').slice(1).map((l) => [l.split(',')[0]!, l]),
  );
  const a = rows(join(DIR, 'profile-scatter__profile.csv'));
  const b = rows(join(DIR, 'rerun-2026-12-09', 'profile-scatter__profile.csv'));
  return [...a.keys()].filter((k) => a.get(k) !== b.get(k)).map(Number);
}

function versions(p: string): { gdal: string; r: string } {
  const j = JSON.parse(read(p)) as { geometry: { gdal: string }; statistic: { version: string } };
  return { gdal: /GDAL (\S+)/.exec(j.geometry.gdal)![1]!, r: /R version (\S+)/.exec(j.statistic.version)![1]! };
}

describe('profile re-run description', () => {
  const stations = differingStations();
  const study = versions(join(DIR, 'reference-runs-profile.json'));
  const rerun = versions(join(DIR, 'rerun-2026-12-09', 'reference-runs-profile.json'));

  it('the scatter re-run differs at stations 0, 216, 217, 221 and 240', () => {
    expect(stations).toEqual([0, 216, 217, 221, 240]);
    expect([study, rerun]).toEqual([{ gdal: '3.13.1', r: '4.4.1' }, { gdal: '3.13.3', r: '4.6.1' }]);
  });

  const docs = {
    README: read(join(DIR, 'README.md')),
  };
  for (const [name, text] of Object.entries(docs)) {
    it(`the ${name} names every station that moved and both runs' tool versions`, () => {
      expect(text).not.toMatch(/only (at )?stations 0 and 240/);
      expect(text).not.toMatch(/differ only at stations 0 and 240/);
      for (const s of [216, 217, 221]) expect(text).toContain(String(s));
      for (const v of [study.gdal, study.r, rerun.gdal, rerun.r]) expect(text).toContain(v);
    });
  }

  it('the cross-implementation table names the versions of the re-run the test reads', () => {
    const row = read('docs/validation/cross-implementation.md').split('\n').find((l) => l.startsWith('| `MEAS-PROFILE`'))!;
    expect(row).toContain(`R ${rerun.r}`);
    expect(row).toContain(`GDAL ${rerun.gdal}`);
  });
});

describe('ground-first re-run note', () => {
  type Table = Record<string, Record<string, Record<string, { E: number; H: number }>>>;
  const load = (f: string): Table => (JSON.parse(read(join('tests/fixtures/profile-paired', f))) as { table: Table }).table;
  const before = load('results.json').flat!.filter!;
  const after = load('results-2026-12-09.json').flat!.filter!;
  const note = read('validation/protocols/profile-ground-first-paired-v1-result.md').replace(/\s+/g, ' ');

  it('gives the flat filter fall as old to new values for each rule', () => {
    const f = (x: number): string => x.toFixed(3);
    const allReturns = `all-returns: \`E\` ${f(before['all-returns']!.E)} to ${f(after['all-returns']!.E)}, \`H\` ${f(before['all-returns']!.H)} to ${f(after['all-returns']!.H)}`;
    const groundFirst = `\`ground-first\`: \`E\` ${f(before['ground-first']!.E)} to ${f(after['ground-first']!.E)}, \`H\` ${f(before['ground-first']!.H)} to ${f(after['ground-first']!.H)}`;
    expect(allReturns).toBe('all-returns: `E` 0.214 to 0.168, `H` 0.234 to 0.191');
    expect(note).toContain(allReturns);
    expect(note).toContain(groundFirst);
    expect(note).not.toContain('`E` 0.168 against 0.222, `H` 0.191 against 0.244');
  });
});
