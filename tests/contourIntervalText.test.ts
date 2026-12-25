/** contourIntervalText.test.ts: the text exports name the foot of the contour interval, as the drawing does. */
import { expect, it } from 'vitest';
import { contourIntervalText } from '../src/terrain/export/exportProvenance';

it('names the US survey foot, the international foot and the metre', () => {
  const at = (toMetres: number | null, contourIntervalUnit: string): string =>
    contourIntervalText({ contourIntervalM: 2.5, contourIntervalUnit, contourIntervalMetres: toMetres === null ? null : 2.5 * toMetres });
  expect(at(1200 / 3937, 'ft')).toBe('2.5 US ft');
  expect(at(0.3048, 'ft')).toBe('2.5 ft');
  expect(at(1, 'm')).toBe('2.5 m');
  expect(at(null, 'ft')).toBe('2.5 ft');
  expect(at(null, 'unknown')).toBe('2.5 (vertical unit unverified)');
});
