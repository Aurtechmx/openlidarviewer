/** Types for acquireFile.mjs, which acquireFile.test.ts imports. */
export interface FetchAndCheckResult {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly gotBytes: number | null;
  readonly gotSha256: string | null;
  readonly wrote: boolean;
}
export declare function fetchAndCheck(opts: {
  url: string;
  wantBytes: number;
  wantSha256: string;
  target?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<FetchAndCheckResult>;
export declare function hashLocalFile(path: string): Promise<{ bytes: number; sha256: string }>;
