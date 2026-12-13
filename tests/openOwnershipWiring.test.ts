// What these tests would catch:
//
//  - The built-in sample button waiting for the viewer chunk or the sample
//    fetch before it takes ownership of the open. A catalog pick whose
//    signing finished in that window still owned the open and opened its
//    tile, and the sample was then refused or replaced it.
//  - A direct 3D Tiles URL waiting for its chunk before it takes ownership,
//    with the same race.
//
// The ownership rules themselves are pinned in tests/pcCatalogOpen.test.ts
// and tests/openOwnership.test.ts.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const main = readFileSync(join(import.meta.dirname, '..', 'src', 'main.ts'), 'utf8');
const fn = (name: string): string => {
  const start = main.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThan(-1);
  return main.slice(start, main.indexOf('\n}\n', start));
};
/** The function body with comments removed, so a comment cannot satisfy or break the order. */
const code = (name: string): string => fn(name).replace(/\/\/.*$/gm, '');

describe('every open path takes ownership before it waits', () => {
  for (const name of ['loadFromUrl', 'handleRemoteUrl']) {
    it(`${name} claims the open before its first await`, () => {
      const body = code(name);
      const claim = body.indexOf('pcOpener.claimOpen()');
      const firstAwait = body.search(/\bawait\b/);
      expect(claim, `${name} claims the open`).toBeGreaterThan(-1);
      expect(firstAwait, `${name} awaits`).toBeGreaterThan(-1);
      expect(claim).toBeLessThan(firstAwait);
    });
  }
});
