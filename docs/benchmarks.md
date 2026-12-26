# Benchmarks

This page records the runnable benchmark suites and their results, and field
measurements from opening real scans in OpenLiDARViewer. Field figures change
with the hardware, browser, dataset and rendering detail. Each measurement
states the version it was captured on; it has not necessarily been re-run on
later releases.

## The runnable Node suites

Two suites drive the real terrain pipeline over seeded synthetic clouds and
write a result tree anyone can re-derive every published figure from.

```
npm run benchmark:repro             # benchmark 1 only
npm run benchmark:scaling           # benchmark 2 only
npm run benchmark:quick             # both, then verify
npm run benchmark:scaling:gc        # benchmark 2 with forced GC available
npm run benchmark:quick:gc          # both with forced GC, then verify
npm run benchmark:verify            # re-check latest/ without re-measuring
npm run benchmark:verify:archives   # the same checks over every archive
```

The published figures come from `benchmark:quick`, which runs benchmark 1
first. Benchmark 2's tiers each run in their own child process, so the timings
are taken without the warm state benchmark 1 leaves in the parent.

Benchmark 1: deterministic reproducibility. One seed (`20260726`),
250,000 points, six warm-ups, ten recorded runs, fixed terrain parameters. It
passes only when every science-scoped artifact hash, every scalar output, the
terrain-complexity summary, the scientific record with build identity and
timestamps removed, and the application's own content hash are identical
across all ten runs, the processing manifest verifies every time, and no stage
is missing or failed. The comparison tolerance is exactly zero, because on one
machine over one seed the arithmetic is deterministic.

Benchmark 2: synthetic scaling. 50k / 100k / 250k / 500k / 1M points,
six warm-ups and five recorded runs per tier, strictly sequential, each
tier in its own child process. In one process the ladder order is confounded
with process history (JIT state and heap growth advance with the point count):
measured both ways on one machine, the identical 250k workload reported peak
RSS about 50 % apart depending only on what had run before it. The isolation
mode is recorded in `raw.json` and in the manifest.

The suite reports a measured curve and claims no complexity class, which five
tier measurements on one machine cannot establish. The 1M tier is required: if
it cannot complete, the failed tier is kept with its reason and the suite
fails until the limitation is written into `acceptedTierFailures`.

### The throughput curve

Median analysis throughput over the seeded synthetic ladder is non-monotonic:
239k points/s at 50k, rising to 257k at 250k, then falling to 207k at 1M. The
tiers are comparable workloads (the fixture holds point density constant at
4 pts/m² and scales tile extent as sqrt(N), so grid cells scale with point count
and points-per-cell stays invariant at about 16 across the whole ladder) and
the work lives almost entirely in the `dtm` stage.

The shape is not attributed to input size, and the two limbs differ in
strength. The rising limb is not resolvable: the 50k→250k gain is about 7 %
against within-tier coefficients of variation of 0.09 and 0.13 on those two
tiers, inside the noise of the machine. The falling limb is larger than the
noise: 1M runs 20 % below the 250k figure with a within-tier CV of 0.02, while
peak RSS climbs from about 310 MiB at 250k to 870 MiB at 1M, which made
allocator pressure the obvious candidate. The next section tests it.

Process-per-tier isolation removed most, not all, of the memory confound. The
identical 250k workload reports peak RSS around 310 MiB in a tier child and
around 390 MiB inside the reproducibility suite, which runs sixteen 250k
analyses in one process rather than eleven. Peak RSS is therefore quoted per
tier and not compared between suites.

The curve is reported as a measured artefact of this configuration on this
machine, not as a scaling law.

### Garbage collection is not the explanation

The suites can be run with `global.gc` available, so the falling limb can be
measured with collection forced between runs and not left to the runtime.
`npm run benchmark:scaling:gc` and `npm run benchmark:quick:gc` set
`BENCHMARK_FORCE_GC=1`, which `vitest.config.ts` turns into an `--expose-gc` on
every pool worker, including the workers of the child `vitest run` the ladder
spawns per tier. Forced GC is never a pass condition: without the flag the
suites record `forcedGcAvailable: false` and run as before. `manifest.json`
records the mode as `forcedGc`, with what was requested and what the runs
observed kept apart, so a flag that failed to arrive shows as a mismatch on the
summary page.

Eight ladders were run on one machine, alternating the two modes so drifting
background load fell on both: four with GC uncontrolled, four with it forced,
load average 5.91 to 9.10 on 14 cores throughout. Every figure below is read out
of the archived `scaling/raw.json` files by `scripts/benchmark-compare-gc.mjs`.
Medians pool a mode's four ladders; the CV column does not pool, because a
within-tier CV is a statement about the five runs inside one process.

| tier | analysis ms, default | analysis ms, GC forced | points/s, default | points/s, GC forced | peak RSS median MiB, default | peak RSS median MiB, GC forced | peak RSS max MiB, default | peak RSS max MiB, GC forced | CV per ladder, default | CV per ladder, GC forced |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 50k | 220 | 263 | 227,495 | 190,021 | 232 | 144 | 237 | 147 | 0.040 to 0.104 | 0.036 to 0.060 |
| 100k | 377 | 451 | 265,381 | 221,897 | 278 | 183 | 295 | 185 | 0.035 to 0.161 | 0.016 to 0.027 |
| 250k | 871 | 927 | 286,941 | 269,670 | 372 | 266 | 423 | 271 | 0.018 to 0.081 | 0.029 to 0.048 |
| 500k | 1865 | 1858 | 268,068 | 269,125 | 559 | 366 | 608 | 371 | 0.005 to 0.024 | 0.018 to 0.025 |
| 1M | 4684 | 4687 | 213,480 | 213,336 | 812 | 757 | 946 | 777 | 0.007 to 0.034 | 0.008 to 0.018 |

Forcing collection changed the memory column as intended. Peak RSS falls by 30
to 38 % at every tier from 50k to 500k, and the run-to-run spread at those
tiers nearly disappears: the 500k tier's high-water mark drops from 608 to
371 MiB. The two modes are therefore different allocator regimes.

The falling limb is present in all eight ladders: 1M throughput sits 24.3,
29.8, 30.1 and 30.9 % below the 250k tier with GC uncontrolled, and 18.6, 21.9,
22.4 and 23.8 % below it with GC forced. The shape persists and is not
explained by garbage collection.

The 1M tier carries most of that conclusion. Its throughput is unchanged by
forced collection (4684 ms against 4687 ms, 213,480 points/s against 213,336),
and its footprint barely moves (812 MiB to 757): a full collection before every
run reclaims about 7 % there against 38 % at 500k. The memory growth along the
ladder is therefore mostly live working set rather than garbage, and the tier
where it peaks is the one forced GC cannot relieve.

Forced GC moves the peak of the curve and leaves the trough. The 50k, 100k and
250k tiers get slower under it (220 to 263 ms, 377 to 451, 871 to 927), the
cost of re-growing a freshly compacted heap, and this lower reference point is
the whole reason the measured drop shrinks from about 30 % to about 21 %. It
carries no information about the limb itself.

This is one experiment on one machine, with four ladders per mode and five
recorded runs per tier. The host was not idle (load average 5.91 to 9.10 on 14
cores), and the within-tier CVs reach 0.161 at 100k default against the 0.02
quoted from an idle run elsewhere in this document. The two modes' limb ranges
(24.3 to 30.9 % and 18.6 to 23.8 %) do not overlap but are half a percentage
point apart at the nearest edge, so four ladders at this load do not resolve
the size of the shrinkage. The data support one claim: in both modes, 1M
throughput is well below 250k throughput, and controlling collection does not
remove the difference.

Contour count is not comparable across tiers. The fixture holds point density
constant and scales tile extent as the square root of the point count, and its
landform amplitudes are fractions of that extent, so vertical relief grows with
the tier and the interval selector steps up part-way along the ladder. The
table gives the chosen interval and the relief it was chosen from for this
reason.

### Quoting a stability figure

The suites use six warm-ups. A 24-run trace of the 250k analysis decays gradually
rather than falling off a cliff (run 1 about 37 % above the asymptote, runs
2-6 still 5-15 % above it, flat from run 7) so one warm-up left the first two
recorded runs about 11 % slow and three still left about 8 %.

Six does not fully remove it. On a loaded machine the first recorded run still
comes in several per cent high, and a freshly spawned tier process has been
seen to spike 28 % on its first recorded run. The transient tracks machine load
and allocator state, not the pipeline, so nothing fails on it; it is measured
instead. Every result set publishes the coefficient of variation including and
excluding run 1. Quote the second as the repeatability figure and say so; the
gap between the two is the size of the residual transient. On the capture
machine, including run 1 gave a CV near 0.04 and excluding it near 0.02.

`manifest.json` records the host's 1/5/15-minute load average, the first field
to check before comparing two result sets. The same suite at the same commit
gave a CV near 0.02 on an idle machine and near 0.10 at a load average of 7 on
14 cores.

Alongside that, both suites report where run 1 sat relative to the later runs:
an outlier-resistant band (within three interquartile ranges, or 5 % of the
median) plus two order statistics as diagnostics. The order statistics cannot
be pass conditions: under a stationary process, "run 1 is inside the rest's
min-max range" fails about 2/n of the time and "inside their IQR" about half
the time. The band is withheld below five comparison runs, where the IQR would
be estimated on too few points.

The tables never sum the stage column: the
isolated `rasterize` and `descriptors` timings re-run work the `dtm` stage
already does, so the total comes from the driver's `pipelineDurationMs()` and
the leaves are labelled and kept apart. They also never report a number that was
not measured: an unavailable value says `unavailable` and carries its reason,
including peak heap, which no sampler can observe between synchronous stages.

Build-scoped hashes (the scientific record and the processing manifest) track
the git commit and the Node version of the machine that ran the suite. They are
reported separately and are not part of any pass condition, since two machines
are expected to differ there.

Quantiles throughout (median, quartiles, IQR) use the type-7 definition, R's
and NumPy's default, and every summary file states it. `sd` is the sample (n − 1) standard deviation and `CV` is
sd/mean; with fewer than two runs both are reported as unavailable with a
reason rather than as zero. Where a table gives a peak-memory figure it names
its estimator in the column header: median across runs and max are given
separately, never one silently standing in for the other.

Results are written to `benchmark-results/`. `latest/` is replaced on every run,
`archive/<UTC timestamp>-<short commit>/` is immutable and a second write to an
existing archive is refused. `manifest.json` records the commit and whether the
working tree was clean, the host and toolchain versions and the configuration.
It also holds a SHA-256 for every file. `benchmark:verify` recomputes them,
re-derives every summary statistic from the raw values and re-renders every
Markdown, HTML and CSV file (the top-level `summary.md` and `summary.html`
included) from the published JSON, so a hand-edited figure fails even when its
digest is refreshed. `benchmark:verify:archives` applies the same checks to every archived
result set.

GPU upload, first rendered frame, frame rate and time-to-interaction are
browser measurements. This runner is Node-only and reports them as declared
stages with no number: never as zero, and never as an estimate.

### Why there is no `benchmark:browser`

There is no browser script; `benchmark:quick` records `browser` under
`notRun` with the reason. Measuring the COPC workflow needs an instrumentation
bridge inside the running app that reports GPU upload, first rendered frame,
frame rate and time to interaction, and a COPC figure needs a verified cold
cache against a real remote dataset, which the Node runner cannot establish.
Browser figures are recorded by hand under the protocol below, with the
conditions stated.

## Cross-platform scientific reproducibility

A third suite asks a question the two above cannot: does the same commit,
over the same seeded fixture, produce the same science on a different machine
and a different operating system.

```
npm run benchmark:repro:portable    # record this platform's leg
npm run benchmark:compare-platforms # compare two or more recorded legs
```

The suite establishes a statement about the platforms whose legs it was
given, on one Node major version, at one commit, and nothing about an untested
platform. The workflow `.github/workflows/benchmark-portability.yml`
runs a matrix over `ubuntu-latest` and `macos-latest` on Node 22, uploads each
leg, then downloads both and compares them. Windows is little-endian and
would be a valid third leg, but it has not been run.

### What must be identical

The seeded source-cloud hash, the canonical DTM
bytes, the DTM dimensions and cell size, the terrain scientific summary,
elevation min and max, the contour artifact and contour count, terrain
complexity, the build-stripped scientific record, the application's own
science-content hash, the processing manifest's scientific content, and every
scalar scientific value. Tolerance is exactly zero, the same tolerance
benchmark 1 uses and for the same reason.

### What is allowed to differ

Every difference below is reported, never dropped. The expected differences are execution time and memory observations; the host
description (CPU model, operating system, architecture, Node and V8 metadata);
timestamps; build identity and everything derived from it; and archive paths. `comparison.json` lists each observed difference
with the value every platform reported, and names the categories excluded by
construction.

### The fixture is compared first

Every downstream artifact is a function of the seeded source cloud, so a
generator that produced different points on two hosts would make every later
hash differ, although the pipeline itself might be reproducible. The
source-cloud hash is therefore checked first; a mismatch carries its own status
(`generator-not-portable`), and the downstream comparison is reported as
suppressed.

The generator's PRNG is integer arithmetic and exact on any engine. Its surface
uses `Math.sin`, `Math.cos` and `Math.exp`, which ECMAScript leaves
implementation-defined, and `syntheticCloud.ts` flags this in its header as the
one place byte identity depends on the engine. A failure there would be a
portability result about transcendental functions, not a defect to normalise
away or grounds for widening the comparison.

### Byte order is a precondition

Several science-scoped artifacts are raw
typed-array bytes, which serialise in host order. Every leg records its byte
order, and a leg from an unsupported architecture halts the comparison by name,
so no mismatch names the wrong cause. The claim covers
little-endian platforms only.

### Runtime is per platform

Runtimes are never pooled across machines. `summary.md` carries one row per
platform with median analysis time, the coefficient of variation and peak RSS.
The suite reports output identity, not which host is faster.

### Output

`benchmark-results/portability/` holds `manifest.json`,
`environments.json`, `comparison.json`, `comparison.csv`, `summary.md`, and one
subdirectory per platform. Every human-readable file is rendered from
`comparison.json`, and the verifier re-derives the comparison from the platform
records in the subdirectories, re-renders both and compares byte for byte, so
an edited verdict fails even when every manifest digest is refreshed.

### A single leg reports itself as one

Run on one machine the command
writes a `single-platform` result and states that the cross-platform claim
remains unestablished. CI sets `BENCHMARK_REQUIRE_PLATFORMS`, so a missing leg
fails the job rather than publishing a one-platform result that reads like a
comparison.

## Backend equivalence: GPU against the CPU reference

Slope, aspect, hillshade and the DTM min/count scatter have two
implementations. The CPU one delegates to `hornSlopeAspect`,
`shadeFromSlopeAspect` and `scatterMinCountReference`, computes in f64 and is
the reference by contract. The GPU one is WGSL compute, f32 throughout. This
suite asks whether the second agrees with the first, and to what precision.

```
npm run benchmark:backends       # the CPU control, and what this host could run
npm run benchmark:backends:gpu   # the GPU leg, in a browser with a real adapter
```

Results are written to `benchmark-results/backends/`, which holds one JSON per
leg, the comparison, and `comparison.md`.

### The GPU leg has to prove a GPU ran

Node exposes no WebGPU adapter, and the engine then silently returns the CPU
reference, as it should for a user on a WebGL2-only device. A suite that
compared whatever came back would compare the CPU against itself. Each leg
therefore records what it requested and what the engine's own
`getComputePath()` said executed. The comparator reads the second. A GPU
claim is believed only from a browser leg carrying an adapter descriptor read
from `navigator.gpu`. Nothing in Node can produce one, so an injected backend
factory cannot dress the CPU implementation up as a GPU.

When the requested backend did not execute, the status is `backend-unavailable`
and the comparison is suppressed. No tolerance is evaluated and no agreement is
claimed. Three negative controls in `tests/benchmark/backendEquivalence.test.ts`
force that situation: a factory reporting no WebGPU, a factory whose device
request fails, and a factory handing back the CPU backend under a GPU label,
and they assert the suite refuses to call any of them agreement.

### The thresholds are fixed before the comparison

`benchmarks/backends/tolerances.ts` carries each threshold with the magnitude it
was derived from, and the derivation is a computed constant rather than a
rounded figure.

| quantity | gate | what f32 alone accounts for |
| --- | --- | --- |
| slope | 1e-4 rise/run | 6.1e-5, from 32 f32 operations at 2⁻²³ quoted at a 16:1 rise/run cap |
| aspect | 1e-4 rad | 5.3e-6, the gradient relative error through `atan2` plus 4 ulp |
| hillshade | 1 grey level | the 1/255 quantisation step, not a floating-point figure |
| scatter min/count | exact | order-independent integer-stable reductions have no floor |

An observation above the floor and below the gate passes and is printed as an
observation, since f32 arithmetic does not fully explain it. An observation
above a gate is reported as a disagreement naming the quantity, the magnitude
and the backend, and no threshold moves.

### Three ways to not be a disagreement

`backend-unavailable`, `record-not-credible` and `parameters-diverged` all
suppress the comparison rather than run it. The last one covers legs taken at
different commits, different probe geometries or edited engine constants: the
workload descriptor is hashed and checked before any measurement is read, so a
parameter difference is never attributed to a backend.

### The control on the instrument

Before the GPU is measured, the CPU backend runs the same workload and must
match the CPU reference exactly. Both sides are the same f64 code, so any
difference would be the harness measuring itself.

### What this suite does not establish

The comparison covers a 64×64 derivative grid over three geometries and a 24×24
scatter grid, so it bounds nothing about a tiling error that only appears past
one dispatch tile. The ground filter and all four `rasterizeDtm` reduction modes have no GPU
implementation and run the CPU functions under both backends. The surfaces are
the engine probe fixtures rather than real scan data.
WGSL leaves `atan2`, `sqrt` and operation fusion at implementation precision, so
a result covers the adapter its leg ran on and no other. Nothing here is a
timing measurement.

### Recorded runs

Headless Chromium exposes `navigator.gpu` but returns no adapter, so
`benchmark:backends:gpu` runs headed. On a Metal-3 adapter, with the CPU
control at zero on every quantity:

| quantity | max observed | gate | cells |
| --- | --- | --- | --- |
| slope | 9.54e-7 rise/run | 1e-4 | 4096 |
| aspect | 2.26e-6 rad | 1e-4 | 11949 |
| hillshade | 0 levels | 1 | 4096 |
| scatter min/count | 0 cells differing | 0 | 576 |

Every quantity sits inside the f32 representation floor. Nothing was found above
it, and no threshold was adjusted.

## Seed sensitivity: how much of a figure is the draw

`benchmark:repro` establishes determinism at seed `20260726`. Stability is a
different claim: a pipeline can be bit-exact on replay and still return a
materially different answer for the next draw from the same distribution, in
which case a published figure is a property of one fixture rather than of the
method.

```
npm run benchmark:seeds
```

Thirty-two independently seeded fixtures from the same generator at the same
density, 60,000 points each on the 2 m grid, and the analysis run over every
one. Results are written to `benchmark-results/seeds/` as `sweep.json` and
`summary.md`; every figure in the summary is recomputable from the raw values
the JSON carries.

### The classification is written before the sweep runs

`benchmarks/seed/classification.ts` places every published scalar in one of two
groups, with the reason, and every invariant tolerance with the magnitude it was
derived from. Nothing is classified after seeing a result.

Invariant. Fixed by the configuration or by the surface definition rather
than by which points were drawn. The DTM grid geometry follows from the tile
extent and the cell size, both pinned. The fitted slope of a planar fixture
follows from the plane. These are asserted.

Variable. Properties of the sample: the extreme elevations are order
statistics of the draw, the surviving return count is the ground filter's
verdict on one set of returns, the contour counts follow the realised surface. A
distribution is reported and nothing is asserted, because an assertion over a
random quantity either holds by construction or fails at a rate nobody chose.

There is no third category. `contourIntervalM` is the quantity that invites one:
every seed in the recorded sweep landed on 0.5 m, but the interval is selected
from the realised relief, so it is a function of the sample and is classified
variable. One distinct value over a finite sweep is not invariance.

### What was asserted, and what it cost

| quantity | unit | value over 32 seeds | observed range | tolerance | fraction of tolerance used |
| --- | --- | --- | --- | --- | --- |
| `cellSizeM` | m | 2 | 0 | 0 | exact |
| `gridCols` | count | 62 | 0 | 0 | exact |
| `gridRows` | count | 62 | 0 | 0 | exact |
| `gridCellCount` | count | 3844 | 0 | 0 | exact |
| `planeMeanSlope` | rise/run | 0.100089 to 0.100141 | 5.14e-5 | 6.0e-4 | 0.086 |

The grid geometry is tolerated at exactly zero because the fixture is pinned
away from a cell boundary. 60,000 points at 4 pts/m² is a 122.474 m tile, which
is 61.24 cells on the 2 m grid: 0.474 m of margin to the nearest boundary
against a smallest-drawn-coordinate fluctuation of about 2 mm. A draw would have
to consume 232 times its own scale to move a column count.

The plane tolerance is a noise-propagation bound, not a figure read off a run.
Each cell aggregates about 20 returns by median, so the per-cell noise is
0.05/sqrt(20) = 1.12e-2 m; the Horn stencil turns independent per-cell noise of
sd *s* into sqrt(12)·*s*/(8·cellSize) = 0.217·*s* per gradient component;
averaging over 9,604 interior cells divides by 98, and a factor 3 is carried for
the overlap between neighbouring stencils. That predicts a seed-to-seed sd of
7.4e-5 and a 32-draw range near 3e-4, and the tolerance is twice that. The
observed range used 8.6 % of it. The bound is conservative and is reported as a
bound; if a future sweep consumed it, that would show this derivation to be
wrong.

### What varies, and by how much

| quantity | mean | sd | CV | min | max | distinct |
| --- | --- | --- | --- | --- | --- | --- |
| `sourcePointCount` | 51,672 | 77.2 | 0.0015 | 51,534 | 51,845 | 32 |
| `elevationMinM` | −0.4989 | 0.0224 | n/a | −0.5470 | −0.4438 | 32 |
| `elevationMaxM` | 6.0965 | 0.0686 | 0.011 | 5.9551 | 6.2654 | 32 |
| `elevationRangeM` | 6.5954 | 0.0717 | 0.011 | 6.4458 | 6.7458 | 32 |
| `meanConfidence` | 68.742 | 0.877 | 0.013 | 65.944 | 70.369 | 32 |
| `qualityScore` | 78.97 | 0.177 | 0.0022 | 78 | 79 | 2 |
| `contourIntervalM` | 0.5 | 0 | 0 | 0.5 | 0.5 | 1 |
| `contourLevelCount` | 13.47 | 0.567 | 0.042 | 12 | 14 | 3 |
| `contourPolylineCount` | 93.6 | 4.17 | 0.045 | 84 | 101 | 13 |
| `contourFeatureCount` | 423.1 | 105 | 0.248 | 139 | 559 | 31 |
| `contourLabelCount` | 3.47 | 0.842 | 0.243 | 1 | 5 | 5 |

`elevationMinM` has no CV column because its mean is negative, where sd/mean
flips sign and reads as a spread it is not.

The largest movers are the contour feature and label counts, at CVs near 0.25.
A feature count quoted for one fixture is a quarter-scale statement about the
method. The application's own science content hash takes 32 distinct values over
32 seeds, which is the direct contrast with the reproducibility suite: ten runs
at one seed share one hash, and no two seeds do.

### Nine quantities are published to more digits than they support

A quantity whose seed-to-seed sd exceeds the quantum it is printed at carries
digits the measurement does not support. The comparison uses sd rather than
range, because sd is the scale a reader attaches to a single figure and does not
grow with n.

| quantity | sd across seeds | published quantum | decimals supported |
| --- | --- | --- | --- |
| `sourcePointCount` | 77.2 | 1 | 0 |
| `analyzedPointCount` | 77.2 | 1 | 0 |
| `elevationMinM` | 0.0224 m | 0.01 m | 1 |
| `elevationMaxM` | 0.0686 m | 0.01 m | 1 |
| `elevationRangeM` | 0.0717 m | 0.01 m | 1 |
| `meanConfidence` | 0.877 | 1e-6 | 0 |
| `qualityScore` | 0.177 | 0.1 | 0 |
| `contourPolylineCount` | 4.17 | 1 | 0 |
| `contourFeatureCount` | 105 | 1 | 0 |

`meanConfidence` has the widest gap. It is printed to six decimals and is
stable to none of them.

These rows describe reporting precision, not pipeline defects: a quantity that
follows the sample is expected to vary with it. The suite records them and does
not fail on them. Check the tables above, or
`benchmark-results/seeds/summary.md`, before quoting any of these figures to
their printed precision.

### What n = 32 resolves

A coefficient of variation estimated from n samples carries a relative standard
error of about 1/sqrt(2(n−1)), which at n = 32 is 0.127. A CV printed above is
good to roughly ±13 % of itself at one standard error and ±25 % across a 95 %
interval: the 0.011 on `elevationRangeM` is consistent with anything from about
0.008 to 0.014. It separates sub-percent from several-percent. It does not
separate 0.010 from 0.013, and no figure here should be read as if it did.

It does not resolve the tails. The min and max columns are the two most
extreme of 32 draws, and a quantity well behaved over this sweep may still have
a seed that breaks it. At 32 seeds the suite runs in about 12 s, fast enough
for every commit.

### Named limits

The fixture PRNG is mulberry32, whose state update is an addition, so two seeds
differing by a constant produce streams that differ by that constant before the
avalanche mixes them. The mixing is what makes 32 distinct seeds behave like 32
draws, and this suite does not test the mixing: what it establishes is the
spread over 32 seeds of this generator, not over an ideal resampling of the
distribution. Seeds are spread on a prime stride rather than taken
consecutively, and none of them is `20260726`.

Timing, memory and throughput are out of scope. They vary with the host far more
than with the seed, and the scaling suite owns them. So is every browser-only
quantity, and every parameter other than the seed. So is real scan data: one
synthetic generator with one surface model produces every fixture here, and the
spread reported generalises to no field dataset.

## Clean-clone CI: can a stranger reproduce this

```
npm run benchmark:clean-clone            # presence leg, seconds
npm run benchmark:clean-clone:install    # + npm ci, build, docs. Minutes.
```

`.github/workflows/clean-clone.yml` runs the same thing on a fresh
`actions/checkout` with every cache off. `setup-node` is configured without
`cache: npm`, so `npm ci` resolves the lockfile against the registry rather than
against a store an earlier run populated.

### What it does not duplicate

`benchmark:archive-portability` checks an extracted release archive with no
repository around it: every link resolves, every import has a manifest entry,
every documented script exists. It records the install and build leg as unrun,
since an archive has no lockfile install. This workflow adds that leg: `npm ci`,
`check:deps`, `build`, `check:bundle`, `docs:build`.

### How a missing file fails

The tree under test carries tracked content at the commit only. In
CI that is what `actions/checkout` produces; locally `verify-clean-clone.mjs`
materialises it with `git archive HEAD`. An untracked file, a gitignored
fixture, a build artefact left in a working directory and a tool that exists
only on the author's machine are all absent from it by construction, so anything
that needs one fails there while passing in the working tree.

`src/build/buildIdentity.ts` is in the script's required list because an
ignore pattern can untrack it while every working tree still builds.

### The check is proved capable of failing

`verify-clean-clone.mjs --drop <path>` removes a named file from the
materialised tree and must exit non-zero. The workflow's `negative-control` job
runs it on `src/build/buildIdentity.ts` and on `scripts/lint-sbom.mjs`, and
fails if either comes back green. It then runs the intact tree once more, to
show the check still passes when nothing is missing. Locally, the two drops
report:

```
required file absent from a clean clone: src/build/buildIdentity.ts
an npm script runs a file a clean clone does not have: scripts/lint-sbom.mjs
```

both at exit 1, against exit 0 for the intact tree.

### What it cannot establish

A clean clone on a GitHub runner is one operating system, one Node version and
one registry state. It says nothing about a machine behind a proxy, an
air-gapped install, or a dependency later yanked from the registry. The
workflow runs weekly as well as on tags for that reason: a clean-clone break is
often caused by something outside the commit that broke it.

Uncommitted work is invisible to the local script by design. It materialises
`HEAD`, and a stranger only gets what was pushed.

## The publication battery

```
npm run benchmark:publication:quick    # the fast subset, before a push
npm run benchmark:publication:verify   # every suite behind a published claim
```

Both write `benchmark-results/publication/battery-<tier>.json` and a Markdown
summary beside it, with one row per suite carrying its status, its duration and
the claim its evidence backs. Four statuses, counted separately and never
merged: `passed`, `failed`, `skipped` with the reason it could not run, and
`not-run` for a suite the battery never reached.

A suite that did not run is never printed as one that passed. The registry in `scripts/publication-battery.mjs` is the single list. `:verify`
is defined as everything in it, so a suite cannot be added without appearing
there, and the summary names every suite the running tier omitted.

`:quick` omits `backends`, `repro`, `scaling`, `result-verify`, `backends:gpu`
and `compare-platforms`: everything that measures rather than checks, plus the
two legs that need hardware or a second machine. It runs the correctness
set, in about 26 s: units, round-trip, contours, provenance, failure recovery,
seed sensitivity, archive portability, clean clone.

A green `:quick` is not a publication result. The summary prints that under its
own heading.

`:verify` fails on any suite that ran and failed, and on any *required* suite
that was skipped. Two suites are registered as not required, each with the
reason it cannot run in Node: `backends:gpu` needs a browser with a real WebGPU
adapter, and `compare-platforms` needs two recorded platform legs, which one
machine cannot produce. Both report as skipped with those reasons rather than
being dropped from the list.

## The frozen stable benchmark

One protocol, frozen for the stable line, chosen for reproducibility rather
than speed.

The protocol is fixed:

- Dataset: the start-screen sample object, swissSURFACE3D tile
  `2485_1109.copc.laz` (87.9 MB COPC; exact object and provider terms in
  `docs/credits.md`): streamed remotely, cold cache.
- Browser: current stable Chrome with WebGPU, one machine whose hardware is
  stated beside the results.
- Procedure: open the sample from the splash, no input until refinement
  settles; then one full orbit; then a Scan Report export.
- Metrics recorded: time to first rendered points; time to settled
  refinement; resident point count at settle; peak JS heap during the run;
  Scan Report export time.

Results are recorded per stable release from a real run on the stated
hardware, appended below with their date. No row exists until a run
produced it. No release has a recorded run yet.

## Bundle size

`npm run check:bundle` (`scripts/check-bundle-budget.mjs`) reads a fresh build
and fails when a budgeted chunk passes its ceiling. The ceilings, and the
reason for each raise or cut, are recorded in that script; the app shell
(`index-*.js`) and the `Viewer` chunk carry the tightest ones. The GPU backend,
the format decoders, the streaming workers, the Visual Export Studio and the
PDF engine load behind lazy boundaries, so a user who never opens a scan or
never makes a PDF does not download them.

```sh
rm -rf dist && npm run build:live && npm run check:bundle
```

## Test machine

Laptop, M3 Max, 16-inch, built-in display, macOS 26.5.
Browser: Brave. Rendering backend: WebGPU.

## Test 1: Drone LiDAR survey (LAZ)

A georeferenced drone survey.

| | |
|---|---|
| File | a drone survey LAZ file |
| Size | 75.7 MB |
| Points | 9,597,830 |
| Format | Compressed LAZ, georeferenced |
| Attributes | Intensity and classification present (classification codes are all 0: never classified) |

The file opens, recentres its large UTM coordinates and renders. It is over
the on-screen point budget, so it is voxel-downsampled on load and the viewer
shows the `shown / total` count.

A Linux run measured the parse stage for this file at 15.5 s, with about 3.7M
points kept on screen. This figure was not measured on the test machine.

This file's LAS header carries no System Identifier or Generating Software, so
the Scan Report shows no capture-sensor row. Many LiDAR exports leave those
header fields blank.

## Test 2: phone LiDAR scan (glTF)

A phone scan, in a format many LiDAR tools handle poorly.

| | |
|---|---|
| File | a phone scan exported as `.glb` |
| Size | 8.7 MB |
| Points | 55,288 |
| Format | glTF binary (`.glb`) |
| Capture | Phone with a LiDAR sensor, scanned with a phone scanning app, exported as `.glb` |
| Extent | 0.6 × 0.4 × 0.5 m |
| Density | 234,064 pts/m² |
| Spacing | 0.2 cm |
| Attributes | None: vertices only |

The scan (a small statue and its base) opened and rendered immediately on the
WebGPU backend, well under the point budget, so no downsampling was needed.
glTF and OBJ meshes are shown as their vertices (faces and materials are not
rendered); for a dense phone capture the vertex cloud reads clearly. The file
carries no RGB, intensity or classification, so those Scan Report rows read
"No". The scanning app's `.glb` export opened directly, with no conversion and
nothing uploaded.

## Test 3: Multi-gigabyte local LAZ (out-of-core path)

A file far larger than the browser can hold decoded at once, which the
out-of-core path streams from an OPFS-backed store without decoding it whole.

| | |
|---|---|
| File | 1.74 GB compressed LAZ |
| Format | Compressed LAZ, opened locally by drag-and-drop |
| Machine RAM | 36 GB |

The file opens through the out-of-core indexer: it is chunk-decoded into the
store and served to the viewer within the shared decode-memory budget, so it
never has to fit in one decoded buffer.

On this machine the file opened in about 1 minute 41 seconds on v0.6.7
(commit `5efd5257`), with the memory guards in place. This is one field
observation on a single machine and browser; open time depends on thermal
state, cache and other tabs, so read it as directional.

## Takeaway

Three scans of very different scale (a 9.6M-point georeferenced drone survey, a
55K-point phone capture, and a 1.74 GB out-of-core LAZ) all open from a single
drag-and-drop, in a browser tab, with no install and no conversion.

## Extreme-scale synthetic stress

These figures were captured against v0.3.3 and have not been re-run since.
They test bounded memory at 500M points and a 1B-point synthetic that runs
without OOM or thrash. They come from the stress harness in
`tests/streamingStressHarness.test.ts`, which drives the real
`StreamingPointCloud` + `StreamingScheduler` (over an `ArrayBufferRangeSource`)
through a scripted six-position orbit over synthetic COPC fixtures sized to
each tier. The fixture builder lives in `tests/fixtures/copc/scaledSynthCopc.ts`
and the report-generator test lives in `tests/streamingStressReport.test.ts`.

The harness uses an instant fake `ChunkDecoder` (it allocates the right
buffer sizes but does no laz-perf work), so the table records scheduler, cache
and eviction behaviour at scale, not decode throughput, which is benchmarked
separately on real `.copc.laz` files.

### Sandbox bench (Node, single-threaded, no GPU)

Generated with:

```sh
OPENLIDARVIEWER_STRESS_REPORT_TIERS="1M,10M,100M,250M,500M,1B" \
  npx vitest run tests/streamingStressReport.test.ts
```

| Tier | Source points | Peak resident | Peak GPU est. | Tick mean | Tick p95 | Thrash | Wall time |
|---|---|---|---|---|---|---|---|
| 1M | 1,000,000 | 492,678 | 0.0 MB | 0.60 ms | 0.67 ms | 0 | 0.01 s |
| 10M | 10,000,000 | 2,740,256 | 0.0 MB | 2.04 ms | 2.13 ms | 0 | 0.04 s |
| 100M | 100,000,000 | 5,999,517 | 0.0 MB | 11.64 ms | 19.21 ms | 0 | 1.72 s |
| 250M | 250,000,000 | 5,912,148 | 0.0 MB | 76.96 ms | 84.82 ms | 0 | 0.96 s |
| 500M | 500,000,000 | 4,706,859 | 0.0 MB | 4.76 ms | 5.16 ms | 0 | 0.08 s |
| 1B | 1,000,000,000 | 5,989,470 | 0.0 MB | 8.10 ms | 14.26 ms | 0 | 2.56 s |

(The GPU-estimate column reads 0 because the synthetic fake-decoder path
doesn't call `recordResidentBytes`: a benchmark-instrumentation gap, not
a runtime omission. The live `StreamingRenderer` records real GPU bytes
on every upload.)

### What the numbers show

* Bounded residency at every tier. Peak resident point count never
  exceeds the hysteresis cap (`1.5 × pointBudget` ≈ 6 M points at the
  `balanced` quality preset). The 1B tier resolves with the same residency
  footprint as the 100M tier, so residency follows the budget, whatever
  the source size.

* Zero thrash. No node was added → evicted → re-added within the
  5-second thrash window across any tier. The hysteresis-aware eviction
  (eviction hysteresis) + sibling-retention bonus + parent-protection rules
  all hold at 1B points.

* Scheduler cadence. Mean tick wall-time stays under 80 ms even at
  250M (the worst tier here: its 50K-node hierarchy is the largest in
  the suite; 500M and 1B use 25K and 50K points per node respectively, so
  their hierarchies have fewer nodes and faster ticks). At 100M / 500M /
  1B the scheduler comfortably fits inside the 16.6 ms 60-fps budget on
  this sandbox; at 250M it slips to ~20 to 30 fps cadence.

* Wall time = scheduler + decode-loop wait, not laz-perf. The 100M
  and 1B rows are dominated by the harness's microtask-resolved fake
  decoder draining its work queue across the orbit, not by any single
  scheduler tick. Real-world wall time depends on laz-perf decode +
  network bandwidth and is measured separately against actual COPC
  files.

### Result

Bounded memory and zero thrash hold at 1B points, and the scheduler cadence
fits a 60-fps frame at 500M on this sandbox. The 250M tick latency is the weak
point, as the table shows. The dispatcher refuses to start a decode that would
take resident plus in-flight points past the hysteresis cap
(`1.5 × pointBudget`), so residency is bounded by design rather than by orbit
length. The harness bounds are upper limits set per tier.

## Streaming fast-navigation measurement

The stress harness above shows bounded residency and thrash-free eviction on
a settled orbit, not behaviour under fast motion. This harness drives the real
`StreamingScheduler` through a scripted fast navigation and records the
latencies the streaming path pays under motion, as a baseline. It
does not change scheduler admission, eviction, commit or upload; every number
comes from an existing interface: the source's `decodeMeta` /
`readNodeChunk`, the decoder, and the scheduler callbacks (`onNodeReady`,
`onNodeEvicted`, `onTick`).

### What it records

| Component | Where measured | Node result |
| --- | --- | --- |
| frame time p50/p95/p99 | device only | unavailable: no render loop, no GPU |
| node decode time | Node scheduler-drive | measured (see caveat below) |
| queue wait time | Node scheduler-drive | measured |
| mesh creation / GPU upload | device only | unavailable: no GL context |
| first-render latency | Node scheduler-drive | measured |
| peak decoded-but-not-resident memory | Node scheduler-drive | measured (≈ 0 on the immediate-commit path) |

Supporting, directly measured: scheduler-tick CPU per frame, peak in-flight
decode footprint, nodes resident / evicted, thrash events, peak resident points.

### Node-simulated, and why

Node has no render loop to time a frame and no GL context to build or upload a
mesh. The harness marks `frameTimeMs` and `meshCreationMs` `unavailable` with a
reason, and `validateNavigationRecord` refuses a Node record that claims to
have measured either. The scheduler, decode queue, residency and eviction are
pure TypeScript and run as they do in the browser, so the four scheduler-side
latencies are measurements of the real code.

One caveat travels with the numbers and is written into the record's `notes`:
`nodeDecodeMs` measures the harness's representative typed-array assembly, not
laz-perf LAZ decompression. The synthetic fixture's chunk bytes are placeholders
(the same reason the stress harness uses an instant decoder), so a real LAZ
decode cannot run over them. The Node decode figure is therefore a floor; the
true per-node decode is heavier and is captured on device.

### How the workload reaches the budget boundary

A fixed wide frustum exercises only admission backpressure: the whole scene
stays wanted, so the scheduler fills to the `1.5 × pointBudget` hysteresis cap,
defers the rest and evicts nothing. Measuring the eviction path (the "regions
pulsing" churn) needs a moving wanted set and real elapsed time. The harness
arranges both without changing a scheduler setting:

- The wanted set has to move. The navigation flies a tight orthographic
  window (~18 % of the extent per axis) between scattered dwell targets, so
  nodes leave the frustum as the window passes.
- Wall-clock has to advance past the 2 s eviction defer window. The
  scheduler holds an unwanted node for `DEFAULT_EVICT_DEFER_MS = 2000 ms` before
  dropping it, so the harness hops-and-dwells over real seconds (it does not fake
  the clock), and revisits earlier targets inside the 5 s thrash window so an
  evicted region reloads.

The point budget is set below the source point count on purpose: at a preset
budget (2.5M points) a test-tractable fixture never evicts.

### Running it

```
# Node baseline: writes docs/validation/streaming-navigation-baseline.json
npm run benchmark:streaming-nav

# The always-on contract + honesty test (part of the normal gate)
npx vitest run tests/benchmark/streamingNav.test.ts
```

The Node record's `frameTimeMs` and `meshCreationMs` are the two blanks. Fill
them on a real device:

```
# Point OLV_STREAMING_PERF_COPC at a large .copc.laz built from a register
# dataset, then, on a machine with a real GPU:
OLV_STREAMING_PERF_COPC=/path/to/scan.copc.laz \
STREAMING_NAV_DEVICE_WRITE=1 npx playwright test \
  tests/e2e/streamingNavPerf.spec.ts --project=gpu --headed
```

That spec (`@gpu`, opt-in, skips when the variable is unset) loads the scan, drives a
scripted orbit, samples frame times off the browser's own `requestAnimationFrame`
cadence, and reads the `?debug=1` metrics overlay for the live streaming
counters: writing `docs/validation/streaming-navigation-device.json`. A device
record and a Node record are compared only within the same runtime, browser, OS
and backend; pooling across machines produces a figure that describes nothing.

### The committed baseline

`docs/validation/streaming-navigation-baseline.json` is the first recorded run,
tagged with the revision it was measured against. It is a measurement on one
machine, not a reproducibility hash: timings never repeat exactly, so the
normal gate never regenerates or diffs it (the writer is gated behind
`STREAMING_NAV_WRITE=1`). It shows the evictions, thrash events and queue-wait
tail.

---

## Binary EPT decoding

Binary EPT tiles are decoded on the page. A decode worker exists and is off; the
limits it would run under are in `src/io/ept/eptBinaryDispatch.ts` and are not
measured crossover points. No timing is published here yet.

The first script times the decoder alone, in Node, for tiles of 50,000, 100,000,
250,000 and 500,000 points of 31 bytes. Each size runs in its own process: one
cold decode, ten warmups and eleven measured decodes, with every output channel
of every decode checked. It prints the median, the p95 and the host as JSON.

```
npm run benchmark:ept-binary-decode
node scripts/bench-ept-binary-decode.mjs --sizes 50000,100000 --out decode.json
```

The second runs one orbit, zoom, quality change and close in a browser on a
dataset made in memory, once with tiles decoded on the page and once in the
worker. The pairs alternate which goes first. The root tile loads in the open.
The other tiles are held by the script's own server and let through during the
orbit, the zoom and the quality change, and each of those parts sends inputs
until its tiles are decoded. The close is taken on a loaded view.

For each part, the open included, the record has the delay from every input to
the end of the next frame, the same for the inputs that met a running decode,
the frames over 50 ms, and how many tiles were decoded and how many of those met
an input. The open has no inputs. For the run it has the time to the first
points, the tile bytes read and, in Chromium, the highest JavaScript heap
reading of the page, which leaves out the worker's own heap. The script fails
when no tile was decoded in one of the three parts, or when the two paths read
different tiles or end on a different view. A measurement also fails when one of
those parts had no input during a decode.

```
# One short pair: checks that both paths work, and asserts no time
npx playwright test tests/e2e/eptDecodePaths.spec.ts --project=deterministic

# A measurement: 30 pairs, one close each
OLV_EPT_PATHS_PAIRS=30 OLV_EPT_PATHS_DEPTH=2 OLV_EPT_PATHS_POINTS=100000 \
OLV_EPT_PATHS_THERMAL="nominal" OLV_EPT_PATHS_OUT=paths.json \
npx playwright test tests/e2e/eptDecodePaths.spec.ts --project=deterministic --workers=1 --headed
```

`enoughInputs` in the record is false when the orbit, the zoom or the quality
change has fewer than 30 inputs that met a decode, or the close fewer than 30.
Compare records only within one machine, browser and graphics backend, and take
them with nothing else running.

`?streamMarks=on` keeps the timing marks of streaming jobs in the page as
`window.__olvStreamMarks`. A job has a number and no name or address, and the
marks are not sent anywhere. `decode` is the time the decoder itself ran, on the
page or inside the worker, and `transfer` the way back from the worker; binary
EPT tiles report both. `decode-request` runs from the end of the read to the
decoded tile being on the page, for every format. In a worker it includes
starting the worker, waiting for it and both transfers, so it is not a decode
time. The deployed build ignores this flag and `?eptBinaryWorker=on`.

## Editable copy memory

`npm run benchmark:editable-copy-memory` runs the steps of Open editable copy on
a generated COPC scan: read every point of the clip, write LAS 1.4, and load
that file. Each size runs in its own Node process, and the figure is the growth
of the process's high-water resident size, so the points read, the file bytes
and the loaded scan all count, with memory still waiting for collection. The
scan is generated inside the decoder and takes no memory of its own.

The highest of three runs, in MB, on an Apple M3 Max with Node 22.18.0:

| Points | 30-byte records | 38-byte records | 100-byte records |
| ---: | ---: | ---: | ---: |
| 250,000 | 102 | 134 | 239 |
| 1,000,000 | 253 | 371 | 724 |
| 2,000,000 | 493 | 626 | 1,382 |
| 4,000,000 | 955 | 1,180 | 2,653 |
| 8,000,000 | 1,825 | 2,288 | 5,052 |

The app estimates 100 MB plus 60 bytes per point and 7 bytes per byte of the
point record, which is at least a tenth above every figure from 1,000,000 points
up. The peak varies between runs: a separate run gave 288 MB for 1,000,000
points of 30 bytes. A browser adds the
graphics buffers of the copy and the parts of the streamed scan still loaded,
which Node does not measure.

## Profile section measurement

`npm run benchmark:profile-section` puts the v0.6.7 profile section against its two
performance targets: no unbroken main-thread extraction task above 100 ms on a typical
dataset, and hit-test latency that stays inside a frame.

The harness is `tests/benchmark/profileSection.test.ts`, the record schema is
`benchmarks/performance/profileSectionRecord.ts`, and the scene comes from
`benchmarks/fixtures/profileSectionCloud.ts`. It drives the shipped modules,
`extractProfileSection`, `extractProfileSectionChunks`,
`selectProfileSectionLod`, `selectProfileSectionLodChunks` and
`profileHitTest`.

### The scene

Points come from the R4 additive recurrence on the generalised golden ratio phi4,
the real root of x^5 = x + 1, with the conventional 0.5 offset. Four dimensions:
two place the return, one chooses its class, one carries the ground noise and the
canopy depth. The generator has no pseudo-random source, so a given point count
always produces the same bytes, and the low-discrepancy set makes a corridor's
accepted count a function of its area rather than of random clumping.

Heights come from `groundElevationAt` over the surface `syntheticCloud.ts`
already ships, so both fixtures sample the same landscape. Returns are dealt
round-robin across four sources at 4 returns per square metre, each source in its
own float32 buffer read into the project frame through a float64 offset, which is
the arrangement the section seam hands the extractor. Every source spans the whole
tile, so the bounds pre-test skips nothing and every source point is examined.
The corridor is the one a caller gets by supplying no width at all:
`AUTO_CORRIDOR_FRACTION` of the section length. The section line crosses the tile,
so almost every return goes through the full corridor test rather than the cheap
chainage reject.

### What was measured

One warm-up and five recorded runs per series, on an M3 Max under Node
v26.7.0, darwin 25.5.0, at revision 3565dbd5 plus the change that yields
during selection. The durations below are wall-clock on that host and will
differ on another one. The counts, the accepted totals and the derived
footprints will not.

| source points | accepted | whole-run median ms | chunked total median ms | longest slice median ms | longest slice max ms | peak buffers MiB | derived transient MiB |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1,000,000 | 95,896 | 30.183 | 30.638 | 3.364 | 3.411 | 12.3 | 9.0 |
| 5,000,000 | 479,442 | 120.215 | 127.090 | 3.091 | 4.068 | 39.8 | 38.4 |
| 10,000,000 | 958,877 | 243.026 | 248.981 | 3.400 | 4.260 | 79.5 | 76.8 |
| 25,000,000 | 2,397,156 | 595.858 | 607.763 | 6.098 | 6.143 | 271.4 | 271.4 |

Whole-run interquartile ranges were 1.04, 0.32, 3.19 and 0.78 ms, at most 1.3 % of
the median at any size, and the record carries every raw value. A slice is one
`next()` call on the generator, which is exactly one uninterrupted task. The
largest slice is always the final one, because it carries `finish()`, the
copy-out that sizes the section arrays.

Peak memory is read two ways. Process RSS reads near zero at the large sizes: the process already holds the
source buffers and satisfies the extraction out of pages it has not returned. Live
ArrayBuffer bytes follow the section arrays themselves, and land within 4 % of the
footprint derived from the accepted count and the builder array widths from 5M
source points upward. At 1M they run 37 % above it, because that run is short
enough that the storage the builder's last doubling released was still live when
the reading was taken. Both are deltas above a post-collection baseline, so they
need `npm run benchmark:profile-section:gc`; without `--expose-gc` the baseline
still holds the previous repeat's garbage and the delta understates the transient.

Selection, index build and hover, at a display cap of 200,000. The shipped cap
is `MAX_DRAWN_RETURNS`, 120,000, in `src/app/profileWorkbenchSection.ts`; the
larger figure is measured here because it is the slower of the two and because
the recorded baseline was taken at it. Selection is reported in the same two
columns as extraction: `selectProfileSectionLod` run to completion, which is one
uninterrupted task, and the longest single slice of
`selectProfileSectionLodChunks` at a chunk of 65,536 steps.

| section returns | run to completion, median ms | run to completion, max ms | longest slice median ms | longest slice max ms | slices | index build median ms | slowest of 4,000 hovers ms |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 479,442 | 102.219 | 108.186 | 20.233 | 20.648 | 68 | 4.099 | 0.033 |
| 958,877 | 173.108 | 178.495 | 24.905 | 26.247 | 127 | 2.530 | 0.083 |
| 2,397,156 | 381.401 | 389.434 | 28.743 | 28.832 | 303 | 2.723 | 0.031 |

The longest slice is the one that sorts the occupied buckets into spread order,
the one step of the selection that cannot be resumed part-way, not the slice
with the most returns. The walk yields immediately before it, so that step
stands alone.

### Against the targets

The chunked extraction path meets its target at every size measured: the longest
uninterrupted task is 6.1 ms at 25M source points, sixteen times inside the 100 ms
bound, and it grows with the chunk rather than with the scene. Against that,
`extractProfileSection` misses the target from 5M source points upward. That helper
drives the generator to completion without returning to its caller, so the whole
of it is one uninterrupted task: 127 ms at 5M, 247 ms at 10M, 605 ms at 25M. Which
target a section meets is therefore a property of the caller. A host that calls
the wrapper has no chunking, whatever the generator underneath it offers.

Hit-testing meets its target with room to spare. The slowest of 4,000 hovers at
200,000 displayed points was 0.083 ms against a 16.7 ms frame, and the index build
is 2.5 to 4.1 ms, a sixth to a quarter of a frame and paid once per section rather
than per hover.

Selection reads the same way as extraction. The chunked path meets the bound at
every section measured: the longest uninterrupted task is 28.8 ms over 2,397,156
returns. It grows far more slowly than the section does: five times the returns
buy 40 % more slice, because the bucket sort sets the longest slice and the
number of returns barely moves it. `selectProfileSectionLod` run to completion still misses
the bound at every section measured, 108 ms over 479,442 returns and 389 ms over
2,397,156, for the same reason `extractProfileSection` does: the helper never
returns to its caller. Selection cost follows the section size rather than the
cap, at 0.16 to 0.23 microseconds per return across the ladder. The stated
target names extraction, so this is the same 100 ms read against the
neighbouring stage, with the threshold unchanged and the stage it is read
against stated in the record's `verdicts` and `notes`.

The docked workbench pumps both stages through one scheduler under one budget,
`SLICE_BUDGET_MS` in `src/app/profileWorkbenchSection.ts`, so the section a user
opens is walked and then thinned across frames rather than in two blocking
passes.

### Running it

```
# Writes docs/validation/profile-section-baseline.json
npm run benchmark:profile-section

# The same run with --expose-gc, which the memory columns need
npm run benchmark:profile-section:gc

# The always-on contract + honesty test (part of the normal gate)
npx vitest run tests/benchmark/profileSection.test.ts
```

### The committed baseline

`docs/validation/profile-section-baseline.json` is one recorded run, tagged with
the revision it measured. It is a measured-on-this-machine artifact, not a
reproducibility hash: timings never repeat exactly, so the normal gate never
regenerates or diffs it, and the writer is gated behind `PROFILE_SECTION_WRITE=1`.

Every verdict in it is derived from a measurement by `recomputeVerdicts`, and
`validateProfileSectionRecord` refuses a record whose stored verdicts disagree
with that recomputation or whose thresholds are not the two constants the targets
are stated as. A record carrying a measurement over the line and a threshold
widened to fit it does not validate.
