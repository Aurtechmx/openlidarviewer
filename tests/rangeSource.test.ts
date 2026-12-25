import {
  RangeReadError,
  clampRange,
  sanitizeUrlForDisplay,
  validateRemoteCopcUrl,
  MAX_REMOTE_COPC_URL_LENGTH,
} from '../src/io/range/RangeSource';
import { ArrayBufferRangeSource } from '../src/io/range/ArrayBufferRangeSource';
import { HttpRangeSource } from '../src/io/range/HttpRangeSource';
import { describeRemoteCopcError } from '../src/app/remoteSourceNaming';
import { friendlyUrlError } from '../src/ui/Stage';

// Default test options — disable retries and use a no-op sleep so failure
// cases don't burn real wall time on the production backoff schedule.
const testOpts = { maxRetries: 0, sleep: async () => {} } as const;

// --- clampRange --------------------------------------------------------------

test('clampRange returns the full length when the range fits', () => {
  expect(clampRange(10, 20, 100)).toBe(20);
});

test('clampRange truncates a read that runs past the end', () => {
  expect(clampRange(90, 50, 100)).toBe(10);
});

test('clampRange allows a zero-length read and an offset at the very end', () => {
  expect(clampRange(0, 0, 100)).toBe(0);
  expect(clampRange(100, 5, 100)).toBe(0);
});

test('clampRange rejects a negative or past-the-end offset', () => {
  expect(() => clampRange(-1, 10, 100)).toThrow(RangeReadError);
  expect(() => clampRange(0, -1, 100)).toThrow(RangeReadError);
  expect(() => clampRange(200, 10, 100)).toThrow(RangeReadError);
});

// --- ArrayBufferRangeSource --------------------------------------------------

function rampBytes(n: number): ArrayBuffer {
  const a = new Uint8Array(n);
  for (let i = 0; i < n; i++) a[i] = i & 0xff;
  return a.buffer;
}

test('ArrayBufferRangeSource reads an exact sub-range', async () => {
  const src = new ArrayBufferRangeSource(rampBytes(256));
  expect(src.kind()).toBe('array-buffer');
  expect(await src.size()).toBe(256);
  const got = new Uint8Array(await src.readRange(10, 4));
  expect([...got]).toEqual([10, 11, 12, 13]);
});

test('ArrayBufferRangeSource truncates a past-the-end read', async () => {
  const src = new ArrayBufferRangeSource(rampBytes(16));
  expect((await src.readRange(12, 100)).byteLength).toBe(4);
});

test('ArrayBufferRangeSource rejects an aborted read', async () => {
  const src = new ArrayBufferRangeSource(rampBytes(16));
  const controller = new AbortController();
  controller.abort();
  await expect(src.readRange(0, 4, controller.signal)).rejects.toThrow(RangeReadError);
});

// --- HttpRangeSource (mocked fetch) -----------------------------------------

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('HttpRangeSource.probe validates Accept-Ranges and Content-Length', async () => {
  globalThis.fetch = (async () =>
    new Response(null, {
      status: 200,
      headers: { 'accept-ranges': 'bytes', 'content-length': '5000' },
    })) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', testOpts);
  expect(src.kind()).toBe('http-range');
  expect(await src.probe()).toBe(5000);
  expect(await src.size()).toBe(5000);
});

test('HttpRangeSource.probe rejects a server without range support', async () => {
  // Missing Accept-Ranges now triggers a ranged-GET fall-through (the
  // S3-CORS quirk). When that ranged GET also returns 200 (no range
  // response), the probe correctly bails with 'range-unsupported'.
  globalThis.fetch = (async () =>
    new Response(null, {
      status: 200,
      headers: { 'content-length': '5000' },
    })) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', testOpts);
  await expect(src.probe()).rejects.toMatchObject({ code: 'range-unsupported' });
});

test('HttpRangeSource.probe accepts a server that supports ranges but does not expose Accept-Ranges to CORS', async () => {
  // Regression: public S3 buckets support
  // range requests but only expose Accept-Ranges to CORS if the bucket
  // CORS config adds it to ExposeHeader. Browsers see `null` from
  // `headers.get('accept-ranges')`. Before the probe fix, that null
  // bailed with "server does not support HTTP range requests" even
  // though a real ranged GET would succeed. The probe now falls
  // through to a ranged-GET probe in that case.
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') {
      // S3-style HEAD: no Accept-Ranges header exposed to CORS.
      return new Response(null, {
        status: 200,
        headers: { 'content-length': '1024' },
      });
    }
    // Ranged GET succeeds with a real 206 + Content-Range.
    return new Response(new Uint8Array([0]).buffer, {
      status: 206,
      headers: { 'content-range': 'bytes 0-0/1024' },
    });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', testOpts);
  expect(await src.probe()).toBe(1024);
});

test('HttpRangeSource.probe accepts a server that hides Content-Range from CORS', async () => {
  // Regression: S3-style buckets (seen on public COPC hosts
  // the wild) hide BOTH Accept-Ranges AND Content-Range from cross-origin
  // responses by default. The previous probe bailed with "did not report
  // a usable total size in Content-Range" even though the file IS on S3
  // and the HEAD's Content-Length was perfectly readable. The fix
  // captures HEAD's Content-Length as a size hint and threads it through
  // the ranged-GET probe; the 206 status alone proves range support.
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') {
      // HEAD exposes Content-Length (CORS-safelisted by default) but
      // NOT Accept-Ranges (must be in CORS ExposeHeader to read).
      return new Response(null, {
        status: 200,
        headers: { 'content-length': '2048' },
      });
    }
    // Ranged GET returns 206 with NO Content-Range header at all
    // (also CORS-stripped by default).
    return new Response(new Uint8Array([0]).buffer, {
      status: 206,
      // intentionally no content-range header here
    });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://s3.amazonaws.com/bucket/file.copc.laz', testOpts);
  expect(await src.probe()).toBe(2048);
});

test('HttpRangeSource.readRange accepts a 206 with no Content-Range when body length matches', async () => {
  // Same CORS scenario as the probe regression — a real ranged read
  // against an S3-default bucket gets a 206 + body but no Content-Range.
  // Trust the body length when the header is entirely absent; mismatches
  // remain a hard error so we never accept a server that lies.
  const head = new Response(null, {
    status: 200,
    headers: { 'content-length': '100' },
  });
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return head.clone();
    // 206 with no content-range; body length matches the requested span.
    return new Response(new Uint8Array([1, 2, 3]).buffer, { status: 206 });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://s3.amazonaws.com/bucket/file.copc.laz', testOpts);
  const got = new Uint8Array(await src.readRange(0, 3));
  expect([...got]).toEqual([1, 2, 3]);
});

test('HttpRangeSource.readRange rejects a 206 with no Content-Range when body length disagrees', async () => {
  // The corollary: if the server's body length disagrees with what we
  // asked for, even a missing Content-Range can't make that trustworthy.
  const head = new Response(null, {
    status: 200,
    headers: { 'content-length': '100' },
  });
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return head.clone();
    // Asked for 3 bytes, server returned 5 — reject.
    return new Response(new Uint8Array([1, 2, 3, 4, 5]).buffer, { status: 206 });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/file.copc.laz', testOpts);
  await expect(src.readRange(0, 3)).rejects.toMatchObject({ code: 'content-mismatch' });
});

test('HttpRangeSource.probe rejects when Accept-Ranges explicitly says "none"', async () => {
  // The "none" value is the explicit "I do not support ranges" answer
  // from RFC 7233. Fail fast — no point in trying a ranged GET that
  // we know will be rejected.
  globalThis.fetch = (async () =>
    new Response(null, {
      status: 200,
      headers: { 'accept-ranges': 'none', 'content-length': '5000' },
    })) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', testOpts);
  await expect(src.probe()).rejects.toMatchObject({ code: 'range-unsupported' });
});

test('HttpRangeSource.probe reports a CORS-aware transport error', async () => {
  globalThis.fetch = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', testOpts);
  await expect(src.probe()).rejects.toMatchObject({ code: 'transport' });
});

test('HttpRangeSource.probe rejects a non-ok HTTP status', async () => {
  globalThis.fetch = (async () => new Response(null, { status: 404 })) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/missing.copc.laz');
  await expect(src.probe()).rejects.toMatchObject({
    code: 'http-status',
    message: 'No file found at this URL. Check the path and try again.',
  });
});

test.each([
  [410, /No file found/],
  [401, /refused access/],
  [403, /refused access/],
  [418, /status 418/],
])('a %i probe names the status and does not blame CORS', async (status, text) => {
  globalThis.fetch = (async () => new Response(null, { status })) as typeof fetch;
  const url = 'https://example.com/missing.copc.laz';
  const err = await new HttpRangeSource(url).probe().catch((e: unknown) => e);
  expect((err as Error).message).toMatch(text);
  const shown = describeRemoteCopcError(err, url);
  expect(shown).not.toMatch(/CORS|cross-origin/i);
  expect(friendlyUrlError(new Error(shown), url)).toBe(shown);
});

/** A host that answers HEAD as a range server and every ranged GET as given. */
function headOkThen(get: () => Promise<Response>): typeof fetch {
  return (async (_url: string, init?: RequestInit) =>
    init?.method === 'HEAD'
      ? new Response(null, { status: 200, headers: { 'accept-ranges': 'bytes', 'content-length': '5000' } })
      : get()) as typeof fetch;
}

test.each([
  [403, /refused access/],
  [401, /refused access/],
  [404, /No file found/],
  [418, /status 418/],
  [429, /status 429/],
])('a %i range read after a good HEAD names the status and does not blame CORS', async (status, text) => {
  const url = 'https://example.com/a.copc.laz';
  const src = new HttpRangeSource(url, { ...testOpts, fetchImpl: headOkThen(async () => new Response(null, { status })) });
  const err = await src.readRange(0, 10).catch((e: unknown) => e);
  expect(err).toMatchObject({ code: 'http-status', status });
  const shown = describeRemoteCopcError(err, url);
  expect(shown).toMatch(text);
  expect(shown).not.toMatch(/CORS|cross-origin/i);
  expect(friendlyUrlError(new Error(shown), url)).toBe(shown);
});

test('a range read the browser blocks after a good HEAD still names CORS', async () => {
  const url = 'https://example.com/a.copc.laz';
  const src = new HttpRangeSource(url, { ...testOpts, fetchImpl: headOkThen(() => Promise.reject(new TypeError('Failed to fetch'))) });
  const err = await src.readRange(0, 10).catch((e: unknown) => e);
  expect(err).toMatchObject({ code: 'transport' });
  expect(describeRemoteCopcError(err, url)).toMatch(/CORS/);
});

test('a range read the server fails joins its message and the advice with a full stop', async () => {
  const url = 'https://example.com/a.copc.laz';
  for (const status of [501, 503]) {
    const src = new HttpRangeSource(url, { ...testOpts, fetchImpl: headOkThen(async () => new Response(null, { status })) });
    const err = await src.readRange(0, 10).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'server-error', status });
    expect(describeRemoteCopcError(err, url)).toContain('. The host returned a server-side error');
  }
});

test('HttpRangeSource.readRange rejects an already-aborted signal', async () => {
  const src = new HttpRangeSource('https://example.com/a.copc.laz', testOpts);
  const controller = new AbortController();
  controller.abort();
  await expect(src.readRange(0, 10, controller.signal)).rejects.toMatchObject({
    code: 'aborted',
  });
});

test('HttpRangeSource.readRange accepts a 206 and rejects a 200 full-file response', async () => {
  const head = new Response(null, {
    status: 200,
    headers: { 'accept-ranges': 'bytes', 'content-length': '100' },
  });

  globalThis.fetch = (async (_url: string, init?: RequestInit) =>
    init?.method === 'HEAD'
      ? head.clone()
      : new Response(new Uint8Array([1, 2, 3]).buffer, {
          status: 206,
          headers: { 'content-range': 'bytes 0-2/100' },
        })) as typeof fetch;
  const ok = new HttpRangeSource('https://example.com/a.copc.laz', testOpts);
  expect(new Uint8Array(await ok.readRange(0, 3))).toHaveLength(3);

  globalThis.fetch = (async (_url: string, init?: RequestInit) =>
    init?.method === 'HEAD'
      ? head.clone()
      : new Response(new Uint8Array(100).buffer, { status: 200 })) as typeof fetch;
  const ignored = new HttpRangeSource('https://example.com/a.copc.laz', testOpts);
  await expect(ignored.readRange(0, 3)).rejects.toMatchObject({
    code: 'range-unsupported',
  });
});

// --- retry, timeout, Content-Range, HEAD-fallback, URL hygiene ----

test('retry recovers from a transient 503 within the retry budget', async () => {
  const headOk = (): Response =>
    new Response(null, {
      status: 200,
      headers: { 'accept-ranges': 'bytes', 'content-length': '100' },
    });
  let calls = 0;
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return headOk();
    calls++;
    if (calls < 3) return new Response(null, { status: 503 });
    return new Response(new Uint8Array([7, 8, 9]).buffer, {
      status: 206,
      headers: { 'content-range': 'bytes 0-2/100' },
    });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', {
    fetchImpl,
    maxRetries: 3,
    sleep: async () => {},
    random: () => 0.5,
  });
  const got = new Uint8Array(await src.readRange(0, 3));
  expect([...got]).toEqual([7, 8, 9]);
  expect(calls).toBe(3); // two 503s + one success
});

test('404 fails immediately without retry (non-retryable status)', async () => {
  const headOk = (): Response =>
    new Response(null, {
      status: 200,
      headers: { 'accept-ranges': 'bytes', 'content-length': '100' },
    });
  let calls = 0;
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return headOk();
    calls++;
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', {
    fetchImpl,
    maxRetries: 3,
    sleep: async () => {},
  });
  await expect(src.readRange(0, 3)).rejects.toMatchObject({ code: 'http-status' });
  expect(calls).toBe(1);
});

test('gives up after maxRetries on a persistent 502', async () => {
  const headOk = (): Response =>
    new Response(null, {
      status: 200,
      headers: { 'accept-ranges': 'bytes', 'content-length': '100' },
    });
  let calls = 0;
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return headOk();
    calls++;
    return new Response(null, { status: 502 });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', {
    fetchImpl,
    maxRetries: 2,
    sleep: async () => {},
  });
  await expect(src.readRange(0, 3)).rejects.toMatchObject({ code: 'server-error' });
  // 1 initial attempt + 2 retries = 3 calls
  expect(calls).toBe(3);
});

test('per-attempt timeout aborts the fetch and surfaces "timeout"', async () => {
  const headOk = (): Response =>
    new Response(null, {
      status: 200,
      headers: { 'accept-ranges': 'bytes', 'content-length': '100' },
    });
  const fetchImpl = ((_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return Promise.resolve(headOk());
    // Hang forever — only the timeout signal can break it.
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(new DOMException('aborted', 'AbortError')),
      );
    });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', {
    fetchImpl,
    maxRetries: 0,
    requestTimeoutMs: 5,
    sleep: async () => {},
  });
  await expect(src.readRange(0, 3)).rejects.toMatchObject({ code: 'timeout' });
});

test('Content-Range validation — a 206 with a mismatched Content-Range is rejected as content-mismatch', async () => {
  const headOk = (): Response =>
    new Response(null, {
      status: 200,
      headers: { 'accept-ranges': 'bytes', 'content-length': '100' },
    });
  const fetchImpl = (async (_url: string, init?: RequestInit) =>
    init?.method === 'HEAD'
      ? headOk()
      : new Response(new Uint8Array([1, 2, 3]).buffer, {
          status: 206,
          // Wrong byte range — proxy stripped or mangled it.
          headers: { 'content-range': 'bytes 7-9/100' },
        })) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', {
    fetchImpl,
    maxRetries: 0,
    sleep: async () => {},
  });
  await expect(src.readRange(0, 3)).rejects.toMatchObject({
    code: 'content-mismatch',
  });
});

test('HEAD 405 falls back to a ranged-GET probe to discover size', async () => {
  let probeGets = 0;
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    if (init?.method === 'HEAD') return new Response(null, { status: 405 });
    probeGets++;
    return new Response(new Uint8Array([0]).buffer, {
      status: 206,
      headers: { 'content-range': 'bytes 0-0/42424242' },
    });
  }) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', {
    fetchImpl,
    maxRetries: 0,
    sleep: async () => {},
  });
  expect(await src.probe()).toBe(42424242);
  expect(probeGets).toBe(1);
});

test('HEAD without Content-Length falls back to the ranged-GET probe', async () => {
  const fetchImpl = (async (_url: string, init?: RequestInit) =>
    init?.method === 'HEAD'
      ? new Response(null, {
          status: 200,
          headers: { 'accept-ranges': 'bytes' }, // no content-length
        })
      : new Response(new Uint8Array([0]).buffer, {
          status: 206,
          headers: { 'content-range': 'bytes 0-0/9999' },
        })) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', {
    fetchImpl,
    maxRetries: 0,
    sleep: async () => {},
  });
  expect(await src.probe()).toBe(9999);
});

// --- URL hygiene — URL hygiene ---------------------------------------------------

test('validateRemoteCopcUrl accepts https, and http only for a local dev page', () => {
  expect(validateRemoteCopcUrl('https://example.com/scan.copc.laz')).toEqual({
    ok: true,
    url: 'https://example.com/scan.copc.laz',
  });
  expect(validateRemoteCopcUrl('http://example.com/scan.copc.laz').ok).toBe(false);
  expect(validateRemoteCopcUrl('http://example.com/scan.copc.laz', { allowHttp: true }).ok).toBe(true);
});

test('validateRemoteCopcUrl rejects empty, non-string, and unparseable input', () => {
  expect(validateRemoteCopcUrl('').ok).toBe(false);
  // @ts-expect-error — runtime null defence
  expect(validateRemoteCopcUrl(null).ok).toBe(false);
  expect(validateRemoteCopcUrl('not-a-url').ok).toBe(false);
});

test('validateRemoteCopcUrl rejects non-http(s) schemes', () => {
  expect(validateRemoteCopcUrl('file:///etc/passwd').ok).toBe(false);
  expect(validateRemoteCopcUrl('javascript:alert(1)').ok).toBe(false);
  expect(validateRemoteCopcUrl('ftp://example.com/scan.copc.laz').ok).toBe(false);
});

test('validateRemoteCopcUrl rejects URLs with embedded credentials', () => {
  const res = validateRemoteCopcUrl('https://user:pass@example.com/scan.copc.laz');
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.reason).toMatch(/credentials/i);
});

test('validateRemoteCopcUrl rejects URLs longer than the configured cap', () => {
  const long = `https://example.com/${'a'.repeat(MAX_REMOTE_COPC_URL_LENGTH + 1)}`;
  expect(validateRemoteCopcUrl(long).ok).toBe(false);
});

test('validateRemoteCopcUrl blocks localhost and private/link-local hosts (SSRF)', () => {
  const blocked = [
    'http://localhost/scan.copc.laz',
    'http://127.0.0.1/scan.copc.laz',
    'http://0.0.0.0/scan.copc.laz',
    'http://10.0.0.5/scan.copc.laz',
    'http://192.168.1.10/scan.copc.laz',
    'http://172.16.0.1/scan.copc.laz',
    'http://169.254.169.254/latest/meta-data', // cloud metadata endpoint
    'http://100.64.0.1/scan.copc.laz', // CGNAT
    'http://printer.local/scan.copc.laz',
    'http://[::1]/scan.copc.laz',
    'http://[fe80::1]/scan.copc.laz',
    // IPv4-mapped IPv6 — the URL parser canonicalises these to hex
    // (::ffff:7f00:1 etc.), which must still resolve back to the private IPv4.
    'http://[::ffff:127.0.0.1]/scan.copc.laz',
    'http://[::ffff:10.0.0.1]/scan.copc.laz',
    'http://[::ffff:192.168.1.1]/scan.copc.laz',
    'http://[::ffff:169.254.169.254]/latest/meta-data',
    // Trailing-dot (root-anchored FQDN) forms resolve to the same host.
    'http://localhost./scan.copc.laz',
    'http://printer.local./scan.copc.laz',
    'http://svc.internal./scan.copc.laz',
  ];
  for (const url of blocked) {
    const res = validateRemoteCopcUrl(url, { allowHttp: true });
    expect(res.ok, `${url} should be blocked`).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/localhost|private/i);
  }
  // A public host with the same shape still passes.
  expect(validateRemoteCopcUrl('https://203.0.113.10/scan.copc.laz').ok).toBe(true);
});

test('sanitizeUrlForDisplay strips userinfo from a parseable URL', () => {
  expect(sanitizeUrlForDisplay('https://user:pass@example.com/scan.copc.laz')).toBe(
    'https://example.com/scan.copc.laz',
  );
});

test('sanitizeUrlForDisplay scrubs userinfo from a marginally-malformed URL', () => {
  // Trailing space — strict parsing may refuse, but the textual scrub still
  // removes the credentials so we don't leak them into a log line.
  const result = sanitizeUrlForDisplay('https://user:pass@example.com/file ');
  expect(result.includes('user:pass')).toBe(false);
});

// --- Debug-pass — composeSignals leak prevention ----------------------------

test('repeated reads with the same long-lived AbortSignal do not accumulate listeners', async () => {
  const headOk = (): Response =>
    new Response(null, {
      status: 200,
      headers: { 'accept-ranges': 'bytes', 'content-length': '100' },
    });
  const fetchImpl = (async (_url: string, init?: RequestInit) =>
    init?.method === 'HEAD'
      ? headOk()
      : new Response(new Uint8Array([1, 2, 3]).buffer, {
          status: 206,
          headers: { 'content-range': 'bytes 0-2/100' },
        })) as typeof fetch;
  const src = new HttpRangeSource('https://example.com/a.copc.laz', {
    fetchImpl,
    maxRetries: 0,
    sleep: async () => {},
  });
  // Wrap a single long-lived signal in a listener counter.
  const controller = new AbortController();
  let listenerCount = 0;
  const realAdd = controller.signal.addEventListener.bind(controller.signal);
  const realRemove = controller.signal.removeEventListener.bind(controller.signal);
  controller.signal.addEventListener = ((type: string, ...rest: unknown[]) => {
    if (type === 'abort') listenerCount++;
    // @ts-expect-error — relaying the call shape verbatim
    return realAdd(type, ...rest);
  }) as typeof controller.signal.addEventListener;
  controller.signal.removeEventListener = ((type: string, ...rest: unknown[]) => {
    if (type === 'abort') listenerCount--;
    // @ts-expect-error — relaying the call shape verbatim
    return realRemove(type, ...rest);
  }) as typeof controller.signal.removeEventListener;

  // 20 successful reads on the same signal should net zero leaked listeners.
  for (let i = 0; i < 20; i++) {
    await src.readRange(0, 3, controller.signal);
  }
  expect(listenerCount).toBe(0);
});

// --- A source that must show its Content-Range (remote images) ----

test('requireContentRange refuses a 206 whose Content-Range is hidden, and passes one that shows it', async () => {
  const serve = (expose: boolean): typeof fetch =>
    (async (_url: string, init?: RequestInit) =>
      init?.method === 'HEAD'
        ? new Response(null, { status: 200, headers: { 'accept-ranges': 'bytes', 'content-length': '100' } })
        : new Response(new Uint8Array([1, 2, 3]).buffer, { status: 206, headers: expose ? { 'content-range': 'bytes 0-2/100' } : {} })) as typeof fetch;
  const url = 'https://example.com/a.tif';
  await expect(new HttpRangeSource(url, { fetchImpl: serve(false), requireContentRange: true }).readRange(0, 3)).rejects.toMatchObject({
    code: 'range-unsupported',
    message: expect.stringContaining('Access-Control-Expose-Headers'),
  });
  expect((await new HttpRangeSource(url, { fetchImpl: serve(true), requireContentRange: true }).readRange(0, 3)).byteLength).toBe(3);
  // The default keeps the exact-length check alone.
  expect((await new HttpRangeSource(url, { fetchImpl: serve(false) }).readRange(0, 3)).byteLength).toBe(3);
});

test('hasVersion says whether the server named a version to check later reads against', async () => {
  const head = (headers: Record<string, string>): typeof fetch =>
    (async () => new Response(null, { status: 200, headers: { 'accept-ranges': 'bytes', 'content-length': '100', ...headers } })) as typeof fetch;
  for (const [headers, named] of [[{ etag: '"a"' }, true], [{ 'last-modified': 'Tue, 01 Dec 2026 10:00:00 GMT' }, true], [{}, false]] as const) {
    const src = new HttpRangeSource('https://example.com/a.tif', { fetchImpl: head(headers) });
    await src.probe();
    expect(src.hasVersion()).toBe(named);
  }
});

test('a refused read names the status, and a read that never reached the host names none', async () => {
  const head = (): Response => new Response(null, { status: 200, headers: { 'accept-ranges': 'bytes', 'content-length': '100' } });
  for (const status of [403, 404, 429]) {
    const src = new HttpRangeSource('https://example.com/a.tif', {
      fetchImpl: (async (_url: string, init?: RequestInit) => (init?.method === 'HEAD' ? head() : new Response(null, { status }))) as typeof fetch,
      sleep: async () => {},
    });
    await expect(src.readRange(0, 3)).rejects.toMatchObject({ code: 'http-status', status });
  }
  const gone = new HttpRangeSource('https://example.com/a.tif', {
    fetchImpl: (async (_url: string, init?: RequestInit) => {
      if (init?.method === 'HEAD') return head();
      throw new TypeError('Failed to fetch');
    }) as typeof fetch,
    sleep: async () => {},
  });
  await expect(gone.readRange(0, 3)).rejects.toMatchObject({ code: 'transport', status: undefined });
});
