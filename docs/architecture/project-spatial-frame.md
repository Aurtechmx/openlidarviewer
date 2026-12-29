# Project spatial frame: design

This document specifies the shared project coordinate frame: the value types
and transform math (`src/geo/ProjectSpatialFrame.ts`), frame ownership
(`src/app/projectFrame.ts`), mounting each layer through its Float64 placement
(see [float64-transform.md](float64-transform.md)) and the frame saved in the
session.

## The problem

Each cloud picks an integer origin `floor(min)` over its own points and
subtracts it in Float64 before narrowing to Float32 (see
[coordinate-precision.md](../coordinate-precision.md)). On an axis where
rows of `0 0 0` make the minimum exactly zero and most other points lie at
16,384 or more, the origin is the floor of the lowest point at 16,384 or more. This is correct within one scan, since
both endpoints of a measurement share the origin. Without a frame above the
individual clouds, however, two georeferenced clouds with different source
origins are each recentred about their own `floor(min)` and appear overlaid near
local zero even when they lie in different places. Compare Studio, change
detection, multi-layer derived products, cross-layer measurement and picking,
shared clipping, project cameras and project reopening all require a single
frame in which every layer is expressed.

## The model

One value type describes the project's authoritative frame; the other
describes how a single layer maps into it.

```ts
interface ProjectSpatialFrame {
  /** The project's authoritative origin, in source CRS units (Float64). */
  projectOrigin: [number, number, number];
  /** The project CRS, when the layers agree on one. */
  crs?: string;
  horizontalUnit: LinearUnit;
  verticalUnit: LinearUnit;
}

interface LayerSpatialTransform {
  /** The layer's own source origin (its floor(min)), Float64. */
  sourceOrigin: [number, number, number];
  /** source-local → project-local. Pure translation today; a full matrix
   *  reserves room for rotation/scale when reprojection lands. */
  sourceToProject: Matrix4Like;
  /** The exact inverse, so a project-space pick maps back to source space. */
  projectToSource: Matrix4Like;
}
```

### Precision contract

The frame keeps the Float64/Float32 boundary where it is and makes it
project-wide:

- The GPU receives small Float32 project-local coordinates, `source_world −
  projectOrigin`, narrowed once. Every layer shares one `projectOrigin`, so
  the layers land in their true relative positions.
- CPU, measurement and export keep Float64 source and project transforms.
  Absolute coordinates are recovered as `projectLocal + projectOrigin` in
  Float64, the rule `pointInfo.ts` follows for a single cloud.

`projectOrigin` is a `floor(min)` over the aligned layers' source origins, so
the residuals each layer sends to the GPU stay inside Float32's sub-mm range
for realistic project extents. This is the invariant the precision tests pin
for one cloud, held across the set.

### Anchoring

`src/app/projectFrame.ts` seeds the frame from the first georeferenced layers.
X and Y come from every aligned layer; Z comes only from vertically verified
layers, so a horizontal-only layer never sets the datum that verified layers
are placed on (with nothing verified, Z is not rebased). Once set, the origin
holds while any layer that has shared the frame in its horizontal CRS is still
open, so closing the layer that chose the minimum moves nothing. The frame
re-anchors only on an empty set, a wholesale replacement, or a CRS change of
the aligned set.

A single loaded cloud is the degenerate case: `projectOrigin = sourceOrigin`
and `sourceToProject = identity`, and its render output is byte-identical to
per-cloud placement.

### Same frame now, reprojection later

`sourceToProject` is a 4×4 so the interface stays stable, but it holds a pure
translation `source_world − projectOrigin`, and the layers must already share a
CRS. Mixed-CRS reprojection is out of scope and remains the domain of a
downstream tool (PDAL, GDAL, proj4). A layer whose CRS disagrees with the
frame's is not reprojected: it keeps its own frame (identity transform) and is
flagged, rather than displaced by an offset computed in the wrong CRS.

### Sessions

The session schema version 8 stores `projectOrigin` and each layer's
`sourceOrigin`, so reopening restores the same frame. A stored
`localPosition` is a scan-space anchor against its layer's `sourceOrigin`, and
the source-identity guard (`matchSessionToScan`) checks that a session is
being restored onto its own scan before any rebase.

## Naming the frame at every position read

A raw `cloud.positions` read is correct by itself but does not say which frame
it means. The buffer is the same `Float32Array` in every frame, so a site that
means world coordinates and a site that means source-local coordinates are
spelled identically, and a mistake between them leaves nothing in the code to
review. The risk is unlabelled raw access, not the amount of raw access. Two
mechanisms address it.

Accessors, where one applies. `src/model/pointFrames.ts` holds
`sourcePositions(cloud)` and `renderLocalPositions(chunk)`; both return the
buffer unchanged, so the label has no runtime cost. Frames that need
arithmetic have their own functions: `PointCloud.worldXYZ` and
`PointCloud.projectXYZ` for a single point, and `copyPlacedPositions` in
`src/render/measure/lassoVolumeCompute.ts` for a placed copy.

A classification for the rest. Reads that stay raw (loaders writing the
buffer, model internals, the GPU upload boundary, reviewed numeric kernels)
are listed in `docs/validation/position-frames.json`, keyed by file and
enclosing symbol, each naming the frame it expects and why:

| Frame | Meaning |
|---|---|
| `source-local` | The buffer as the loader wrote it, relative to the cloud's own `sourceOrigin`. |
| `project-local` | Source-local plus the layer's Float64 `sourceToProject` translation. |
| `render-local` | Relative to a render origin picked for float precision: streaming node buffers, GPU uploads. |
| `world` | Source-local plus `sourceOrigin`, in the file's own CRS. |

A site that reads more than one frame lists them all. In the terrain gather,
for example, static layer buffers enter source-local, resident streaming nodes
enter render-local, and the strided sample that comes out is project-local,
because the assembler folds each layer's placement while it copies.

`npm run lint:position-access` enforces both halves. Counts may fall and never
rise; a read with no entry fails the gate with the accessor list and the file
to edit. `node scripts/lint-position-access.mjs --update` banks a reduction and
carries every existing classification across; it writes new keys as
`UNCLASSIFIED`, which keeps failing until a person names the frame.
