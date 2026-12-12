/**
 * A PTX file that ends inside a block, either in the block's header or before
 * the records its grid declares, is read as a truncated file: the blocks
 * before it are kept, the load warns, and every export names the file as
 * truncated. A final newline does not change that, and an explicit `0 0 0 0`
 * no-return record is a complete cell. A block with records missing from its
 * grid stops at the next block's header, which is read as a header.
 */

import { describe, expect, it } from 'vitest';
import { loadPtx } from '../src/io/loadPtx';
import { truncationOf, truncationText } from '../src/io/truncation';
import { convertCloud } from '../src/convert/convertCloud';
import { toCsv, toXyz, toPlyBytes, toObjBytes } from '../src/io/exporters';
import { pointBasisOfCloud } from '../src/export/exportProvenanceLines';
import { buildExportSummary } from '../src/export/exportSummary';
import { exportClassFacts } from '../src/ui/ExportPanel';
import type { PointCloud } from '../src/model/PointCloud';
import { PTX_INPUTS, bytesOf, ptxBlock, ptxGridBlock } from './helpers/scannerTextInputs';
import { CellState } from '../src/model/OrganizedRange';

const load = (text: string): Promise<PointCloud> => loadPtx(bytesOf(text), 'scan.ptx');

/** The XYZ the Export panel writes for the cloud, split into comment and data lines. */
function convertedXyz(cloud: PointCloud): { comments: string[]; rows: string[] } {
  const { file } = convertCloud(cloud, { format: 'xyz' });
  const lines = new TextDecoder().decode(file!.bytes).trim().split('\n');
  return { comments: lines.filter((l) => l.startsWith('#')), rows: lines.filter((l) => !l.startsWith('#')) };
}

const TRUNCATED_BASIS = 'Point basis: truncated file (1 of 2 declared points read)';

describe('PTX that ends inside its second block', () => {
  for (const name of ['partial-second-header', 'partial-second-grid', 'grid-eof-no-newline']) {
    it(`${name}: keeps the first block and records the shortfall`, async () => {
      const pc = await load(PTX_INPUTS[name]!);
      expect(pc.pointCount).toBe(1);
      expect(truncationOf(pc)).toEqual({ read: 1, declared: 2 });
      expect(pc.metadata?.loadWarnings?.some((w) => w.startsWith('Block 2: '))).toBe(true);
      const { comments, rows } = convertedXyz(pc);
      expect(rows).toEqual(['10.000 2.000 3.000']);
      expect(comments).toContain(`# ${TRUNCATED_BASIS}`);
      expect(comments.join('\n')).not.toContain('full file');
    });
  }

  it('reads the same with and without the final newline', async () => {
    const a = await load(PTX_INPUTS['partial-second-grid']!);
    const b = await load(PTX_INPUTS['grid-eof-no-newline']!);
    expect(a.metadata?.loadWarnings).toEqual(b.metadata?.loadWarnings);
    expect(a.metadata?.truncation).toEqual(b.metadata?.truncation);
    expect(Array.from(a.positions)).toEqual(Array.from(b.positions));
  });

  it('extra blank lines at the end are not grid cells', async () => {
    const pc = await load(PTX_INPUTS['partial-second-grid']! + '\n\n  \n');
    expect(truncationOf(pc)).toEqual({ read: 1, declared: 2 });
  });

  it('a header cut short says which block and how far it got', async () => {
    const pc = await load(PTX_INPUTS['partial-second-header']!);
    expect(pc.metadata?.loadWarnings).toContain(
      'Block 2: the file ends inside the block header (4 of 10 lines), so its 1×1 grid was not read.',
    );
  });

  it('a header cut before its grid size is still a partial read', async () => {
    const pc = await load(ptxBlock(10) + '1\n');
    expect(pc.pointCount).toBe(1);
    const t = truncationOf(pc);
    expect(t).not.toBeNull();
    expect(truncationText(t!)).toBe('Truncated: 1 points read before an incomplete block header');
    expect(pointBasisOfCloud(pc, null)).toBe('Point basis: truncated file (1 points read before an incomplete block header)');
    expect(pc.metadata?.loadWarnings?.some((w) => w.startsWith('Block 2: the file ends inside the block header'))).toBe(true);
  });

  it('a line after the last block that is not a header stops the read with a warning', async () => {
    const pc = await load(ptxBlock(10) + 'end of scan\n');
    expect(pc.pointCount).toBe(1);
    expect(truncationOf(pc)).not.toBeNull();
    expect(pc.metadata?.loadWarnings?.some((w) => w.startsWith('Block 2: line 12 is not a block header'))).toBe(true);
  });

  it('no-return records already read are not counted as points', async () => {
    // Block 2 declares a 2×1 grid; its one record is a no-return, then the file ends.
    const head = ['2', '1', '0 0 0', '1 0 0', '0 1 0', '0 0 1', '1 0 0 0', '0 1 0 0', '0 0 1 0', '0 0 0 1'];
    const pc = await load(ptxBlock(10) + [...head, '0 0 0 0'].join('\n') + '\n');
    expect(truncationOf(pc)).toEqual({ read: 1, declared: 2 });
    expect(pointBasisOfCloud(pc, null)).toBe(TRUNCATED_BASIS);
  });
});

describe('PTX block with records missing before the next block', () => {
  const GAP_BASIS = 'Point basis: truncated file (2 of 13 declared points read)';

  it('stops the short block at the next header and reads the next block with its own transform', async () => {
    const pc = await load(PTX_INPUTS['registered-middle-gap']!);
    expect(pc.pointCount).toBe(2);
    expect(truncationOf(pc)).toEqual({ read: 2, declared: 13 });
    expect(pc.metadata?.loadWarnings).toContain(
      'Block 1: line 12 starts the next block header after 1 of 12 declared grid cells (12×1), ' +
        'so the block is short and only part of the scan was read.',
    );
    const { comments, rows } = convertedXyz(pc);
    expect(rows).toEqual(['10.000 2.000 3.000', '1020.000 2.000 3.000']);
    expect(comments).toContain(`# ${GAP_BASIS}`);
    expect(comments.join('\n')).not.toContain('full file');
    expect(pointBasisOfCloud(pc, null)).toBe(GAP_BASIS);
  });

  it('leaves the short block\'s unread cells missing and keeps one station per block', async () => {
    const pc = await load(PTX_INPUTS['registered-middle-gap']!);
    const frames = pc.organizedRange!.frames;
    expect(frames).toHaveLength(2);
    expect(frames[0]!.diagnostics.stateCounts[CellState.VALID_RETURN]).toBe(1);
    expect(frames[0]!.diagnostics.stateCounts[CellState.SOURCE_RECORD_MISSING]).toBe(11);
    expect(frames[0]!.diagnostics.stateCounts[CellState.SOURCE_INVALID] ?? 0).toBe(0);
    expect(frames[1]!.diagnostics.stateCounts[CellState.VALID_RETURN]).toBe(1);
    const stations = pc.acquisitionStations!.stations;
    expect(stations.map((s) => s.recordRange)).toEqual([{ start: 0, end: 1 }, { start: 1, end: 2 }]);
    expect(stations[1]!.pose.worldTranslation).toEqual([1000, 0, 0]);
  });

  it('a short block followed by a header the file cuts short is partial', async () => {
    const pc = await load(ptxGridBlock(12, ['10 2 3 0.5']) + '1\n1\n1000 0 0\n1 0 0\n');
    expect(pc.pointCount).toBe(1);
    expect(truncationOf(pc)).toEqual({ read: 1, declared: 13 });
    expect(pc.metadata?.loadWarnings?.some((w) => w.startsWith('Block 2: the file ends inside the block header'))).toBe(true);
  });

  it('stops reading when what follows the short block is not a whole header', async () => {
    const broken = ['1', '1', '1000 0 0', '1 0 0', 'axis', '0 0 1', '1 0 0 0', '0 1 0 0', '0 0 1 0', '1000 0 0 1', '20 2 3 0.5'];
    const pc = await load(ptxGridBlock(12, ['10 2 3 0.5']) + broken.join('\n') + '\n');
    expect(pc.pointCount).toBe(1);
    expect(convertedXyz(pc).rows).toEqual(['10.000 2.000 3.000']);
    const t = truncationOf(pc);
    expect(t).toMatchObject({ read: 1, declared: 12, headerCut: true });
    expect(pc.metadata?.loadWarnings).toContain(
      'Block 1: line 12 starts what looks like the next block header after 1 of 12 declared grid cells (12×1), ' +
        'but the header is not complete, so reading stopped there and the rest of the file was not read.',
    );
    expect(pointBasisOfCloud(pc, null)).toBe('Point basis: truncated file (1 of 12 declared points read)');
  });

  it('a lone unreadable line inside a grid is still an unreadable cell', async () => {
    const pc = await load(ptxGridBlock(3, ['10 2 3 0.5', 'garbage', '12 2 3 0.5']));
    expect(pc.pointCount).toBe(2);
    expect(truncationOf(pc)).toBeNull();
    expect(pc.organizedRange!.frames[0]!.diagnostics.stateCounts[CellState.SOURCE_INVALID]).toBe(1);
  });
});

describe('PTX controls stay complete', () => {
  it('registered-full: both blocks read in full, the second with its own transform', async () => {
    const pc = await load(PTX_INPUTS['registered-full']!);
    expect(pc.pointCount).toBe(13);
    expect(truncationOf(pc)).toBeNull();
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
    const { comments, rows } = convertedXyz(pc);
    expect(rows[0]).toBe('10.000 2.000 3.000');
    expect(rows[12]).toBe('1020.000 2.000 3.000');
    expect(comments).toContain('# Point basis: full file (13 points)');
  });

  it('registered-only-two: two 1x1 blocks read in full', async () => {
    const pc = await load(PTX_INPUTS['registered-only-two']!);
    expect(truncationOf(pc)).toBeNull();
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
    const { comments, rows } = convertedXyz(pc);
    expect(rows).toEqual(['10.000 2.000 3.000', '1020.000 2.000 3.000']);
    expect(comments).toContain('# Point basis: full file (2 points)');
  });

  it('an explicit 0 0 0 0 record is a no-return cell, not a truncation', async () => {
    const pc = await load(PTX_INPUTS['genuine-no-return']!);
    expect(pc.pointCount).toBe(1);
    expect(truncationOf(pc)).toBeNull();
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
    expect(convertedXyz(pc).comments).toContain('# Point basis: full file (1 points)');
  });

  it('two complete blocks read in full with no warning', async () => {
    const pc = await load(PTX_INPUTS['two-rgb']!);
    expect(pc.pointCount).toBe(2);
    expect(truncationOf(pc)).toBeNull();
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
  });
});

describe('every point export route names a truncated PTX', () => {
  it('quick XYZ, CSV, PLY and OBJ carry the truncated point basis', async () => {
    const pc = await load(PTX_INPUTS['partial-second-grid']!);
    const dec = (b: Uint8Array): string => new TextDecoder().decode(b);
    expect(toXyz(pc)).toContain(`# ${TRUNCATED_BASIS}\n`);
    const csv = toCsv(pc).split('\n');
    expect(csv[0]).toMatch(/^x,y,z,.*source_points,read_points,sample_points,kept_points,point_kind,selection$/);
    expect(csv[1]).toContain(TRUNCATED_BASIS);
    expect(dec(toPlyBytes(pc))).toContain(`comment ${TRUNCATED_BASIS}\n`);
    expect(dec(toObjBytes(pc))).toContain(`# ${TRUNCATED_BASIS}\n`);
  });

  it('a complete PTX gets no truncated line', async () => {
    const pc = await load(PTX_INPUTS['two-rgb']!);
    expect(toXyz(pc)).not.toContain('truncated');
  });

  it('the Export panel summary names the file as truncated', async () => {
    const pc = await load(PTX_INPUTS['partial-second-header']!);
    const facts = exportClassFacts(pc);
    expect(facts.truncation).toEqual({ read: 1, declared: 2 });
    const s = buildExportSummary({ pointCount: pc.pointCount, format: 'xyz', crsMode: 'keep', truncation: facts.truncation });
    expect(s.basisLabel).toBe(TRUNCATED_BASIS);
  });

  it('the Export panel summary is unchanged for a complete file', () => {
    const s = buildExportSummary({ pointCount: 5, format: 'xyz', crsMode: 'keep', truncation: null });
    expect(s.basisLabel).toBe('Point basis: full file (5 points)');
  });
});
