# Control-network measurement + tie-point registration

This leg checks, against real surveyed targets and through OLV's own code, that
OLV measures a shared control network consistently and that the network is
enough to register two otherwise-unplaceable scans.

## Background

Two scanner-local scans of one site can carry the same physical survey targets,
each expressed in that scan's own local frame (no shared CRS, so the CRS-based
multi-layer mount cannot place them). The targets are the bridge:

- their pairwise distances are a rigid invariant, so the same target network
  measured in either frame must give the same distances;
- the target correspondences determine the rigid transform between the frames.

## What runs where

- `src/geo/tiePointRegister.ts`: `registerTiePoints(src, dst)`, a from-scratch
  rigid (rotation + translation, no scale) solver by Horn's quaternion method.
  It is the least-squares optimum for any number of correspondences ≥ 3, half
  turns included, and can never return a reflection.
- `tests/tiePointRegister.test.ts`: committed unit test: recovers a known
  transform to sub-micron on 10 m-scale points, refuses a reflection, reports a
  residual at the injected noise level. No external data; runs in CI.
- `tests/controlNetworkExternal.test.ts`: real-data leg. When
  `OLV_CONTROL_NETWORK_DIR` holds `*_vertices.txt` target files, every pair of
  frames sharing ≥ 3 targets is checked for distance invariance (via OLV's
  `geometry.distance`) and frame-to-frame registration residual. The surveyed
  coordinates are public, CC BY 4.0, and registered as
  `OLV-DS-061-MURCIA-TIEPOINTS` (Zenodo 10.5281/zenodo.11518223); they arrive
  with the point clouds they belong to, which are not vendored, so CI skips
  this leg.

## Real-data result

Two scanner-local scans of one site, three shared surveyed targets:

| Check | Result |
|---|---|
| Inter-target distances, measured by OLV in each frame | agree to ≤ 6.7 mm across the two frames (16.00 m, 23.11 m, 33.13 m legs) |
| Frame-to-frame rigid registration from the 3 targets (`registerTiePoints`) | 3.93 mm RMS residual; ~45.7 m translation between the setups |

The distance agreement is the survey's own consistency, reproduced by OLV's
measurement path. The registration residual is what a tie-point alignment of
the two clouds would achieve; that alignment is not available in the viewer.
Both are at the millimetre level on real survey data.

## Status and scope

`registerTiePoints` is a tested primitive with no UI, so tie-point registration
is not available in the viewer. The CRS-based mount handles the georeferenced
case.

## Reproducing

```
OLV_CONTROL_NETWORK_DIR=/path/to/vertices \
  npx vitest run tests/controlNetworkExternal.test.ts
```
