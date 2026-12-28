/**
 * inAppBrowser.ts: recognise the browser built into another app (a social or
 * chat app), where a download may not reach the device's files.
 *
 * Detection reads the user agent only. A match shows one notice and blocks
 * nothing.
 */

/** User-agent markers of in-app browsers. */
const IN_APP_MARKERS: readonly RegExp[] = [
  /\bFBAN\/|\bFBAV\/|\bFB_IAB\//, // Facebook and Messenger
  /\bInstagram\s/, // Instagram
  /\bLinkedInApp\b/, // LinkedIn
  /\bLine\/\d/, // Line
  /\bMicroMessenger\//, // WeChat
  /\bmusical_ly|\bBytedanceWebview\b|\bTikTok\b/, // TikTok
  /\bSnapchat\//, // Snapchat
  /;\s*wv\)/, // Android WebView
];

/** True when `userAgent` names a known in-app browser. */
export function isInAppBrowser(userAgent: string): boolean {
  return IN_APP_MARKERS.some((re) => re.test(userAgent));
}

/** The notice shown on the first download in an in-app browser. */
export const IN_APP_DOWNLOAD_NOTICE =
  "This page is open inside another app's browser, which may not save downloads. Open it in Safari or Chrome to export.";

/** The app's message line: the text it shows or showed last, whether it is on screen, and whether it waits behind another card. */
export interface MessageLine {
  readonly text: string;
  readonly visible: boolean;
  readonly waiting?: boolean;
}

/** How often the notice looks for a message in its place, and for how many looks at one on screen. */
const CHECK_MS = 1500;
const CHECKS = 20;
/** How often the notice looks for its turn while it waits behind another card. */
const TURN_CHECK_MS = 250;

/**
 * Returns a function to call on each download. The first call in an in-app
 * browser passes the notice to `show`, or, when a message is on screen or waits
 * for its turn on the line, once that message has gone. A message that takes
 * its place, as the one of the export does, is left to be read; the notice is
 * shown again after it. When other messages are on screen for half a minute,
 * the next download starts again. Once the notice has stayed on screen from one
 * look to the next, later calls do nothing.
 */
export function inAppDownloadNotice(
  userAgent: () => string,
  show: (message: string) => void,
  line?: () => MessageLine | null,
  later: (fn: () => void, ms: number) => void = (fn, ms) => { setTimeout(fn, ms); },
): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (!isInAppBrowser(userAgent())) return;
    const held = line?.();
    if (!held?.visible && !held?.waiting) show(IN_APP_DOWNLOAD_NOTICE);
    if (!line) return;
    let left = CHECKS;
    const check = (): void => {
      const now = line();
      if (!now) return;
      if (now.text === IN_APP_DOWNLOAD_NOTICE) {
        if (!now.waiting) return;
      } else if (now.visible) {
        if (--left <= 0) { done = false; return; }
      } else if (!now.waiting) show(IN_APP_DOWNLOAD_NOTICE);
      next();
    };
    // The time to the next look starts when the notice has its turn on screen.
    const next = (ms = CHECK_MS): void => {
      const now = line();
      if (now?.waiting && now.text === IN_APP_DOWNLOAD_NOTICE) later(() => next(CHECK_MS - TURN_CHECK_MS), TURN_CHECK_MS);
      else later(check, ms);
    };
    next();
  };
}
