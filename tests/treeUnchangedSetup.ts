/**
 * Global setup that fails the run when tests leave the working tree changed.
 *
 * Tests that inject faults must do it in their own temporary directories. A
 * test that writes into the repository and restores it afterwards still leaves
 * the change behind when its worker is killed, and a concurrent run can read or
 * restore the injected content. This compares the tree before and after the run.
 *
 * Skipped outside a git checkout (an extracted source archive has no history to
 * compare against) and when OLV_ALLOW_TREE_CHANGES=1, for editing during watch mode.
 *
 * An opt-in baseline command asks a test to write one committed file. That file
 * alone is left out of the comparison while its flag is set.
 */
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { snapshotTree, describeTreeChange } from './support/treeSnapshot';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** The flag each baseline command sets, and the one file it writes. */
export const REQUESTED_WRITES: Readonly<Record<string, string>> = {
  STREAMING_NAV_WRITE: 'docs/validation/streaming-navigation-baseline.json',
  PROFILE_SECTION_WRITE: 'docs/validation/profile-section-baseline.json',
};

/** The paths the environment asked a test to write. */
export function requestedWrites(env: NodeJS.ProcessEnv): string[] {
  return Object.entries(REQUESTED_WRITES).filter(([flag]) => env[flag] === '1').map(([, path]) => path);
}

export default function setup(): (() => void) | undefined {
  if (process.env.OLV_ALLOW_TREE_CHANGES === '1') return undefined;
  const exempt = requestedWrites(process.env);
  const before = snapshotTree(ROOT, exempt);
  if (!before) return undefined;
  return () => {
    const after = snapshotTree(ROOT, exempt);
    if (!after) return;
    const change = describeTreeChange(before, after);
    if (change) throw new Error(change);
  };
}
