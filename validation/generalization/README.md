# Generalization register

Nothing in this register is evidence. It holds inferences, not measurements:
one record per step from what a study measured to what somebody believes because
of it. No record here moves an evidence level, and no record here is a result.

Today the register asserts no generalisation. It holds one refusal and one
example.

## What is here

| File | What it is |
| --- | --- |
| `generalization-record.schema.json` | What a generalisation record must state |
| `records/SLOPE-HORN-BEYOND-ANALYTIC-DEM.generalization.json` | A reach this project refuses to make, written down as a record |
| `records/EXAMPLE-*.generalization.json` | One example, counted nowhere |
| `../../scripts/verify-generalization-record.mjs` | The verifier, exit 1 on a bad record or an empty register |
| `../../tests/generalizationRecord.test.ts` | Proof each refusal fires for its own reason |

## What a record has to state

Every study in this repository ran on specific data under specific parameters:
the slope agreement with GDAL on one analytic DEM, the ground-filter comparison
on five synthetic scenes, the benchmark numbers on one machine. A record shows
where such a measurement stops and an extrapolation starts. It states:

- the study or claim it reasons from, by an id that resolves in the register
  its kind names;
- what that study measured, in the study's own terms;
- one axis of extrapolation (terrain type, sensor, density, CRS, scale), with
  the range the study covered and the range the record reaches to;
- the sentence asserted, written so a reader can disagree with it;
- the basis;
- a boundary, which may not be empty.

Each record covers one axis. A reach across terrain, sensor and density at once
would hide which axis it is weakest on.

## The basis vocabulary

Five bases, in three families:

| Basis | What it is |
| --- | --- |
| `measured-second-dataset` | Re-measured on an independent dataset that differs along this axis |
| `measured-parameter-sweep` | Re-measured across the axis inside one study |
| `mechanism` | Argued from the algorithm or the mathematics; nothing new was measured |
| `analogy` | Argued from resemblance to another product or another system |
| `assumed` | Nothing supports it, and the record exists to say so |

The last three exist so that an inference resting on nothing is still written
down rather than made silently; the verifier makes sure it is never read as one
of the first two. Only a measured basis can reach status `supported`, and an
assumption cannot reach `argued`. A record at `supported` has to name the
second measurement: a study id other than the source's own, and datasets that
exist in `validation/datasets/dataset-register.yaml`.

## What the verifier refuses

- a source id that resolves nowhere;
- an unsupported basis at a status that asserts the reach holds (the main rule);
- a real record reasoning from an `EXAMPLE-` study, which measured nothing;
- a second measurement that turns out to be the first study;
- an `extrapolatedTo` that repeats `measuredRange`, so nothing is extrapolated;
- a `supported` record reaching to "any sensor" or "all terrain", since no
  measurement covers an unbounded set;
- an empty boundary;
- the same reach filed twice at two statuses;
- an empty register. If every record were deleted, or one stopped parsing, the
  check fails; an empty register has to be a decision written down here.

## What it cannot do

It cannot tell a sound inference from an unsound one. Nothing reads the argument
in `basis.statement`, so a well-formed record with a nonsensical mechanism
passes. The verifier only ensures the step is written down and attributable.

## The refusal

`SLOPE-HORN-BEYOND-ANALYTIC-DEM` is a `refused` record: the reach from one
analytic fixture to terrain in general, which the claim register already
prohibits in words. As a record, a check can read the refusal, and an edit that
starts making the inference has to delete it.
