# Impact records

This container is empty. No institutional use, research output or citation has
been recorded, and `summary.json` records a count of zero. A verified record by
project members counts in `countedRecords` and `byProjectMembers`; `byOthers`
stays 0 until someone outside the project uses the software.

`records/` holds one record, `EXAMPLE-RESEARCH-OUTPUT.impact.json`, prefixed
`EXAMPLE-` and marked `example: true`. It is a filled-in template.

## What is here

| File | What it is |
| --- | --- |
| `impact-record.schema.json` | What an impact record must state |
| `records/EXAMPLE-*.impact.json` | One example, counted nowhere |
| `summary.json` | Built from records that verify; examples and unverified records are excluded and listed |
| `../../scripts/verify-impact-record.mjs` | The verifier, exit 1 on a bad record |
| `../../scripts/build-impact-summary.mjs` | The builder, `--check` for staleness |
| `../../tests/impactRecord.test.ts` | Proof each refusal fires for its own reason |

## What a record has to state

What happened, who it happened at, and a source anyone can resolve: a DOI,
an arXiv id, a PubMed id, an ISBN, a handle, a Software Heritage identifier, or
an https URL with an independent archive snapshot beside it. Plus how the source
was checked: who checked it (`verification.by`), by what method, and on what
date (`verifiedAt`, left out only when the method is `not-verified`), and
whether the work was done by this project's own members.

## What the verifier refuses

A record with no verifiable source may not sit at status `verified`. The
vocabulary keeps `personal-communication` and `unpublished` so a record can state
what it is; those never reach a count. It also refuses a
verified URL with no archive snapshot, a "verified" status next to a
`not-verified` method, a self-report standing in for verification, a record
that does not say who checked it, a date later than today in UTC, the project's own authorship
filed as institutional adoption, and the same source recorded twice.

It does not fetch anything: a DOI that passes the shape check here has not been
resolved by the script, and the record names who resolved it and when.
