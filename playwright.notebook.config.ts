import { defineConfig } from '@playwright/test';

/**
 * Opt-in Playwright configuration for native notebook profile evidence.
 *
 * Unlike the default UI smoke config there is no `webServer`: each spec
 * launches its own isolated browser backend with a disposable plugin profile,
 * workspace, config directory and free loopback port. Run with:
 *
 *   NUKE_NOTEBOOK_E2E=1 npx playwright test -c playwright.notebook.config.ts
 *
 * The default `playwright.config.ts` / `yarn test:ui` flow is unchanged.
 */
export default defineConfig({
    testDir: './tests/ui',
    testMatch: /notebook-.*\.spec\.ts/,
    outputDir: './test-results/notebook-profile',
    timeout: 180_000,
    expect: { timeout: 30_000 },
    retries: 0,
    workers: 1,
    reporter: [['list']],
    use: {
        headless: true,
        screenshot: 'only-on-failure',
        trace: 'retain-on-failure'
    },
    projects: [{ name: 'chromium', use: { browserName: 'chromium' } }]
});
