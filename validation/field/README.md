# Field studies (E5)

This container is empty. No field study has been run.

`studies/` holds one record, `EXAMPLE-DTM-FIELD-CHECK.field.json`, prefixed
`EXAMPLE-` and marked `example: true`. It is a filled-in template. No instrument
was set up, no checkpoint was surveyed, and nobody went to a site.

## What is here

| File | What it is |
| --- | --- |
| `field-study.schema.json` | What a field study record must state |
| `studies/EXAMPLE-*.field.json` | One example, counted nowhere |
| `EXAMPLE-protocol.md` | The preregistered protocol the example points at |
| `../../scripts/verify-field-study.mjs` | The verifier, exit 1 on a bad record |
| `../../tests/fieldStudyRecord.test.ts` | Proof each refusal fires for its own reason |

## What a record has to state

An instrument with a stated accuracy and a calibration date, the survey method
and reference frame, where the checkpoints came from and how many there were,
how each one was used, how many operators worked and whether they were
independent of each other and of this project (`operators.members` holds one
`{affiliation, independent}` entry per operator), a protocol frozen before anyone
went to the site, and an explicit list of what the study does not cover.

## What the verifier refuses

The main refusal is checkpoint leakage. `src/validation/checkpointAccuracy.ts`
refuses a checkpoint set whose members were used as control, in registration,
for parameter tuning or for manual correction, since an accuracy figure over
them measures the fit, not the error. `verify-field-study.mjs` applies the same
refusal to a whole record, which can carry leaked checkpoints and an RMSE
without passing through that function.

It also refuses a protocol registered after fieldwork started, a tolerance edited
after the fact (the protocol digest stops matching), an operator affiliated with
this project counted as independent, any operator recorded as not independent, a
status the numbers do not support, summary statistics that contradict each other
(|bias| above RMSE, RMSE above the largest residual, NMAD above 1.4826 times the
largest residual), and a scope broader than the strata surveyed.

The statistics checks allow a slack of 1e-9 relative to the larger figure plus
half a unit in the last decimal place each figure was reported with, so two
values rounded to the millimetre may differ by up to a millimetre.

An RMSE below the reference instrument's stated accuracy σ is a warning. It fails
only when n·RMSE²/σ² is below the lower 1% quantile of χ² with n degrees of
freedom (tabulated for n ≤ 30, Wilson–Hilferty above): a value that small would
occur less than 1% of the time if the reference errors alone had standard
deviation σ. The record format does not say whether a figure is presented as
product accuracy, so a null `uncertaintyCombinationId` is not checked on its own.

## When it fills

E5 needs real instruments, ground and surveyors. The container stays empty
until a record meets the verifier.
