/**
 * recoveryStatus.ts — the on/off preference and the one-line state of the
 * session recovery journal.
 *
 * Kept tiny and separate from the journal itself so the Help action and Copy
 * diagnostics can read or flip it without loading the journal chunk.
 */
import { storageGet, storageRemove, storageSet } from '../../ui/safeStorage';

/** localStorage key; the value '1' means the user turned recovery off. */
export const RECOVERY_OFF_KEY = 'olv:recovery:off';

/** Turned off on this page, with a setting the browser did not store. */
let offUnstored = false;

/** Said when recovery is off and the browser did not store the setting. */
export const OFF_UNSTORED = 'This browser could not store the setting, so recovery starts again with the next page load.';

/** Whether the journal may run. Defaults to on; an unreadable store reads as on. */
export function recoveryEnabled(): boolean {
  return !offUnstored && storageGet(RECOVERY_OFF_KEY) !== '1';
}

/** Turn the journal on or off. False when the browser did not store "off", which then holds for this page alone. */
export function setRecoveryEnabled(on: boolean): boolean {
  if (on) storageRemove(RECOVERY_OFF_KEY);
  else storageSet(RECOVERY_OFF_KEY, '1');
  offUnstored = !on && storageGet(RECOVERY_OFF_KEY) !== '1';
  return !offUnstored;
}

let status = 'not-started';

/** Short plain-token state for Copy diagnostics, e.g. `on:indexeddb` or `off:storage-unavailable`. */
export function recoveryStatus(): string {
  return recoveryEnabled() ? status : 'off:user';
}

export function setRecoveryStatus(next: string): void {
  status = next;
}
