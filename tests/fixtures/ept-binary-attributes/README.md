# Binary EPT attribute fixtures

Three synthetic EPT datasets with three points each. All have the same coordinates and class 2 (ground), in one 1 m cell. The heights are 10, 90 and 100, and the last two points are Withheld.

- `packed`: flags in one `ClassFlags` byte, with values 0, 4 and 4.
- `separate`: the same flags in separate `Synthetic`, `KeyPoint`, `Withheld` and `Overlap` bytes.
- `scaled`: packed flags. `Intensity` stores 20, 21 and 22, with scale 2 and offset 10, so it reads 50, 52 and 54. `GpsTime` stores 100, 102 and 104, with scale 0.5 and offset 1000, so it reads 1050, 1051 and 1052.

`tests/eptBinaryAttributes.test.ts` decodes each dataset and checks the flags, the terrain exclusions, the median of the cell, and the scaled values.
