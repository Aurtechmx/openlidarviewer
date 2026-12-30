# Artifact evaluation

This guide lets a reviewer evaluate the OpenLiDARViewer software artifact without special hardware or private data. It complements `docs/governance/REVIEWER_QUICKSTART.md` (fast start) and `docs/releases/VALIDATION_REPORT_v0.7.3-alpha.1.md` (what is and is not validated for this release; evidence levels are in `docs/validation/claim-register.yaml`).

## What the artifact is

A browser-native LiDAR and point-cloud viewer that works on local files. It has terrain analysis, exports that carry their evidence level, and a Contour Studio workflow for contour deliverables. Local files stay on the reviewer's device; no upload or account is required. Remote datasets (COPC and EPT over HTTP) are the exception: the viewer fetches only the tiles it needs from the URL the reviewer supplies, and nothing is uploaded to OpenLiDARViewer.

## Requirements

- Node, npm and the other tools: [REPRODUCIBILITY.md, Environment](REPRODUCIBILITY.md#environment).
- A Chromium-based browser with WebGPU for the interactive portions (a WebGL2 fallback exists). The gate's end-to-end stage runs on Playwright's bundled Chromium. The unit/integration suite and the reproduction pack need no browser.

## Reproduce (no device beyond Node)

```bash
nvm use
npm ci
npm run typecheck
npm run test:unit && npm run test:export && npm run test:terrain && npm run test:ui && npm run test:slow
npm run repro          # regenerates the analytic figures under benchmarks/out/
npm run build:live && npm run check:bundle
```

`OLV_GATE_MODE=release npm run gate` runs the full release gate in one command; `npm run test:release` is its static stage.

## Claims and their evidence

- Every scientific claim is registered in `docs/validation/claim-register.yaml` with its current evidence level, the level required to be called validated, the tests that support it, and the wording that is allowed or prohibited. A lint fails the build if the runtime registry drifts from that file or if prohibited wording appears.
- The evidence ladder (E0–E6) is defined in `docs/validation/EVIDENCE_MODEL.md`. 23 products are at E4; [cross-implementation.md](../validation/cross-implementation.md) lists each with its reference tool, tolerance and test.
- `docs/releases/VALIDATION_REPORT_v0.7.3-alpha.1.md` lists what was and was not tested for this release (evidence levels are in `docs/validation/claim-register.yaml`); `docs/validation/THREATS_TO_VALIDITY.md` aggregates the limitations.

## Integrity

Release archives are produced by `npm run package`, which emits `SHA256SUMS` and a `release-manifest-vX.json` (version, commit, node, per-zip SHA256). A checksum verifies file integrity only; it does not prove authorship.

## Data availability

No proprietary dataset is required. Bundled fixtures are synthetic or explicitly licensed (`docs/project/THIRD_PARTY_NOTICES.md`); external point clouds are user-supplied or streamed from third-party open-data hosts and are not redistributed here (`DATA_AVAILABILITY.md`).

## Scope of evaluation

With this artifact alone you can evaluate the build and type safety, the full unit/integration suite, the deterministic analytic reproduction, the bundle budget and the claim-wording lints. The cross-implementation comparisons also run offline: the reference outputs the tests compare against are committed (GDAL slope, aspect, hillshade and contour references under `tests/fixtures/reference/`; PDAL, OGR, R, PROJ, GeographicLib, SAGA and GRASS references under `validation/cross-implementation/` and `validation/external-oracles/`; the real-terrain references under `validation/terrain-field/references/`), and the comparison tests read those files, so none of the reference tools has to be installed.

Not available offline:

- regenerating a reference, which needs the tool at the recorded version (`validation/oracles/` pins them);
- the E57 comparison, which is skipped unless the source scan, cited by DOI and SHA-256, is supplied;
- the raw field clouds behind the terrain-field crops, which are not redistributed.

GPU performance figures and the full browser end-to-end suite need a device, so you cannot evaluate those here. The committed Marsh Island and Coconino checkpoints compare terrain heights with surveyed points; they were surveyed before the comparison was planned, so they give no field validation (E5).
