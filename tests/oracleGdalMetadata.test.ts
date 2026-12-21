/**
 * The terrain oracles read tag 42112 through validation/oracle_common's
 * gdal_metadata, which takes GDAL's plain element markup and refuses markup
 * declarations, oversized text and any other root element.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';

const COMMON = join(__dirname, '..', 'validation', 'oracle_common');

/** Runs gdal_metadata on `text` and returns the root tag or the error. */
function parse(text: string): string {
  const code = [
    'import sys',
    `sys.path.insert(0, ${JSON.stringify(COMMON)})`,
    'from geotiff_ifd import gdal_metadata',
    'try:',
    '    print("ok " + gdal_metadata(sys.stdin.read()).tag)',
    'except ValueError as e:',
    '    print("refused " + str(e))',
  ].join('\n');
  return execFileSync('python3', ['-I', '-c', code], { input: text, encoding: 'utf8', timeout: 60_000 }).trim();
}

describe('oracle GDAL metadata parser', () => {
  it('reads the band table GDAL writes', () => {
    expect(parse('<GDALMetadata><Item name="DESCRIPTION" sample="0" role="description">a</Item></GDALMetadata>')).toBe('ok GDALMetadata');
  });

  it('refuses a document type declaration with entities', () => {
    const bomb = '<!DOCTYPE d [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><GDALMetadata><Item>&b;</Item></GDALMetadata>';
    expect(parse(bomb)).toBe('refused GDAL metadata holds a markup declaration');
  });

  it('refuses text longer than the limit and an empty tag', () => {
    expect(parse(`<GDALMetadata>${'x'.repeat(70_000)}</GDALMetadata>`)).toBe('refused GDAL metadata is longer than 65536 characters');
    expect(parse('')).toBe('refused GDAL metadata tag is missing');
  });

  it('refuses another root element', () => {
    expect(parse('<Other/>')).toBe("refused GDAL metadata root is 'Other', not GDALMetadata");
  });
});
