# Observatory: analytic fixtures and oracles

Standard-library Python oracles for `src/observation/` (`docs/observatory/SPEC.md`
OB-INT-09), registered in `validation/external-oracles/oracle-registry.json`
under the `olv-observatory-analytic-oracle` lineage, roles `analytic-truth`
and `generator-truth` only.

## Layout

| Path | Content | Compared by |
| --- | --- | --- |
| `oracle/state_table.py` | OB-ST-01's precedence rules, written independently of `src/observation/stateTable.ts`. `--write` freezes the lattice in `state-table-lattice.json` to `expected/`; `--check` recomputes, compares, and runs two direct invariant checks (OB-INV-01, OB-INV-02). | `tests/observatoryStateTable.test.ts` |
| `oracle/ray_aabb_traversal.py` | Ray-AABB clipping and Amanatides & Woo (1987) voxel traversal in exact rational arithmetic, for F8's four DDA cases. Reads `fixtures/f8-dda-cases.json`. | `tests/observatoryLedgerTraversal.test.ts` (against `traverseVoxels` in `src/observation/ledger.ts`) |
| `oracle/coverage_gain.py` | OB-GAIN-03/04 Coverage Gain terms and the greedy station pass, for F11 and F12. Reads `fixtures/f11-coverage-gain.json` (a declared classified field and three candidates), traverses planning rays with `ray_aabb_traversal.py`'s clip and traversal, and freezes every term to `expected/f11-coverage-gain.expected.json`. | `tests/observatoryFixturesO10.test.ts` |
| `oracle/shadow_frontier.py` | OB-SH-01/02 shadow frontier over the explicit state grid in `oracle/shadow-frontier-grid.json`, frozen to `expected/shadow-frontier-grid.expected.json`. | `tests/observatoryFixturesO5.test.ts` |
| `oracle/strength.py` | OB-STR-01's five observation-strength components over the cases in `oracle/strength-lattice.json`, frozen to `expected/strength-lattice.expected.json`. | `tests/observatoryStrength.test.ts` |
| `oracle/state-table-lattice.json` | The bounded lattice `state_table.py` enumerates: shared thresholds, curated (hit, pass) pairs, and the per-source-count tiers. | |
| `fixtures/` | Written by `scripts/generate-observatory-fixtures.mjs --write`: F1 (`f1-wall-room.json`), F2, F3, F5, F6, F7, F8 (`f8-dda-cases.json`, on exactly representable coordinates), F11 and F16. F5, F6 and F16 are generator-truth scenes for the ray-level checks. | `tests/observatoryFixtureF8.test.ts` (F1, F8), `tests/observatoryFixtureF5F6F16.test.ts`, `tests/observatoryFixturesO10.test.ts` (F11) |
| `expected/` | Frozen oracle output, including `state-table-lattice.expected.json` (7,504 rows) and `f8-dda-cases.expected.json`. | |

## What agreement does and does not establish

The oracles are written from `docs/observatory/SPEC.md` and this project's own
preregistered protocol, not from a published external reference or from the
TypeScript they are compared with. Agreement catches a transcription slip on
either side. It is not external validation, since a shared misreading of SPEC
would survive it. `state_table.py`'s lattice is bounded and explicit (see its
header), not a claim of coverage beyond what it enumerates.

`tests/observatoryFixtureF8.test.ts` checks that the fixture generator's
inputs and the frozen F8 records agree; `tests/observatoryLedgerTraversal.test.ts`
compares the TypeScript traversal with them.

## Running the oracles

```
python3 validation/observatory/oracle/state_table.py --check
python3 validation/observatory/oracle/ray_aabb_traversal.py --check
python3 validation/observatory/oracle/coverage_gain.py --check
python3 validation/observatory/oracle/shadow_frontier.py --check
python3 validation/observatory/oracle/strength.py --check
```

Regenerate after a deliberate change to the thresholds, the boundary rules, or
the fixtures (fixtures first, then oracle `--write`):

```
node scripts/generate-observatory-fixtures.mjs --write
python3 validation/observatory/oracle/state_table.py --write
python3 validation/observatory/oracle/ray_aabb_traversal.py --write
python3 validation/observatory/oracle/coverage_gain.py --write
python3 validation/observatory/oracle/shadow_frontier.py --write
python3 validation/observatory/oracle/strength.py --write
```

The release gate runs no Python. The TypeScript tests read the committed
records, so the gate enforces the agreement.
