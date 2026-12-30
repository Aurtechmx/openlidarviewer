/**
 * helpActions.ts
 *
 * The onboarding tour replay, the keyboard shortcut sheet and Copy diagnostics.
 */
import { RELOAD_ADVICE } from '../../io/loadErrors';
import type { Action } from '../../ui/actionRegistry';
import type { TourHandle } from '../../ui/onboarding/bootTour';
import type { ShortcutSheet } from '../../ui/ShortcutSheet';
import { keyDisplayFor } from '../../ui/keyBindings';
import { loadCopyDiagnostics, loadOfflineCopy, loadRecovery } from '../../lazyChunks';
import { OFF_UNSTORED, recoveryEnabled, setRecoveryEnabled } from '../recovery/recoveryStatus';
import type { DiagnosticsViewer } from '../diagnostics/copyDiagnostics';

export interface HelpActionDeps {
  getTour: () => TourHandle | null;
  ensureShortcutSheet: () => Promise<ShortcutSheet>;
  /** The live Viewer, or nothing before the first scan opens. */
  getViewer?: () => DiagnosticsViewer | null | undefined;
  /** Short status message to the user. */
  notify?: (message: string) => void;
}

const RECOVERY_HINT = 'Session recovery keeps your measurements, annotations, views and camera in this browser so they can be restored after a crash or reload. The point cloud is never stored.';

export function contributeHelpActions(deps: HelpActionDeps): Action[] {
  const actions: Action[] = [];
  actions.push(
    {
      id: 'tour.replay',
      title: 'Replay onboarding tour',
      section: 'Help',
      hint: 'Walks through the main tools: about 30 seconds.',
      keywords: ['onboarding', 'tour', 'help', 'tutorial', 'guide', 'walkthrough'],
      run: () => deps.getTour()?.replay(),
    },
    {
      id: 'help.shortcuts',
      title: 'Show keyboard shortcuts',
      section: 'Help',
      keys: keyDisplayFor('shortcut-sheet'),
      hint: 'Every action and key, grouped by section.',
      keywords: ['shortcuts', 'keys', 'bindings', 'help', 'cheat', 'sheet'],
      // Failure is already reported through the shared toast/retry path inside
      // ensureShortcutSheet(); the .catch here only stops that rejection from
      // surfacing as an unhandled promise rejection.
      run: () => void deps.ensureShortcutSheet().then((sheet) => sheet.open()).catch(() => {}),
    },
    {
      id: 'help.copy-diagnostics',
      title: 'Copy diagnostics',
      section: 'Help',
      hint: 'Copies a technical report for a bug report: build, browser, graphics backend and recent errors. No file names, links or coordinates.',
      keywords: ['diagnostics', 'debug', 'bug', 'report', 'support', 'copy', 'errors', 'build'],
      run: () => {
        const notify = deps.notify ?? (() => {});
        void loadCopyDiagnostics()
          .then((m) => m.copyDiagnostics(deps.getViewer ?? (() => null), notify))
          .catch(() => notify(`Could not load the diagnostics report. Nothing was changed. ${RELOAD_ADVICE}`));
      },
    },
    {
      id: 'help.session-log',
      title: 'Session log',
      section: 'Help',
      hint: 'A timed list of the actions on the scans in this tab and their results. Copy it, or export it as JSON or CSV.',
      keywords: ['/actions', 'actions', 'history', 'activity', 'log', 'events', 'what happened', 'audit', 'session'],
      run: () => {
        // The workspace shell answers this event with the page's opener; the
        // log itself is in the shell's chunk, not this one.
        let opening: Promise<boolean> = Promise.resolve(false);
        try {
          globalThis.document.dispatchEvent(new CustomEvent('olv-session-log-open', {
            detail: { respond: (p: Promise<boolean>) => { opening = p; } },
          }));
        } catch {
          /* no document: the page cannot open, and the note below says so */
        }
        void opening.catch(() => false).then((opened) => {
          if (!opened) (deps.notify ?? (() => {}))('Nothing is logged yet. The session log starts with the first file you open.');
        });
      },
    },
    {
      id: 'help.offline-save',
      title: 'Make available offline',
      section: 'Help',
      hint: 'Downloads every app file, after showing the size, so the viewer opens and reads local files with no connection.',
      keywords: ['offline', 'download', 'cache', 'install', 'no connection', 'field'],
      run: () => {
        const notify = deps.notify ?? (() => {});
        void loadOfflineCopy()
          .then((m) => m.makeAvailableOffline(notify))
          .catch(() => notify(`Could not start the offline download. ${RELOAD_ADVICE}`));
      },
    },
    {
      id: 'help.offline-remove',
      title: 'Remove offline copy',
      section: 'Help',
      hint: 'Deletes the downloaded offline copy of the app. Your scans are never stored in it.',
      keywords: ['offline', 'remove', 'delete', 'cache', 'storage', 'free space'],
      run: () => {
        const notify = deps.notify ?? (() => {});
        void loadOfflineCopy()
          .then((m) => m.removeOfflineCopy(notify))
          .catch(() => notify(`Could not remove the offline copy. ${RELOAD_ADVICE}`));
      },
    },
    {
      id: 'help.session-recovery',
      title: 'Turn session recovery on or off',
      section: 'Help',
      get hint(): string { return `${recoveryEnabled() ? 'On' : 'Off'}. ${RECOVERY_HINT}`; },
      keywords: ['recovery', 'autosave', 'crash', 'reload', 'restore', 'session', 'privacy'],
      run: () => {
        const notify = deps.notify ?? (() => {});
        const on = !recoveryEnabled();
        setRecoveryEnabled(on);
        if (on) {
          notify('Session recovery is on. It starts after the next page load.');
          return;
        }
        void loadRecovery()
          .then((m) => m.clearRecoveryJournal())
          // The deletion can have made room for a setting a full store refused.
          .then(() => notify(`Session recovery is off. Work saved for recovery in this browser was deleted.${setRecoveryEnabled(false) ? '' : ` ${OFF_UNSTORED}`}`))
          .catch(() => notify(`Session recovery is off. Could not clear recovery data. ${RELOAD_ADVICE}`));
      },
    },
    {
      id: 'help.session-recovery-clear',
      title: 'Clear recovery data',
      section: 'Help',
      hint: 'Deletes all work saved for recovery in this browser now. Saved entries are also deleted automatically after 7 days.',
      keywords: ['recovery', 'clear', 'delete', 'privacy', 'shared computer', 'session'],
      run: () => {
        const notify = deps.notify ?? (() => {});
        void loadRecovery()
          .then((m) => m.clearRecoveryJournal())
          .then(() => notify('Recovery data in this browser was deleted.'))
          .catch(() => notify(`Could not clear recovery data. ${RELOAD_ADVICE}`));
      },
    },
  );
  return actions;
}
