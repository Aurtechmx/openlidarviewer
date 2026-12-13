# Analysis architecture

This page records the analysis architecture and the contracts enforced
today.

---

# Part 1: Current implemented architecture

Analysis code lives under `src/analysis/`: `ModuleApi.ts` (the module entry
point), the shipped modules `modules/healthCheck.ts` and
`modules/scanReport.ts`, and the row builders they use.

Terrain, contour, measurement and report code read `PointCloud`, the streaming node stores, or
already-rasterised grids directly. Static and streaming clouds differ:

- Static clouds (LAS, LAZ, PLY, E57, PCD, PTX, GLB) hold every point in CPU
  memory once loaded; an analysis can iterate them fully and synchronously.
- Streaming clouds (COPC, EPT) materialise points on demand. Only some
  hierarchy nodes are resident at any moment, and the resident set changes
  between frames. Anything iterating "the cloud" sees only what is resident.

Each analysis that touches streaming handles residency at its own call site,
and the coverage disclosure the user sees (the scan report, resident-only
captions on exports) is produced where each feature is wired.

# Part 2: Current enforceable contracts

- Layer-boundary lint (`scripts/lint-layer-boundaries.mjs`): `src/terrain`,
  `src/validation`, `src/analysis`, `src/science` must not import UI or three.js,
  so a numeric module runs in a worker or a Node test without a renderer.
- Disclosure: an analysis output computed from a partial (resident-only)
  stream is disclosed where it is surfaced, in the scan report and the
  coverage captions on PDF/PNG exports. The tests for those features enforce
  this; no shared contract does.
