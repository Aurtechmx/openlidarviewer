/**
 * inAppBrowser.test.ts: in-app browser detection and the one-time download
 * notice.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isInAppBrowser, inAppDownloadNotice, IN_APP_DOWNLOAD_NOTICE } from '../src/app/inAppBrowser';
import { FakeEl } from './support/measurePanelDom';

const IN_APP: Record<string, string> = {
  'Facebook iOS': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/441.0.0.23.105;FBBV/536431413;FBDV/iPhone14,5;FBMD/iPhone;FBSN/iOS;FBSV/17.1;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5;FBRV/0]',
  'Facebook Android': 'Mozilla/5.0 (Linux; Android 14; SM-S911B Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/119.0.6045.163 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/443.0.0.23.229;]',
  'Messenger iOS': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/430.0.0.40.109;FBBV/521290127;FBDV/iPhone13,2;FBMD/iPhone;FBSN/iOS;FBSV/16.6;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]',
  'Instagram iOS': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 307.0.0.34.111 (iPhone14,2; iOS 17_0; en_US; en; scale=3.00; 1170x2532; 532277111)',
  'Instagram Android': 'Mozilla/5.0 (Linux; Android 13; Pixel 7 Build/TQ3A.230901.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/118.0.5993.111 Mobile Safari/537.36 Instagram 309.1.0.41.113 Android (33/13; 420dpi; 1080x2400; Google/google; Pixel 7; panther; panther; en_US; 541635890)',
  'LinkedIn iOS': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [LinkedInApp]/9.29.4500',
  'Line iOS': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/13.18.0',
  'WeChat iOS': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.40(0x18002831) NetType/WIFI Language/zh_CN',
  'TikTok iOS': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 musical_ly_32.3.0 JsSdk/2.0 NetType/WIFI Channel/App Store ByteLocale/en Region/US',
  'TikTok Android': 'Mozilla/5.0 (Linux; Android 12; SM-A525F Build/SP1A.210812.016; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/117.0.5938.153 Mobile Safari/537.36 trill_2023203030 JsSdk/1.0 NetType/WIFI Channel/googleplay AppName/trill app_version/32.3.3 ByteLocale/en BytedanceWebview/d8a21c6',
  'Snapchat iOS': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Snapchat/12.60.0.38 (like Safari/8617.2.4.10.8, panda)',
  'Android WebView': 'Mozilla/5.0 (Linux; Android 13; Pixel 6 Build/TQ3A.230805.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/116.0.0.0 Mobile Safari/537.36',
};

const NORMAL: Record<string, string> = {
  'desktop Chrome macOS': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'desktop Chrome Windows': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'desktop Safari': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'desktop Firefox': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  'desktop Edge': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  'iOS Safari': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  'iPad Safari': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  'iOS Chrome': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  'Android Chrome': 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  'Android Firefox': 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0',
  'Samsung Internet': 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  empty: '',
};

describe('isInAppBrowser', () => {
  it.each(Object.entries(IN_APP))('recognises %s', (_name, ua) => {
    expect(isInAppBrowser(ua)).toBe(true);
  });
  it.each(Object.entries(NORMAL))('leaves %s alone', (_name, ua) => {
    expect(isInAppBrowser(ua)).toBe(false);
  });
});

describe('inAppDownloadNotice', () => {
  it('shows the notice once, on the first download in an in-app browser', () => {
    const show = vi.fn();
    const note = inAppDownloadNotice(() => IN_APP['Instagram iOS'], show);
    note();
    note();
    note();
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(IN_APP_DOWNLOAD_NOTICE);
  });
  it('never shows in a normal browser', () => {
    const show = vi.fn();
    const note = inAppDownloadNotice(() => NORMAL['iOS Safari'], show);
    note();
    note();
    expect(show).not.toHaveBeenCalled();
  });
  it('states the fact and the browsers to open', () => {
    expect(IN_APP_DOWNLOAD_NOTICE).toBe(
      "This page is open inside another app's browser, which may not save downloads. Open it in Safari or Chrome to export.",
    );
  });
});

describe('triggerDownload and the in-app notice', () => {
  const show = vi.fn();
  let clicks = 0;

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    show.mockReset();
    clicks = 0;
    vi.doMock('../src/ui/panelChrome', () => ({ appToast: () => ({ show }) }));
    vi.stubGlobal('document', {
      createElement: () => ({ href: '', download: '', click: () => { clicks += 1; }, remove: () => {} }),
      body: { appendChild: () => {} },
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.doUnmock('../src/ui/panelChrome');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('shows the notice once across downloads in an in-app browser and still downloads', async () => {
    vi.stubGlobal('navigator', { userAgent: IN_APP['Facebook Android'] });
    const { triggerDownload, downloadText } = await import('../src/io/download');
    triggerDownload(new Blob(['a']), 'a.txt');
    downloadText('b.txt', 'b');
    expect(clicks).toBe(2);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith(IN_APP_DOWNLOAD_NOTICE);
  });

  it('never shows the notice in a normal browser', async () => {
    vi.stubGlobal('navigator', { userAgent: NORMAL['Android Chrome'] });
    const { triggerDownload } = await import('../src/io/download');
    triggerDownload(new Blob(['a']), 'a.txt');
    triggerDownload(new Blob(['b']), 'b.txt');
    expect(clicks).toBe(2);
    expect(show).not.toHaveBeenCalled();
  });

  it('downloads even when the notice cannot be shown', async () => {
    vi.stubGlobal('navigator', { userAgent: IN_APP['WeChat iOS'] });
    show.mockImplementation(() => { throw new Error('no toast'); });
    const { triggerDownload } = await import('../src/io/download');
    expect(() => triggerDownload(new Blob(['a']), 'a.txt')).not.toThrow();
    expect(clicks).toBe(1);
  });
});

describe('inAppDownloadNotice when another message replaces it', () => {
  const ua = () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 350.0.0';

  /** The app's one message line, with the checks run by hand. */
  function scene() {
    const line = { text: '', visible: false };
    const show = vi.fn((message: string) => { line.text = message; line.visible = true; });
    let check: (() => void) | null = null;
    const note = inAppDownloadNotice(ua, show, () => line, (fn) => { check = fn; });
    return {
      line, show, note,
      /** Runs the waiting check; false when none waits. */
      tick(): boolean { const fn = check; check = null; fn?.(); return fn !== null; },
    };
  }

  it('shows again once the message that took its place has gone', () => {
    const s = scene();
    s.note();
    s.line.text = 'Session saved.';
    s.tick();
    expect(s.show).toHaveBeenCalledTimes(1);
    s.line.visible = false;
    s.tick();
    expect(s.show).toHaveBeenCalledTimes(2);
    expect(s.line.text).toBe(IN_APP_DOWNLOAD_NOTICE);
    s.tick();
    expect(s.tick()).toBe(false);
    s.note();
    expect(s.show).toHaveBeenCalledTimes(2);
  });

  it('stays quiet once it stayed on screen', () => {
    const s = scene();
    s.note();
    s.tick();
    s.note();
    expect(s.show).toHaveBeenCalledTimes(1);
    expect(s.tick()).toBe(false);
  });

  it('waits for the next download when other messages stay for half a minute', () => {
    const s = scene();
    s.note();
    s.line.text = 'Session saved.';
    let checks = 0;
    while (s.tick()) checks++;
    expect(checks).toBe(20);
    expect(s.show).toHaveBeenCalledTimes(1);
    s.note();
    // The message is still on screen, so the notice waits for it again.
    expect(s.show).toHaveBeenCalledTimes(1);
    s.line.visible = false;
    s.tick();
    expect(s.show).toHaveBeenCalledTimes(2);
  });

  it('leaves a message that is on screen at the download, and follows it', () => {
    const s = scene();
    s.line.text = 'The file could not be read.';
    s.line.visible = true;
    s.note();
    s.tick();
    expect(s.show).not.toHaveBeenCalled();
    s.line.visible = false;
    s.tick();
    expect(s.show).toHaveBeenCalledTimes(1);
    s.tick();
    expect(s.tick()).toBe(false);
  });
});

describe('the notice on the message line of the app', () => {
  beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); });
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  /** The app's own download, message line and card lane, in a page on the phone layout or off it. */
  async function page(phone: boolean) {
    const body = new FakeEl('body');
    vi.stubGlobal('navigator', { userAgent: IN_APP['Instagram iOS'] });
    vi.stubGlobal('matchMedia', () => ({ matches: phone }));
    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'a' ? { href: '', download: '', click: () => {}, remove: () => {} } : new FakeEl(tag)),
      querySelector: (sel: string) => (sel === '.olv-lasso-toast' ? body.children[0] ?? null : null),
      querySelectorAll: () => [],
      activeElement: null,
      body: Object.assign(body, { appendChild: () => {} }),
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fake');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const { triggerDownload } = await import('../src/io/download');
    const { appToast } = await import('../src/ui/panelChrome');
    const { appTransientLane } = await import('../src/ui/transientLane');
    const card = new FakeEl('div') as unknown as HTMLElement;
    /** What was on screen, in order, each with its time in seconds. */
    const seen: Array<[string, number]> = [];
    const pass = (seconds: number): void => {
      for (let i = 0; i < seconds * 10; i++) {
        const line = body.children[0];
        const text = line?.classList.contains('olv-visible') && !line.classList.contains('olv-lane-wait') ? line.children[0]!.textContent : '';
        const last = seen.at(-1);
        if (last?.[0] === text) last[1] = Math.round(last[1] * 10 + 1) / 10;
        else seen.push([text, 0.1]);
        vi.advanceTimersByTime(100);
      }
    };
    return {
      pass, download: () => triggerDownload(new Blob(['a']), 'a.txt'), say: (m: string) => appToast().show(m),
      openCard: () => appTransientLane().claim(card, undefined, { first: true }), closeCard: () => appTransientLane().release(card),
      /** The messages that were on screen, in order. */
      shown: () => seen.filter(([text]) => text !== '').map(([text, t]) => [text === IN_APP_DOWNLOAD_NOTICE ? 'notice' : text, t]),
    };
  }

  it('shows once the card in front has closed, after a message that took its place while both waited', async () => {
    const p = await page(true);
    p.openCard();
    p.pass(2);
    p.download();
    p.pass(8);
    p.say('Exported scan.las.');
    p.pass(15);
    expect(p.shown()).toEqual([]);
    p.closeCard();
    p.pass(60);
    expect(p.shown()).toEqual([['Exported scan.las.', 6], ['notice', 6]]);
    p.download();
    p.pass(60);
    expect(p.shown()).toHaveLength(2);
  });

  it('is not shown again after it waited longer than half a minute for its turn', async () => {
    const p = await page(true);
    p.openCard();
    p.download();
    p.pass(90);
    expect(p.shown()).toEqual([]);
    p.closeCard();
    p.pass(60);
    expect(p.shown()).toEqual([['notice', 6]]);
    p.download();
    p.pass(60);
    expect(p.shown()).toEqual([['notice', 6]]);
  });

  it('leaves a message that waits for its turn at the download, and follows it', async () => {
    const p = await page(true);
    p.openCard();
    p.say('The file could not be read.');
    p.pass(2);
    p.download();
    p.pass(40);
    p.closeCard();
    p.pass(60);
    expect(p.shown()).toEqual([['The file could not be read.', 6], ['notice', 6]]);
  });

  it.each([['on the phone layout', true], ['off it', false]])('leaves a message that is on screen at the download, and follows it, %s', async (_where, phone) => {
    const p = await page(phone);
    p.say('The file could not be read.');
    p.pass(2);
    p.download();
    p.pass(60);
    expect(p.shown()).toEqual([['The file could not be read.', 6], ['notice', 6]]);
    p.download();
    p.pass(60);
    expect(p.shown()).toHaveLength(2);
  });

  it('comes back after a message that replaced it while a card in front of it was open', async () => {
    const p = await page(true);
    p.download();
    p.pass(1);
    p.openCard();
    // The notice looks for its place at 1.5 seconds, behind the card.
    p.pass(10);
    p.say('The file could not be read.');
    p.pass(2);
    p.closeCard();
    p.pass(60);
    expect(p.shown()).toEqual([['notice', 1], ['The file could not be read.', 6], ['notice', 6]]);
  });

  it('comes back when a message replaces it right after its turn came', async () => {
    const p = await page(true);
    p.openCard();
    p.download();
    p.pass(5);
    p.closeCard();
    p.pass(0.5);
    p.say('The file could not be read.');
    p.pass(60);
    expect(p.shown()).toEqual([['notice', 0.5], ['The file could not be read.', 6], ['notice', 6]]);
  });

  it('shows at once off the phone layout, and again after a message that replaced it', async () => {
    const p = await page(false);
    p.openCard();
    p.download();
    p.pass(1);
    p.say('Exported scan.las.');
    p.pass(60);
    expect(p.shown()).toEqual([['notice', 1], ['Exported scan.las.', 6], ['notice', 6]]);
  });
});
