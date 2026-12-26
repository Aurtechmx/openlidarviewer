/**
 * delimitedRowWidth.test.ts: checkpoint and flight path rows with more fields than the header.
 *
 * A comma inside a value (`100,75`, `1,250.5`, `A, north`) puts every later value
 * one column on. A line with a value past the last named column is not read,
 * whatever the value is, and the reason says what to change. Empty fields at the
 * end, short rows and quoted commas are read. Point lists: wideRecords.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { guessCheckpointColumns, mapCheckpointRows, maybeSplitNumbers, readCheckpointTable, type CheckpointRow, type CheckpointTable } from '../src/validation/checkpointCsv';
import { checkpointResultsCsv, compareCheckpoints, type CheckpointGrid } from '../src/validation/checkpointTerrain';
import { checkpointSummaryProblem, summaryOf } from '../src/validation/checkpointExport';
import { checkpointSummaryLines, columnNotes } from '../src/ui/checkpointDialog';
import { readFlightPath } from '../src/io/flightPathCsv';

function table(text: string): CheckpointTable {
  const t = readCheckpointTable(text);
  if ('refusal' in t) throw new Error(t.refusal);
  return t;
}
function checkpoints(text: string): CheckpointRow[] {
  const t = table(text);
  return mapCheckpointRows(t, guessCheckpointColumns(t.header), null);
}
/** The height of each line, or why it is not read. */
const heights = (text: string): Array<number | string> => checkpoints(text).map((r) => r.problem ?? r.z);

const COMMA_FIX = 'Name every column, and write numbers with no comma inside, such as 100.75 or 1250.5.';
const wide = (found: number, named: number, fix = COMMA_FIX): string => `The line has ${found} fields and the header names ${named}. ${fix}`;
const HEAD = 'id,usage,x,y,z';

describe('a checkpoint line with a value past the last named column', () => {
  const grid: CheckpointGrid = {
    z: new Float32Array(20).fill(100), coverage: new Uint8Array(20).fill(2), cols: 20, rows: 1, cellSizeM: 1, originH1: 0, originH2: 0,
  };
  const file = (z: string): string => [HEAD, ...Array.from({ length: 20 }, (_, i) => `C${i},independent,${i + 0.5},0.5,${z}`)].join('\n');
  const compare = (text: string) => compareCheckpoints(grid, { x: 0, y: 0, z: 0 }, checkpoints(text), 0.15, 'unknown');

  it('gives no height: a decimal comma never reads 100,75 as 100', () => {
    expect(checkpoints(`${HEAD}\nC0,independent,500005.5,4000012.5,100,75\n`)).toEqual([
      { line: 2, id: 'C0', x: NaN, y: NaN, z: NaN, usage: 'independent', usageText: 'independent', stratum: null, sigma: null, problem: wide(6, 5) },
    ]);
  });

  it('is counted as not read in the comparison, the dialog lines, the results CSV and the summary', () => {
    expect(compare(file('100')).summary).toMatchObject({ rejected: 0, eligible: 20, withinTolerance: 20 });
    expect(compare(file('100.75')).summary).toMatchObject({ rejected: 0, eligible: 20, withinTolerance: 0 });

    const c = compare(file('100,75'));
    expect(c.summary).toMatchObject({ total: 20, rejected: 20, eligible: 0, returned: 0, withinTolerance: 0 });
    expect(c.summary.accuracy.status).toBe('refused');
    expect(checkpointSummaryLines(c.summary, 0.15, 'm')[0]).toBe('Checkpoints in the file: 20. Not read: 20. Outside the terrain: 0. Not independent: 0.');
    expect(checkpointResultsCsv(c.samples, c.summary, 3).split('\n')[1]).toBe(`2,C0,,,,independent,,rejected,,,,no,no,,,"${wide(6, 5)}"`);
    const s = summaryOf(c, { sourceId: 'layer-1', terrainId: `grid-${'a'.repeat(64)}`, crs: 'EPSG:32613', unit: 'm' });
    expect(checkpointSummaryProblem(s)).toBeNull();
    expect(s.counts).toMatchObject({ total: 20, rejected: 20, returnedDeclared: 0, reportedRows: 0 });
    expect(s.accuracy).toBeNull();
  });

  it('leaves the other lines of the file as they are', () => {
    const rows = checkpoints(`${HEAD}\nA,independent,1,2,3\nB,independent,1,2,3,5\nC,independent,4,5,6\n`);
    expect(rows.map((r) => [r.line, r.z, r.problem])).toEqual([[2, 3, null], [3, NaN, wide(6, 5)], [4, 6, null]]);
  });

  it.each([
    ['a header with no name for the first column', 'x,y,z', '1,500000.5,4000000.5,100.5', wide(4, 3)],
    ['a thousands separator', 'id,x,y,z', 'B,1,002.5,1,001.3,35.2', wide(6, 4)],
    ['a point number of one to three digits before x', 'station,x,y,z', '1,250.50,650.5,450.5,99.9', wide(5, 4)],
    ['a comma in the name', 'station,x,y,z', '12,5,500000.5,4000000.5,35.2', wide(5, 4)],
    ['a comma in a text before x', 'id,description,x,y,z', 'A,kerb 12,3,500000.5,4000000.5,35.2', wide(6, 5)],
    ['a comma in a remark before the usage', 'id,x,y,z,remark,usage', 'G1,650.5,450.5,95.1,painted cross, check,control', wide(7, 6)],
    ['a decimal comma before the stratum', 'id,x,y,z,depth,stratum', 'A,1.5,2.5,100.25,12,5,grass', wide(7, 6)],
    ['split coordinates with no uncertainty', 'id,x,y,z,stratum,sigma', 'C21,1,050.5,1,020.5,99.9,grass,', wide(7, 6)],
    ['a point for thousands and a decimal comma', 'id,x,y,z', 'A,500000.5,4000000.5,1.250,75', wide(5, 4)],
    ['a unit after the decimals', 'id,x,y,z', 'A,500000.5,4000000.5,100,75 m', wide(5, 4)],
    ['an exponent after the decimals', 'id,x,y,z', 'A,5,00001E+05,4,1E+06,100.5', wide(6, 4)],
    ['a split uncertainty', 'id,x,y,z,sigma', 'A,1.5,2.5,100.25,0,02', wide(6, 5)],
    ['a remark', 'id,x,y,z', 'A,500000.5,4000000.5,100.25,by the gate', wide(5, 4)],
    ['a value under an unnamed last column', 'id,x,y,z,', 'A,1.5,2.5,100.25,7', wide(5, 4)],
  ])('is not read with %s', (_, header, line, why) => {
    expect(heights(`${header}\n${line}\n`)).toEqual([why]);
  });

  it('is not read in a semicolon or tab file either, where a comma inside a number splits nothing', () => {
    for (const sep of [';', '\t']) {
      expect(heights('id,x,y,z\nA,1,2,3,4\nB,1,2,3,by the gate\nC,1,2,3\n'.replaceAll(',', sep)))
        .toEqual([wide(5, 4, 'Name every column.'), wide(5, 4, 'Name every column.'), 3]);
    }
  });

  it('takes no ID from a column that can be shifted', () => {
    expect(checkpoints('x,y,z,id\n1,2,100,75,C0\n')[0]!.id).toBe('line 2');
  });
});

describe('checkpoint lines that are read', () => {
  it('empty fields at the end of a line, in the header, or in both', () => {
    expect(heights('id,x,y,z\nA,1,2,3,\nB,1,2,3,,,\n')).toEqual([3, 3]);
    expect(heights('id,x,y,z,\nA,1,2,3,\nB,1,2,3\n')).toEqual([3, 3]);
    expect(heights('id\tx\ty\tz\t\nA\t1\t2\t3\t\t\n')).toEqual([3]);
  });

  it('a value under a named last column, whatever it is', () => {
    expect(heights('id,x,y,z,usage,remark\nA,1,2,100,check,by the gate\nB,1,2,101,check,7\n')).toEqual([100, 101]);
    expect(checkpoints('id,x,y,z,usage,remark\nA,1,2,100,check,leaning\n')[0]).toMatchObject({ id: 'A', x: 1, y: 2, usage: 'independent', problem: null });
  });

  it('a short line, with a problem only when it lacks a needed column', () => {
    expect(heights('id,x,y,z,stratum,sigma\nA,1,2,3\nB,1,2,3,grass\nC,1,2\n')).toEqual([3, 3, 'Z is not a number.']);
  });

  it('quoted commas and semicolon or tab files', () => {
    expect(heights('id,x,y,z\n"A, north",1,2,3\n')).toEqual([3]);
    expect(heights('id;x;y;z\nA, north;1;2;3\n')).toEqual([3]);
    expect(heights('id\tx\ty\tz\nA, north\t1\t2\t3\n')).toEqual([3]);
  });
});

describe('the columns guessed from a header', () => {
  const read = (header: string, line: string) => {
    const [r] = checkpoints(`${header}\n${line}\n`);
    return [r!.x, r!.y, r!.z];
  };
  it('take e, n and h only when no other name fits', () => {
    expect(read('h,m,s,x,y,z', '12,30,1,500000.5,4000000.5,100.25')).toEqual([500000.5, 4000000.5, 100.25]);
    expect(read('n,x,y,z', '7,500000.5,4000000.5,100.25')).toEqual([500000.5, 4000000.5, 100.25]);
    expect(read('id,n,e,h', 'A,4000000.5,500000.5,100.25')).toEqual([500000.5, 4000000.5, 100.25]);
    // The first of two full names, in file order.
    expect(read('Easting,Northing,x,y,z', '1.5,2.5,3.5,4.5,5.5')).toEqual([1.5, 2.5, 5.5]);
  });
  it('do the same for a flight path', () => {
    const p = readFlightPath('h,m,s,x,y,z\n12,30,1,500000.5,4000000.5,100.25\n12,30,2,500001.5,4000000.5,100.25\n');
    expect(p).toMatchObject({ points: 2, bounds: [500000.5, 4000000.5, 100.25, 500001.5, 4000000.5, 100.25] });
  });
});

describe('values that may be one number on a line that leaves out its last column', () => {
  const split = (text: string) => {
    const t = table(text);
    return maybeSplitNumbers(t, guessCheckpointColumns(t.header));
  };
  it('are named for a whole x or y with digits after it where that column has decimals', () => {
    expect(split('id,x,y,z,sigma\n1,10.5,20.5,3.2,\n2,11,5,21.5,3.3\n3,12.5,22.5,3.4,0.01\n')).toEqual([{ line: 3, first: '11', next: '5' }]);
    expect(split('id,x,y,z,remark\n1,10.5,20.5,3.2,\n2,11.5,21,5,3.3\n3,12.5,22.5,3.4,\n')).toEqual([{ line: 3, first: '21', next: '5' }]);
    expect(split('id,x,y,z,remark\n1,10,20,3.2,a\n2,11,21,3.3,b\n')).toEqual([]);
  });
  it('are named with the line: a whole height and the digits after it', () => {
    expect(split('id,x,y,z,sigma\nA,1.5,2.5,100.25,0.02\nB,3,4,100,75\nC,5,6,-7,5\n')).toEqual([
      { line: 3, first: '100', next: '75' }, { line: 4, first: '-7', next: '5' },
    ]);
    expect(split('id,x,y,z,stratum\nA,1,2,100,75\n')).toHaveLength(1);
    expect(split('id,x,y,z,sigma\nA,1,2,100,75 m\n')).toHaveLength(1);
  });
  it('are named with the line: a thousands separator in x, y or the height', () => {
    expect(split('id,x,y,z,sigma\nC21,1,050.5,900.5,99.9,\nC22,650.5,450.5,1,100.5,\n')).toEqual([
      { line: 2, first: '1', next: '050.5' }, { line: 3, first: '1', next: '100.5' },
    ]);
  });
  it('are not suspected with decimals, a zero, words, another separator or a coordinate after them', () => {
    for (const row of ['100.5,75', '100,0.02', '100,0', '100,', '100', '100,grass']) expect(split(`id,x,y,z,sigma\nA,1.5,2.5,${row}\n`), row).toEqual([]);
    expect(split('id;x;y;z;sigma\nA;1;2;100;75\n')).toEqual([]);
    expect(split('z,x,y\n100,75,20\n')).toEqual([]);
    // x of 45 and y of 123.5 with an uncertainty in centimetres.
    expect(split('id,x,y,z,sigma\nA,45,123.5,10.25,0.02\n')).toEqual([]);
  });
  it('are not looked for on a line that is not read', () => {
    expect(split('id,x,y,z,sigma\nA,1,2,100,75,3\nB,abc,2,100,75\n')).toEqual([]);
  });
});

describe('the notes on a checkpoint file before it is compared', () => {
  const notes = (text: string): string => {
    const t = table(text);
    return columnNotes(t, guessCheckpointColumns(t.header));
  };
  it('list the lines that are not read, with what to change', () => {
    expect(notes('id,x,y,z\nA,1,2,100.5\n')).toBe('');
    expect(notes('id,x,y,z\nA,1,2,100,75\nB,1,2,100.5\n')).toBe(`Line 2 is not read: it has more fields than the header names. ${COMMA_FIX}`);
    expect(notes(`id;x;y;z\n${'A;1;2;100;note\n'.repeat(1200)}`))
      .toBe('1,200 lines are not read (lines 2, 3, 4, 5, 6, 7, 8, 9, 10, 11 and 1,190 more): they have more fields than the header names. Name every column.');
  });
  it('name a pair that may be one number', () => {
    const fix = 'If that is one number, write it with no comma inside, such as 100.75 or 1250.5.';
    expect(notes('id,x,y,z,sigma\nA,5,5,100,75\n')).toBe(`Line 2 has 100,75, read as 100 and then 75. ${fix}`);
    expect(notes('id,x,y,z,sigma\nA,5.5,5.5,1,250.5\nB,5,5,100,75\nC,5,5,100.5,0.02\n'))
      .toBe(`2 lines have a pair such as 1,250.5 on line 2, read as 1 and then 250.5. ${fix}`);
  });
});

describe('a flight path row with more fields than the header names', () => {
  it('is skipped and counted, and ends the segment', () => {
    const p = readFlightPath('x,y,z\n1,1,100\n2,2,100\n3,3,100,85\n4,4,101\n5,5,101,\n');
    if ('refusal' in p) throw new Error(p.refusal);
    expect(p).toMatchObject({ points: 4, skipped: 1, skippedLines: [4] });
    expect(p.runs.map((r) => [...r])).toEqual([[1, 1, 100, 2, 2, 100], [4, 4, 101, 5, 5, 101]]);
  });

  it('never joins two flight lines when a comma moves the segment', () => {
    const p = readFlightPath('x,y,z,speed,segment\n1.5,1.5,100.5,55.5,A\n2.5,1.5,100.5,55.5,A\n2.5,900.5,100.5,55,5,B\n1.5,900.5,100.5,55.5,B\n0.5,900.5,100.5,55.5,B\n');
    if ('refusal' in p) throw new Error(p.refusal);
    expect(p.runs.map((r) => r.length / 3)).toEqual([2, 2]);
    expect(p.skippedLines).toEqual([4]);
  });

  it('is named with its lines when no path is left to draw', () => {
    const none = 'The file has no two consecutive rows with readable X, Y and Z, so there is no path to draw.';
    expect(readFlightPath('x,y,z\n10,20,100,75\n11,21,100,85\n')).toEqual({ refusal: `${none} 2 rows have more fields than the header names (lines 2, 3). ${COMMA_FIX}` });
    expect(readFlightPath('x\ty\tz\n10\t20\t100\t75\n11\t21\t100\n')).toEqual({ refusal: `${none} 1 row has more fields than the header names (line 2). Name every column.` });
    expect(readFlightPath('x,y,z\n10,20,\n11,21,100\n')).toEqual({ refusal: none });
  });
});
