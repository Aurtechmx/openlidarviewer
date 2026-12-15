import { test, expect } from 'vitest';
import { encodeShareState, decodeShareState } from '../src/io/shareState';

/** The pre-UTF-8 encoder: btoa over the JSON text, then base64url. */
function legacyEncode(state: object): string {
  return btoa(JSON.stringify(state)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

test('an annotation id outside Latin-1 round-trips', () => {
  const encoded = encodeShareState({ selectedAnnotation: '測点-7' });
  expect(encoded).not.toMatch(/[+/=]/);
  expect(decodeShareState(encoded)).toEqual({ selectedAnnotation: '測点-7' });
});

test('a link made earlier with a Latin-1 id still opens', () => {
  const old = legacyEncode({ selectedAnnotation: 'Fissure é' });
  expect(decodeShareState(old)).toEqual({ selectedAnnotation: 'Fissure é' });
});

test('an ASCII link is byte-identical to the earlier encoding', () => {
  const state = { camera: { position: [1, 2, 3] as [number, number, number], target: [4, 5, 6] as [number, number, number] }, colorMode: 'height', selectedAnnotation: 'a_42' };
  expect(encodeShareState(state)).toBe(legacyEncode(state));
});

test('encode refuses a state the decoder would refuse as too long', () => {
  expect(() => encodeShareState({ selectedAnnotation: 'x'.repeat(5000) })).toThrow(/too long/);
});
