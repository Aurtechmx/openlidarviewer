/**
 * A PTS file whose count line declares more points than its body holds is a
 * partial source. The shortfall is recorded as a truncation, so the shared
 * export basis says how many of the declared points were read instead of
 * calling the points read the full file.
 */
import { describe, expect, it } from 'vitest';
import { loadPts } from '../src/io/loadPts';
import { truncationOf } from '../src/io/truncation';
import { convertCloud } from '../src/convert/convertCloud';
import { toXyz } from '../src/io/exporters';
import { pointBasisOfCloud } from '../src/export/exportProvenanceLines';
import type { PointCloud } from '../src/model/PointCloud';

function pts(text: string): ArrayBuffer {
  return new TextEncoder().encode(text).buffer as ArrayBuffer;
}

const FOUR_RECORDS = '1 2 3\n4 5 6\n7 8 9\n10 11 12\n';
const TEN_RECORDS = Array.from({ length: 10 }, (_, i) => `${i} ${i + 1} ${i + 2}`).join('\n') + '\n';

/** The comment lines of the XYZ the Export panel writes for the cloud. */
function convertedComments(cloud: PointCloud): string[] {
  const { file } = convertCloud(cloud, { format: 'xyz' });
  return new TextDecoder().decode(file!.bytes).split('\n').filter((l) => l.startsWith('#'));
}

describe('PTS that declares 10 points and holds 4', () => {
  it('keeps the 4 points and records 4 of 10 read', async () => {
    const pc = await loadPts(pts('10\n' + FOUR_RECORDS), 'short.pts');
    expect(pc.pointCount).toBe(4);
    expect(truncationOf(pc)).toEqual({ read: 4, declared: 10 });
    expect(pc.metadata?.loadWarnings).toContain(
      'PTS declared 10 points but only 4 were read: the file may be truncated or contain malformed lines.',
    );
  });

  it('the export basis says 4 of 10, not the full file', async () => {
    const pc = await loadPts(pts('10\n' + FOUR_RECORDS), 'short.pts');
    const basis = 'Point basis: truncated file (4 of 10 declared points read)';
    expect(pointBasisOfCloud(pc, null)).toBe(basis);
    const comments = convertedComments(pc);
    expect(comments).toContain(`# ${basis}`);
    expect(comments.join('\n')).not.toContain('full file');
    expect(toXyz(pc)).toContain(`# ${basis}\n`);
  });

  it('a malformed line counts as not read', async () => {
    const pc = await loadPts(pts('5\n1 2 3\nabc def ghi\n4 5 6\n7 8 9\n10 11 12\n'));
    expect(pc.pointCount).toBe(4);
    expect(truncationOf(pc)).toEqual({ read: 4, declared: 5 });
  });
});

describe('PTS controls stay complete', () => {
  it('a complete 4-point file is the full file', async () => {
    const pc = await loadPts(pts('4\n' + FOUR_RECORDS));
    expect(pc.pointCount).toBe(4);
    expect(truncationOf(pc)).toBeNull();
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
    expect(convertedComments(pc)).toContain('# Point basis: full file (4 points)');
  });

  it('a complete 10-point file is the full file', async () => {
    const pc = await loadPts(pts('10\n' + TEN_RECORDS));
    expect(pc.pointCount).toBe(10);
    expect(truncationOf(pc)).toBeNull();
    expect(convertedComments(pc)).toContain('# Point basis: full file (10 points)');
  });

  it('a file with no count line is the full file', async () => {
    const pc = await loadPts(pts(FOUR_RECORDS));
    expect(pc.pointCount).toBe(4);
    expect(truncationOf(pc)).toBeNull();
    expect(convertedComments(pc)).toContain('# Point basis: full file (4 points)');
  });

  it('more records than declared is not a truncation', async () => {
    const pc = await loadPts(pts('2\n' + FOUR_RECORDS));
    expect(pc.pointCount).toBe(4);
    expect(truncationOf(pc)).toBeNull();
  });
});
