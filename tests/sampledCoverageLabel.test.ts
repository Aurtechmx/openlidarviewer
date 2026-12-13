import { expect, it } from 'vitest';
import { analysedBasisOf } from '../src/terrain/export/analysedBasis';
import { buildExportProvenance, provenanceLines } from '../src/terrain/export/exportProvenance';
import { readyResult } from './support/readyContourResult';

const sampled = analysedBasisOf({ coverage: 'full', pointCount: 992_580 }, 248_145, 992_580);

it('the provenance Coverage row qualifies a full grid on a sampled basis', () => {
  const p = buildExportProvenance(readyResult(), { analysedBasis: sampled, verticalUnitToMetres: 1 });
  const row = provenanceLines(p).find((l) => /^\s*Coverage\b/.test(l));
  expect(row).toMatch(/full \(analysis subsample\)/);
});

