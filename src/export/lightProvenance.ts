/**
 * lightProvenance.ts — the provenance record for single-file vector exports
 * (measurement GeoJSON, site KML) that have no processing chain of their own.
 *
 * It carries what a reader needs to reproduce a figure from the input file:
 * the build that wrote it, the generation time, the source basename (the same
 * basename the file is already named after; never a path), the resolved CRS
 * label and where it came from, the probe interpretation level and the data basis. Measurement
 * geometry is not a registered method, so `methods` is empty and the record
 * says so rather than inventing an id.
 *
 * Pure data: no DOM, no I/O.
 */

import { BUILD_IDENTITY, treeMarker, type BuildIdentity } from '../build/buildIdentity';
import { crsOriginLine, crsOriginOf, type CrsOriginInput, type CrsOriginRecord } from '../science/crsOrigin';
import { sourceSha256Text, SOURCE_NOT_SUPPLIED_NOTE, type ExportDigests } from '../science/exportDigestRecord';
import { creditText, type SourceCredit } from '../model/sourceCredit';
import { interpretationLevelText, sourceInterpretationOf, type SourceInterpretationRecord } from '../science/sourceInterpretation';

export interface LightProvenance {
  readonly software: 'OpenLiDARViewer';
  readonly version: string;
  readonly commit: string;
  readonly dirty: boolean | null;
  readonly generatedAt: string;
  readonly source: string | null;
  /** SHA-256 of the source file bytes, or null with the reason in `sourceSha256Note`. */
  readonly sourceSha256: string | null;
  readonly sourceSha256Note: string | null;
  /** The credit the source's publisher asks for; absent when none is recorded. */
  readonly sourceCredit?: string;
  readonly crs: string;
  /** Where the CRS came from; every field `'unknown'` when the caller did not resolve one. */
  readonly crsOrigin: CrsOriginRecord;
  readonly interpretationLevel: string;
  readonly dataBasis: string;
  /** Present only for a partial read: "Truncated: N of M points read". */
  readonly coverageNote?: string;
  readonly methods: readonly string[];
  readonly methodNote: string;
}

export interface LightProvenanceInput {
  readonly generatedAt: string;
  /** Source basename (extension already stripped by the caller), or null. */
  readonly source: string | null;
  readonly crsName: string | null | undefined;
  readonly interpretation?: SourceInterpretationRecord | null;
  /** The resolved CRS (`CrsService.current()`), or null when none resolved. */
  readonly crs?: CrsOriginInput | null;
  /** Source-file digest and CRS origin (`export/exportDigests.ts`), when the export path resolved them. */
  readonly digests?: ExportDigests | null;
  /** Credits of every scan the file draws on; the digests' own when omitted. */
  readonly credits?: readonly SourceCredit[];
  readonly build?: BuildIdentity;
}

/** Strip any directory part so a record can never carry a host path. */
function basenameOnly(name: string | null): string | null {
  if (!name) return null;
  const parts = name.split(/[\\/]/);
  return parts[parts.length - 1] || null;
}

export function lightProvenance(input: LightProvenanceInput): LightProvenance {
  const b = input.build ?? BUILD_IDENTITY;
  const credit = creditText(input.credits ?? input.digests?.credits);
  const interp = input.interpretation ?? sourceInterpretationOf(undefined, undefined);
  return {
    software: 'OpenLiDARViewer',
    version: b.version,
    commit: b.commit,
    dirty: b.dirty,
    generatedAt: input.generatedAt,
    source: basenameOnly(input.source),
    sourceSha256: input.digests?.sourceSha256 ?? null,
    sourceSha256Note: input.digests ? input.digests.sourceSha256Note : SOURCE_NOT_SUPPLIED_NOTE,
    ...(credit ? { sourceCredit: credit } : {}),
    crs: input.crsName ?? 'unknown',
    crsOrigin: interp.crsOrigin ?? crsOriginOf(input.crs),
    interpretationLevel: interp.interpretationLevel,
    dataBasis: interp.dataBasis,
    ...(interp.coverageNote ? { coverageNote: interp.coverageNote } : {}),
    methods: [],
    methodNote: 'Measurement geometry is computed from the placed vertices; it is not a registered method id.',
  };
}

/** One plain-text line for formats whose only slot is a description. */
export function lightProvenanceLine(p: LightProvenance): string {
  return `Provenance: ${p.software} ${p.version} (${p.commit}${treeMarker(p)}); generated ${p.generatedAt}; `
    + `source ${p.source ?? 'unknown'}; source SHA-256 ${sourceSha256Text(p)}; CRS ${p.crs}; ${crsOriginLine(p.crsOrigin)}; interpretation level ${interpretationLevelText(p.interpretationLevel)}; data basis ${p.dataBasis}${p.coverageNote ? ` (${p.coverageNote})` : ''}.${p.sourceCredit ? ` Source credit: ${p.sourceCredit}` : ''}`;
}
