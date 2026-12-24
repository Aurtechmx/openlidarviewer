/**
 * Time allowed for a test that runs whole terrain analyses end to end.
 *
 * Most run in 2 to 10 s on their own. V8 coverage instrumentation slows them
 * about eightfold, and a slow hosted runner doubles that: two analyses on the
 * app's own 0.25 m grid take 18 s here and took 363 s there. Ten minutes keeps
 * the full assertions and still ends a run that hangs.
 */
export const TERRAIN_RUN_TIMEOUT_MS = 600_000;
