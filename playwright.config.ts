import { availableParallelism } from 'node:os'
import { defineConfig } from '@playwright/test'

// The rules for these tests are in docs/testing.md.
export default defineConfig({
  testDir: 'test/e2e',
  globalSetup: './test/e2e/warm-up.ts',
  timeout: 60_000,
  // CI's macOS and Windows runners are several times slower than a laptop.
  expect: { timeout: 10_000 },
  // On Linux each worker has a screen of its own (screen.ts); elsewhere all apps share one desktop, its focus and its pointer.
  workers: process.platform === 'linux' ? Math.min(4, availableParallelism()) : 1,
  // Every test stands alone, so workers and CI's shards split the suite by test, not by file, and come out even.
  fullyParallel: true,
  // A test that fails now and then has a race: find it and fix it, don't run it again.
  retries: 0,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  outputDir: 'test-results'
})
