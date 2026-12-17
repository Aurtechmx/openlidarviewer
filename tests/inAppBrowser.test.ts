/**
 * inAppBrowser.test.ts: in-app browser detection and the one-time download
 * notice.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isInAppBrowser, inAppDownloadNotice, IN_APP_DOWNLOAD_NOTICE } from '../src/app/inAppBrowser';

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

  it('shows again on the next download', () => {
    const show = vi.fn();
    const checks: Array<() => void> = [];
    const note = inAppDownloadNotice(ua, show, () => false, (fn) => checks.push(fn));
    note();
    checks.forEach((fn) => fn());
    note();
    expect(show).toHaveBeenCalledTimes(2);
  });

  it('stays quiet once it stayed on screen', () => {
    const show = vi.fn();
    const checks: Array<() => void> = [];
    const note = inAppDownloadNotice(ua, show, () => true, (fn) => checks.push(fn));
    note();
    checks.forEach((fn) => fn());
    note();
    expect(show).toHaveBeenCalledTimes(1);
  });
});
