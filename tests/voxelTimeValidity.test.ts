import { voxelDownsample } from '../src/process/voxelDownsample';
import { ATTR_TIME_INVALID, PointCloud } from '../src/model/PointCloud';

function cloud(times: number[], flags: number[] | undefined): PointCloud {
  // Points 0-1 share voxel A, points 2-3 share voxel B (1 m voxels).
  return new PointCloud({
    positions: new Float32Array([0.1, 0.1, 0.1, 0.2, 0.2, 0.2, 5.1, 0.1, 0.1, 5.2, 0.2, 0.2]),
    gpsTime: new Float64Array(times),
    attributeInvalid: flags ? new Uint8Array(flags) : undefined,
    origin: [0, 0, 0],
    sourceFormat: 'e57',
    name: 'timed',
  });
}

test('a voxel takes the first valid time of its points', () => {
  const out = voxelDownsample(cloud([0, 7.5, 3, 4], [ATTR_TIME_INVALID, 0, 0, 0]), 1);
  expect(Array.from(out.gpsTime!)).toEqual([7.5, 3]);
  expect(Array.from(out.attributeInvalid!)).toEqual([0, 0]);
});

test('a voxel whose points all have invalid times keeps the invalid mark and time 0', () => {
  const out = voxelDownsample(cloud([9, 8, 3, 4], [ATTR_TIME_INVALID, ATTR_TIME_INVALID, 0, 0]), 1);
  expect(Array.from(out.gpsTime!)).toEqual([0, 3]);
  expect(Array.from(out.attributeInvalid!)).toEqual([ATTR_TIME_INVALID, 0]);
});

test('without a validity mask each voxel keeps its first point time as before', () => {
  const out = voxelDownsample(cloud([1, 2, 3, 4], undefined), 1);
  expect(Array.from(out.gpsTime!)).toEqual([1, 3]);
  expect(out.attributeInvalid).toBeUndefined();
});
