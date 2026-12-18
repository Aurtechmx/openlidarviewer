# Contributing to OpenLiDARViewer

Contributions to OpenLiDARViewer are welcome. The project is open source and
maintained by Aur Technologies and OpenLiDARViewer contributors.

## Getting started

These commands use nvm. If you manage Node another way, select the version in
[.nvmrc](../.nvmrc) and skip the nvm command. See the
[toolchain](../docs/governance/REPRODUCIBILITY.md#environment) for npm and release requirements.

```bash
git clone https://github.com/Aurtechmx/openlidarviewer.git
cd openlidarviewer
nvm install
npm ci
npm run dev
```

Node.js `^22.18.0` or `>=24.11.0` is required (the `engines` field in `package.json`).

## Reporting bugs

Open a GitHub issue and include:

- what you expected to happen, and what actually happened
- steps to reproduce
- your browser, OS, and GPU if it is relevant
- the file format involved

A small sample file that reproduces the issue, or a description of the file's
structure, makes the report much easier to act on.

## Suggesting features

Open an issue describing the use case and the problem it would solve. Check
the open issues first, since the same idea may already be under discussion.

## Pull requests

Branch from `main` and keep each change focused. Before opening a PR, run:

```bash
npm run typecheck
npm test
npm run build
```

`npm test` runs the whole unit suite. It is large, so it is also split into
five coverage-complete buckets you can run individually (and CI runs in
parallel): `npm run test:unit`, `test:export`, `test:terrain`, `test:ui`, and
`test:slow`. `npm run test:buckets:verify` checks that the buckets cover the
full suite. Playwright
specs run via `npm run test:e2e`.

Keep the module boundaries intact: one file per format or concern, and
analysis modules must not import the renderer.

### Branching, and reading your own diff

Cut every branch from current `main`. When a branch has to start from another open PR, name that PR on the `Stacked on:` line, because it changes how the
branch has to be landed.

Branches are squash merged. After the parent PR is squash merged, rebase onto
current `main`. `npm run lint:pr-hygiene` checks this,
and CI runs it on every PR.

The three-dot form lists what a reviewer sees in the PR; the two-argument form
lists how the two trees differ right now:

```bash
git diff --name-only origin/main...HEAD   # what a reviewer sees
git diff --name-only origin/main   HEAD   # how the two trees differ right now
```

## Testing policy

New functionality must ship with automated tests covering it. Bug fixes too:
a fix comes with a test that fails before the change and passes after.

The algorithmic core is test-first (Vitest); the renderer is covered by
Playwright. Where a change corrects a published number or a declared unit,
the test asserts the corrected value rather than the code path that produces
it.

CI enforces this:

- CI runs the full suite on every push and pull request, and a red suite
  blocks the merge;
- `npm run test:buckets:verify` asserts the five buckets still union to the
  whole suite, so a new test cannot be added outside what CI runs.

A change that cannot be tested should say so in the pull request and explain why.

## Coding style

- Strict TypeScript (`verbatimModuleSyntax`, `erasableSyntaxOnly`)
- Conventional Commits: `type(scope): description`
- See the [Developer Manual](../docs/developer-manual.md) for the full standard

## Documentation

Documentation lives in `README.md` and `docs/`. If a change affects behavior,
update the docs in the same pull request.

When a document cites a validation result, state the specific claim with its
evidence ("agrees with GDAL 3.13.1 within 0.5° on the analytic fixture") and
link to [CLAIMS_AND_LIMITATIONS.md](../docs/project/CLAIMS_AND_LIMITATIONS.md)
for the vocabulary. Do not restate the vocabulary.

## Collaborators and access

Write access is granted only to trusted contributors, and access is reviewed
before escalated permissions to sensitive resources (CI secrets,
branch-protection bypass) are granted. A new collaborator starts with the least
access their task needs, reviewed again when their role changes. Branch
protection applies to everyone: pull requests, passing checks, resolved
conversations, and linear history are required, with no direct pushes to `main`.

## Scientific contributions

Not every contribution is code. Independent reproduction, a surveyed-checkpoint
dataset, a cross-check against PDAL or your usual reference tool, or a careful read of a validation
report all help.
[docs/collaboration/RESEARCH_COLLABORATION.md](../docs/collaboration/RESEARCH_COLLABORATION.md)
explains what is useful and what we can offer in return. Open an issue or a
discussion to start, or email <info@aurtech.mx> for data you cannot post
publicly.

## Describing features

Do not describe a format, feature, or accuracy level as supported unless the
code supports it. Do not list work in progress as a feature. Measurement is for
visual inspection and is not survey-grade.

## Licensing of contributions

OpenLiDARViewer v0.6.7 and later is distributed under AGPL-3.0-only. Releases
through v0.6.6 were distributed under MIT and keep their original terms.

Contributions are accepted under a Contributor License Agreement. You keep the
copyright in your contribution and grant Aur Technologies a license to
distribute it under AGPL-3.0-only and under separate commercial terms, so the
open edition and a commercial edition stay consistent. See
[docs/CLA.md](../docs/CLA.md) and [LICENSING.md](../LICENSING.md).
