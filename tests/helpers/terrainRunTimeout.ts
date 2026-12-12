/**
 * Time allowed for a test that runs whole terrain analyses end to end.
 *
 * These run in about 8 to 10 s on their own, but V8 coverage instrumentation
 * slows them about eightfold: an outside Linux run of `npm run coverage` took
 * 61 to 79 s for each of four of them and missed a 60 s limit. Four minutes
 * keeps the full assertions and leaves room on a slow hosted runner.
 */
export const TERRAIN_RUN_TIMEOUT_MS = 240_000;
