import { describe, expect, it } from 'vitest';
import { loadXyz } from '../src/io/loadXyz';

const load = (text: string) => loadXyz(new TextEncoder().encode(text).buffer as ArrayBuffer, 'joined.xyz');

describe('XYZ whose only class note is EDITED or FILLED, with a plain comment among the rows', () => {
  it('opens, keeps the stated source classes and names the comment line', async () => {
    const text = '# OpenLiDARViewer XYZ export\n# crs: none recorded\n# classification: EDITED (x)\n# columns: x y z classification\n1 2 3 2\n4 5 6 2\n# other\n7 8 9 6\n';
    const pc = await load(text);
    expect(pc.pointCount).toBe(3);
    expect(pc.classificationProvenance).toBe('source');
    const warnings = JSON.stringify(pc.metadata ?? {});
    expect(warnings).toContain('do not start an OpenLiDARViewer export'.replace('do ', 'does '));
    expect(warnings).toContain('marked source and edited');
  });
  it('opens a FILLED-only note followed by a plain comment', async () => {
    const pc = await load('# classification: FILLED (x)\n# columns: x y z classification\n1 2 3 2\n# second file\n7 8 9 6\n');
    expect(pc.pointCount).toBe(2);
  });
});
