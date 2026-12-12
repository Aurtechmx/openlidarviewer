/**
 * The Playwright configs in this folder extend ../playwright.config.ts. Paths
 * in a config resolve against the folder of the config Playwright loads, so
 * these restate the base config's paths from the repository root: the same
 * test folder, output folder, web server folder and report files.
 */
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import type { PlaywrightTestConfig } from '@playwright/test';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));

export function rootedPlaywright(base: PlaywrightTestConfig): PlaywrightTestConfig {
  const server = base.webServer;
  return {
    ...base,
    testDir: join(ROOT, 'tests/e2e'),
    outputDir: join(ROOT, 'test-results'),
    reporter: process.env.CI
      ? [['list'], ['html', { open: 'never', outputFolder: join(ROOT, 'playwright-report') }], ['json', { outputFile: join(ROOT, 'playwright-results/results.json') }]]
      : 'list',
    webServer: Array.isArray(server) ? server.map((s) => ({ ...s, cwd: ROOT })) : server ? { ...server, cwd: ROOT } : undefined,
  };
}
