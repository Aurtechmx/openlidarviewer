/**
 * developerManualModuleExample.test.ts
 *
 * Section 12 of the developer manual shows where an analysis module is
 * registered. The function and file it names must exist, and the shipped
 * registrations it copies must match the code, so moving the registry
 * without updating the manual fails here. The table of runtime dependencies
 * lists the ones of package.json.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repo = (rel: string): string => fileURLToPath(new URL(`../${rel}`, import.meta.url));
const manual = readFileSync(repo('docs/developer-manual.md'), 'utf8');
const start = manual.indexOf('## 12. Extending: writing an analysis module');
const end = manual.indexOf('\n## 13.', start);
const section = manual.slice(start, end);
const blocks = [...section.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]!);

describe('developer manual: registering an analysis module', () => {
  it('has the section and its two code examples', () => {
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    expect(blocks).toHaveLength(2);
  });

  it('names a registry function and file that exist', () => {
    const named = /Register it in `(\w+)` in\s+`([\w/.]+)`/.exec(section);
    expect(named, 'the section names no registry function and file').not.toBeNull();
    const [, fn, file] = named!;
    expect(existsSync(repo(file!)), `${file} does not exist`).toBe(true);
    const source = readFileSync(repo(file!), 'utf8');
    expect(source).toContain(`export function ${fn}(): ModuleRegistry {`);
    expect(blocks[1]).toContain(`export function ${fn}(): ModuleRegistry {`);
  });

  it('copies the shipped registrations exactly', () => {
    const source = readFileSync(repo('src/app/analysisModuleRegistry.ts'), 'utf8');
    const shipped = [...source.matchAll(/^\s*registry\.register\((\w+)\);$/gm)].map((m) => m[1]);
    const shown = [...blocks[1]!.matchAll(/^\s*registry\.register\((\w+)\);$/gm)].map((m) => m[1]);
    expect(shipped.length).toBeGreaterThan(0);
    expect(shown).toEqual([...shipped, 'myModule']);
    expect(blocks[1]).toContain('const registry = new ModuleRegistry();');
    expect(source).toContain('const registry = new ModuleRegistry();');
  });

  it('resolves the example imports from the stated module location', () => {
    expect(section).toContain('`src/analysis/modules/myModule.ts`');
    // The module imports '../ModuleApi' from src/analysis/modules/.
    expect(blocks[0]).toContain("from '../ModuleApi'");
    expect(existsSync(repo('src/analysis/ModuleApi.ts'))).toBe(true);
    // The registry imports it from src/app/.
    expect(blocks[1]).toContain("from '../analysis/modules/myModule'");
  });

  it('does not send the reader to main.ts', () => {
    expect(section).not.toMatch(/main\.ts/);
  });
});

describe('developer manual: runtime dependencies', () => {
  it('lists every one of package.json and no other', () => {
    const pkg = JSON.parse(readFileSync(repo('package.json'), 'utf8')) as { dependencies: Record<string, string> };
    const table = manual.slice(manual.indexOf('- Runtime dependencies, as `package.json` lists them:')).split('\n- ')[0]!;
    const listed = [...table.matchAll(/^ {2}\| `([^`]+)` \|/gm)].map((m) => m[1]!);
    expect(listed.sort()).toEqual(Object.keys(pkg.dependencies).sort());
  });
});
