export interface BuildSource {
  readonly commit: string;
  readonly commitFull: string | null;
  readonly dirty: boolean | null;
  readonly sourceKind: 'git-checkout' | 'source-archive' | 'unknown';
  readonly fileListSha256: string | null;
}
export function resolveBuildSource(root: string, opts?: { readonly version?: string; readonly git?: string | null }): BuildSource;
