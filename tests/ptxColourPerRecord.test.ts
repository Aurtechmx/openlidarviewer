/**
 * PTX colour is read per record. A record without RGB columns has no colour:
 * it is flagged unavailable rather than given black, and a coloured record
 * keeps its RGB whichever block comes first.
 */

import { describe, expect, it } from 'vitest';
import { loadPtx } from '../src/io/loadPtx';
import { convertCloud } from '../src/convert/convertCloud';
import { toXyz } from '../src/io/exporters';
import { ATTR_COLOUR_INVALID, type PointCloud } from '../src/model/PointCloud';
import { PTX_INPUTS, bytesOf } from './helpers/scannerTextInputs';

const load = (text: string): Promise<PointCloud> => loadPtx(bytesOf(text), 'scan.ptx');

/** Data rows of the Export panel XYZ, sorted by x so block order does not matter. */
async function rows(name: string): Promise<string[]> {
  const pc = await load(PTX_INPUTS[name]!);
  const { file } = convertCloud(pc, { format: 'xyz' });
  return new TextDecoder().decode(file!.bytes).trim().split('\n').filter((l) => !l.startsWith('#')).sort();
}

const NO_COLOUR_WARNING = '1 point has no colour columns or a colour that is not a number, so its colour is marked unavailable.';

describe('PTX colour by record', () => {
  it('uncoloured block first: the coloured point keeps its RGB', async () => {
    expect(await rows('gray-before-rgb')).toEqual(['10.000 2.000 3.000 nan nan nan', '20.000 2.000 3.000 17 83 201']);
  });

  it('coloured block first: the uncoloured point is not given black', async () => {
    expect(await rows('rgb-before-gray')).toEqual(['10.000 2.000 3.000 nan nan nan', '20.000 2.000 3.000 17 83 201']);
  });

  it('reordering the blocks gives each point the same attributes', async () => {
    const a = await load(PTX_INPUTS['gray-before-rgb']!);
    const b = await load(PTX_INPUTS['rgb-before-gray']!);
    const facts = (pc: PointCloud): string[] => {
      const out: string[] = [];
      const w: [number, number, number] = [0, 0, 0];
      for (let i = 0; i < pc.pointCount; i++) {
        pc.worldXYZ(i, w);
        const missing = ((pc.attributeInvalid?.[i] ?? 0) & ATTR_COLOUR_INVALID) !== 0;
        const rgb = missing ? 'none' : Array.from(pc.colors!.subarray(i * 3, i * 3 + 3)).join(',');
        out.push(`${w.join(',')} ${rgb} ${pc.intensity![i]}`);
      }
      return out.sort();
    };
    expect(facts(a)).toEqual(facts(b));
  });

  it('a mixed file warns how many points had no colour', async () => {
    for (const name of ['gray-before-rgb', 'rgb-before-gray']) {
      const pc = await load(PTX_INPUTS[name]!);
      expect(pc.metadata?.loadWarnings).toContain(NO_COLOUR_WARNING);
    }
  });

  it('the quick XYZ writes nan for the missing colour and says why', async () => {
    const text = toXyz(await load(PTX_INPUTS['rgb-before-gray']!));
    expect(text).toContain('10.000 2.000 3.000 nan nan nan');
    expect(text).toContain('# colour (1 point) flagged invalid by the source');
  });

  it('a file with no colour at all has no colour channel and no warning', async () => {
    const pc = await load(PTX_INPUTS['gray-only']!);
    expect(pc.colors).toBeUndefined();
    expect(pc.attributeInvalid).toBeUndefined();
    expect(pc.metadata?.loadWarnings ?? []).toEqual([]);
  });

  it('fully coloured files keep every RGB triple and carry no mask', async () => {
    expect(await rows('two-rgb')).toEqual(['10.000 2.000 3.000 9 18 27', '20.000 2.000 3.000 17 83 201']);
    expect(await rows('rgb-only')).toEqual(['20.000 2.000 3.000 17 83 201']);
    expect((await load(PTX_INPUTS['two-rgb']!)).attributeInvalid).toBeUndefined();
  });
});
