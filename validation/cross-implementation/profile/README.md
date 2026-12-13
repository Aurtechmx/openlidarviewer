# Section-profile cross-implementation fixtures

Point clouds and independent references for `MEAS-PROFILE`, the corridor profile
`src/render/measure/profileSampler.ts` samples along a section line.

A corridor profile is two operations: place every point on the line (chainage and
perpendicular distance in the map plane), then reduce each station's corridor to
one elevation with a type-7 quantile. Neither reference stage uses this
repository's code. Chainage and distance come from OGR's SpatiaLite functions
(`ST_Line_Locate_Point`, `ST_Distance`), and the quantile from R's
`quantile(type = 7)`, the implementation the type numbering comes from.

## Fixtures

- `profile-ramp.csv`: 257 stations at 1 m over an axis-aligned line, ten
  corridor points per station whose elevations form an exact arithmetic
  progression across the corridor, plus returns outside the corridor and beyond
  both ends that the gates must drop. The progression gives the type-7 quantile
  a closed form, `q(p) = first + step · (p/100) · (n − 1)`, so the expected
  series comes from the surface equation, not from a second copy of the
  reduction. Every coordinate is a multiple of 1/2048 and exactly representable
  in Float32, so both sides read identical numbers.
- `profile-caps.csv`: a 33-station section with thirteen probes past each end:
  five inside the cap, six in the region where a distance-to-segment corridor
  and a rectangle with square ends disagree (cross-line offset within the band,
  chainage no further past the end than the band, more than the band from the
  endpoint), and two outside on either rule. The six carry an elevation 40 m
  below the ground, so admitting one moves the station's p25 by tens of metres.
  This fixture is supplementary and not part of the MEAS-PROFILE-OGR-R-CORRIDOR
  study, whose two fixtures place their beyond-the-end returns far enough out
  that both rules reject them, as that study records in its own
  `scope.unsupported`.
- `profile-endcap.csv` holds eight probes, one per decisive case of the
  corridor's shape at the ends, all at one elevation because the measurement
  here is membership rather than height. `profile-caps.csv` answers the shape
  question through the p25 of two stations and holds every probe at least
  0.125 m clear of the cap boundary; this fixture answers it point by point and
  puts two probes exactly on a threshold, one on the start cap and one on the
  lateral band. The band is 2.5 m so that 1.5² + 2² = 6.25 = 2.5² puts the cap
  probe on the boundary with no rounding on either side. This fixture is
  supplementary: it belongs to no study and promotes nothing.
- `profile-scatter.csv`: an oblique line, irregular corridor populations
  including single-point and empty stations, classified vegetation, building and
  noise returns above the ground, and ground returns outside the corridor. No
  closed form applies; this is the fixture the external reference is for.
- `profile-section.csv`: points around an oblique section line, for the
  per-point projection check. `profile-section__expected.csv` holds each
  point's chainage and lateral offset as constructed. Both are written by
  `scripts/make-profile-section-fixture.mjs`.

The first four are written by `scripts/make-profile-fixture.mjs`, with their
parameters in `scripts/profile-fixture-params.mjs`.

## References

- `profile-quantile.R`: the reduction stage, R's type-7 quantile per station.
- `profile-ramp__corridor.csv`, `profile-scatter__corridor.csv`: the corridor
  tables SpatiaLite produced: one row per point that passed the corridor and
  classification gates, carrying its station and its elevation verbatim from
  the fixture. Nothing re-prints an elevation, so no agreement here can be an
  artefact of a shared formatter.
- `profile-ramp__profile.csv`, `profile-scatter__profile.csv`: the reference
  series: station, corridor count, and one column per percentile.
- `profile-caps__corridor.csv`, `profile-caps__profile.csv`: the same two
  stages over the end-cap fixture.
- `rerun-2026-12-09/`: the ramp and scatter references run again on
  2026-12-09 with the station rule below, with its own
  `reference-runs-profile.json`. The tests compare the sampler against this
  re-run; the files beside the fixtures stay as the study recorded them. The
  re-run used GDAL 3.13.3 and R 4.6.1, the study's run GDAL 3.13.1 and
  R 4.4.1. On the scatter fixture the rule moves end stations 0 and 240, and
  stations 216, 217 and 221 differ by 4×10⁻¹⁵ m or less from the newer tool
  versions. The ramp outputs are byte for byte the same.
- `profile-endcap__membership.csv` holds one row per probe, carrying SpatiaLite's
  `ST_Distance` to the section segment at the precision ogrinfo printed it, the
  `ST_Distance <= band` verdict, an `ST_Intersects` verdict against an explicit
  square-ended POLYGON, and whether the distance came back exactly equal to the
  band. The distance is what the reference contributes; the comparison is
  reported next to it.
- `profile-section__projection.csv`: `ST_Line_Locate_Point` and `ST_Distance`
  per point of `profile-section.csv`, written by
  `scripts/run-profile-section-reference.mjs`, which records its run in
  `reference-runs-profile-section.json`.

Exact commands, tool versions and resolved paths are in
`reference-runs-profile.json` for the study's run and in
`rerun-2026-12-09/reference-runs-profile.json` for the re-run, written by
`scripts/run-profile-reference.mjs`. The end-cap run records to
`reference-runs-profile-caps.json` and the membership run
(`scripts/run-profile-endcap-reference.mjs`) to
`reference-runs-profile-endcap.json`, so `reference-runs-profile.json`, which the
study record lists with its sha256, stays unchanged.

## Station membership

A point feeds a station only when its chainage lies between the line ends. The
corridor itself is a capsule, but a point in an end cap lies before the start
or past the end, so no station counts it. The reference query applies the same
rule with a plan-view dot product against the line direction.

## The seven end-cap cases

`sampleProfile` admits a point when its distance to the finite segment is within
the band, so the corridor is a capsule: a rectangle between the endpoints closed
by a half-disc of radius `band` at each end. The eight probes in
`profile-endcap.csv` are the cases that pin that shape down, on a 32 m section
with a 2.5 m band.

| Case | Probe | Position | In the corridor |
| --- | --- | --- | --- |
| 1 | `c1-start-cap-inside` | (−1, 0.5) | yes, 1.118 m from the start endpoint |
| 2 | `c2-start-cap-boundary` | (−1.5, 2) | yes, exactly 2.5 m from the start endpoint |
| 3 | `c3-square-corner` | (−2.5, 2.5) | no, 3.536 m from the segment |
| 4 | `c4-start-cap-outside` | (−1.5, 2.03125) | no, 2.525 m from the start endpoint |
| 5 | `c5a-end-cap-inside`, `c5b-end-cap-outside` | (33, −0.5), (33.5, −2.03125) | yes, then no; cases 1 and 4 mirrored to the end cap |
| 6 | `c6-body-inside` | (16, 2.46875) | yes, 2.469 m from the line |
| 7 | `c7-body-boundary` | (16, 2.5) | yes, exactly 2.5 m from the line |

All eight probes lie inside a corridor with square ends, which the reference
states in the `rect` column, so no agreement in this set can come from the
rectangle rule. Case 3 discriminates: the square corner sits at exactly the band
on both axes, which a square-ended corridor admits, and 2.5·√2 = 3.536 m from
the segment, which the capsule rejects. It is 1.036 m clear of the capsule's
boundary, so its verdict shows which shape the implementation has, not how it
rounds. Cases 4 and 5b each sit at a cross-line offset of 2.03125 m and a
chainage 1.5 m past their end, inside the square-ended rule, and each is
rejected because its distance to the endpoint is 2.525 m. With cases 1, 2 and 5a
admitted, that fixes the end of the corridor as a circle centred on the endpoint
and not any straight cut.

Cases 2 and 7 sit exactly on a threshold, so each implementation's verdict
depends on whether its comparison is inclusive. `sampleProfile` rejects on
`nearSq > bandSq`, a strict comparison of squared distance against squared band,
so equality is admitted. The reference query is `ST_Distance(...) <= band`, so
equality is admitted there too. `ST_Distance` returns the band itself, which the
`onBoundary` column records, and moving either probe one Float32 ulp outward
flips the sampler to reject, which `tests/profileEndcapMembership.test.ts` runs.

The comparison is `tests/profileCrossCheck.test.ts`, with the end caps in
`tests/profileCapsCrossCheck.test.ts`, the seven membership cases in
`tests/profileEndcapMembership.test.ts` and the per-point projection in
`tests/profileSectionProjection.test.ts`; the study record is
`validation/cross-implementation/studies/MEAS-PROFILE-OGR-R-CORRIDOR.study.json`
and the protocol it runs under is
`validation/protocols/PROTO-PROFILE-OGR-R-CORRIDOR.protocol.json`.
