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

/**
 * Returns a function to call on each download. The first call in an in-app
 * browser passes the notice to `show`. When `stillShown` reports, a moment
 * later, that another message has replaced it, the next download shows it
 * again; once it has stayed on screen, later calls do nothing.
 */
export function inAppDownloadNotice(
  userAgent: () => string,
  show: (message: string) => void,
  stillShown?: () => boolean,
  later: (fn: () => void) => void = (fn) => { setTimeout(fn, 1500); },
): () => void {
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (!isInAppBrowser(userAgent())) return;
    show(IN_APP_DOWNLOAD_NOTICE);
    if (stillShown) later(() => { if (!stillShown()) done = false; });
  };
}
