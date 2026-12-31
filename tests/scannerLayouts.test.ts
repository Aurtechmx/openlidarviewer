import { describe, expect, it } from 'vitest';
import { sniffFormat } from '../src/io/sniffFormat';
import { decodeFullViaWorker, loadFile } from '../src/io/loadFile';
import { chooseFormat } from '../src/io/probe/formatProbes';

const bytes = (s: string) => new TextEncoder().encode(s);
const rows = (tail: string) => [0, 1, 2].map(i => `${i} ${i + 4} ${3 - i} ${tail}`).join('\n');

describe('explicit scanner point layouts', () => {
  it.each([
    ['XYZI', '73', true, false],
    ['xyzrgb', '10 20 30', false, true],
    ['xyzirgb', '73 10 20 30', true, true],
    ['xyzrgbi', '10 20 30 73', true, true],
  ] as const)('keeps X and channels for %s even when X looks like an ID', async (ext, extra, intensity, color) => {
    const name = 'room.' + ext;
    const text = bytes(rows(extra));
    expect(sniffFormat(text.buffer, name)).toBe('xyz');
    expect(chooseFormat({bytes: text, ext:ext.toLowerCase(), complete:true}).decoderId).toBe('xyz');
    const cloud = await decodeFullViaWorker(text.buffer, name);
    expect(cloud.pointCount).toBe(3);
    const world: [number, number, number] = [0, 0, 0];
    cloud.worldXYZ(2, world);
    expect(world).toEqual([2, 6, 1]);
    if (intensity) expect(Array.from(cloud.intensity!)).toEqual([73,73,73]);
    if (color) expect(Array.from(cloud.colors!)).toEqual([10,20,30,10,20,30,10,20,30]);
  });
  it('uses explicit names first', async () => {
    const input = bytes('intensity,y,z,x\n98,2,3,1\n99,5,6,4');
    const c = await decodeFullViaWorker(input.buffer, 'room.xyzi');
    expect(Array.from(c.intensity!)).toEqual([98,99]);
    const p: [number, number, number] = [0,0,0];
    c.worldXYZ(0,p);
    expect(p).toEqual([1,2,3]);
  });
  it('preserves signed and fractional intensity independently of the display', async () => {
    const c = await decodeFullViaWorker(bytes('1.5 2 3 -7.25\n4.5 5 6 0.5').buffer, 'room.xyzi');
    expect(Array.from(c.sourceIntensity!)).toEqual([-7.25,.5]);
  });
  it.each(['0 4 9 7 3','0 4 9 7\n1 3 9'])('refuses inconsistent record width %s', async s => {
    await expect(decodeFullViaWorker(bytes(s).buffer, 'room.xyzi')).rejects.toThrow(/expects 4/);
  });
  it('keeps a real signature ahead of the extension', () => {
    expect(sniffFormat(bytes('LASF').buffer,'room.xyzi')).toBe('las');
  });
  it.each(['#ROSBAG V2.0\n', 'MCAP'])('routes a recording to reconstruction guidance even with an embedded PCD header (%s)', async kind => {
    const head = kind==='MCAP' ? Uint8Array.of(0x89,77,67,65,80,48,13,10) : bytes(kind);
    const input = Uint8Array.from([...head,...bytes('VERSION .7\nFIELDS x y z\n1 2 3\n')]);
    expect(sniffFormat(input.buffer,'room.xyz')).toBe('unknown');
    expect(chooseFormat({bytes:input,ext:'xyz',complete:true}).decoderId).toBeNull();
    await expect(decodeFullViaWorker(input.buffer,'room.xyz')).rejects.toThrow(/registered point cloud/);
    await expect(loadFile(new File([input],'room.bag'))).rejects.toThrow(/registered point cloud/);
  });
});
