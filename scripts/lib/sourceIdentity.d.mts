export interface SourceIdentity {
  readonly schemaVersion: number;
  readonly project: string;
  readonly version: string;
  readonly commit: string;
  readonly shortCommit: string;
  readonly sourceDateEpoch: number;
  readonly files: number;
  readonly fileListSha256: string;
}
export const IDENTITY_FILE: string;
export const FILE_LIST: string;
export function sourceFileList(root: string): string;
export function writeSourceIdentity(root: string, id: { readonly version: string; readonly commit: string; readonly shortCommit: string; readonly sourceDateEpoch: string | number }): SourceIdentity;
export function readSourceIdentity(root: string, opts?: { readonly version?: string }): { readonly status: 'absent' | 'invalid' | 'modified' | 'verified'; readonly identity: SourceIdentity | null; readonly changed: readonly string[] };
