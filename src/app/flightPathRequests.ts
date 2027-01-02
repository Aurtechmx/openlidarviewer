/**
 * flightPathRequests.ts: the flight path of the open scan, from before its
 * module is loaded. A session's path waits for that module. It is drawn only
 * when the scan it was asked for is still the one open, and a save made while
 * it waits writes it.
 */
import type { SessionFlightPath } from '../io/session';
import type { FlightPathShell } from './flightPathWiring';

type Wiring = Pick<typeof import('./flightPathWiring'),
  'openFlightPath' | 'restoreFlightPathFromSession' | 'removeFlightPath' |
  'flightPathForSession' | 'shownFlightPathName' | 'flightPathScanRemoved'>;

const NOT_RESTORED = (name: string): string => `The flight path “${name}” was not restored: another scan was opened, or the path was replaced, while it loaded.`;

export function createFlightPathRequests(shell: () => FlightPathShell, load: () => Promise<Wiring>) {
  let loaded: Wiring | null = null;
  /** The session path that waits for the module. */
  let waiting: { readonly path: SessionFlightPath; readonly sameScan: () => boolean } | null = null;

  const ready = async (): Promise<Wiring> => (loaded ??= await load());

  function removeFlightPath(): void {
    waiting = null;
    loaded?.removeFlightPath();
  }

  return {
    openFlightPath: async (): Promise<void> => { (await ready()).openFlightPath(shell()); },

    /** Draw the path a session saved. Resolves to the line the restore notice carries. */
    async restoreFlightPath(path: SessionFlightPath): Promise<string> {
      removeFlightPath();
      const before = shell();
      const id = before.activeScanId();
      // A layer id can be used again, and a streamed scan has none, so the scan itself is compared.
      const scan = () => (id ? before.viewer?.getCloud(id) : null) ?? before.viewer?.streamingCloud;
      const asked = scan();
      const own = { path, sameScan: () => shell().viewer === before.viewer && before.activeScanId() === id && scan() === asked };
      waiting = own;
      try {
        const api = await ready();
        if (waiting !== own || !own.sameScan()) return NOT_RESTORED(path.name);
        return api.restoreFlightPathFromSession(before, path);
      } finally {
        if (waiting === own) waiting = null;
      }
    },

    removeFlightPath,
    flightPathScanRemoved: (): void => loaded?.flightPathScanRemoved(),
    flightPathForSession: (): SessionFlightPath | null => (waiting?.sameScan() ? waiting.path : loaded?.flightPathForSession() ?? null),
    shownFlightPathName: (): string | undefined => (waiting?.sameScan() ? waiting.path.name : loaded?.shownFlightPathName()),
  };
}
