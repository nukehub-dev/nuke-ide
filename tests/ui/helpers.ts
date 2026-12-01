import { Page, expect, test } from '@playwright/test';

/**
 * Shared helpers for the GUI smoke suite: console/page-error collection and
 * Theia Command Palette interaction. Selectors target Theia/lumino classes
 * and widget ids — no testing-only hooks in the app.
 */

/** Attach listeners that collect console messages of severity 'error' and uncaught page errors. */
export function collectErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('console', (message) => {
        if (message.type() === 'error') {
            errors.push(message.text());
        }
    });
    page.on('pageerror', (error) => {
        errors.push(String(error));
    });
    return errors;
}

/** Wait for the Theia workbench shell to be attached and visible. */
export async function waitForWorkbench(page: Page, timeout = 60_000): Promise<void> {
    const shell = page.locator('#theia-app-shell');
    await expect(shell).toBeVisible({ timeout });
    // The preload splash can still sit above the shell after it becomes
    // visible; clicks would be intercepted until it clears (startup flake).
    const preload = page.locator('.theia-preload');
    if ((await preload.count()) > 0) {
        await expect(preload).toBeHidden({ timeout: 120_000 });
    }
}

/**
 * Close all open editor tabs so subsequent tests start from a clean workbench
 * state. Uses Theia's "Close All Tabs" command when any tabs are present.
 */
export async function closeAllEditors(page: Page): Promise<void> {
    const tabs = page.locator('.p-TabBar-tab');
    if ((await tabs.count()) === 0) {
        return;
    }
    await runCommand(page, 'Close All Tabs');
}

/**
 * Execute a command via the Command Palette (Ctrl+Shift+P — F1 is a browser
 * help shortcut in headless Chromium and never reaches Theia). `label` is
 * matched as an exact quick-pick row label.
 */
export async function runCommand(page: Page, label: string): Promise<void> {
    // Focus the app shell first so the keybinding reaches Theia
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+Shift+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible();
    // The quick-open needs the '>' prefix to search commands (not files)
    await input.fill(`>${label}`);
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: label }).first();
    await expect(row).toBeVisible();
    await row.click();
    // Palette closes on execution
    await expect(input).toBeHidden();
}

/**
 * Warm the workspace file index with one Quick Open query. The first query
 * after server start builds the index and can take ~40 s on a repo-sized
 * workspace; later queries are fast.
 */
export async function warmQuickOpen(page: Page): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill('fixtures');
    await expect(page.locator('.quick-input-widget .monaco-list-row').first()).toBeVisible({ timeout: 120_000 });
    await page.keyboard.press('Escape');
    await expect(input).toBeHidden();
}

/**
 * Open a workspace file via Quick Open (Ctrl+P). `waitForClose` false keeps
 * the quick-input open, e.g. to snapshot a loading state mid-open.
 */
export async function openFileByQuickOpen(page: Page, name: string, waitForClose = true): Promise<void> {
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+P');
    const input = page.locator('.quick-input-widget input');
    await expect(input).toBeVisible({ timeout: 10_000 });
    await input.fill(name);
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: name }).first();
    // The first Quick Open query warms the workspace index and can be slow.
    await expect(row).toBeVisible({ timeout: 120_000 });
    await row.click();
    if (waitForClose) {
        await expect(input).toBeHidden();
    }
}

/** Assert a locator has meaningful (non-blank) text content. */
export async function expectNonEmptyContent(locator: ReturnType<Page['locator']>, minLength = 50): Promise<void> {
    await expect(locator).toBeVisible();
    const text = (await locator.textContent()) ?? '';
    expect(text.replace(/\s+/g, ' ').trim().length).toBeGreaterThan(minLength);
}

/** Dismiss Theia notification toasts so they cannot intercept later clicks. */
export async function dismissNotifications(page: Page): Promise<void> {
    await page.evaluate(() => {
        const closers = document.querySelectorAll('.theia-notifications-overlay .theia-notification-actions li.codicon-close');
        closers.forEach((element) => (element as HTMLElement).click());
    });
    await page.waitForTimeout(50);
}

/**
 * Confirm the “Mesh for FESTIM” options dialog with optional overrides.
 *
 * The dialog always opens before the export build; callers that only need the
 * defaults can omit `options`. `Element order` is a shared NukeSelect, so the
 * option is picked from its portal list.
 */
export async function confirmMeshForFestimOptions(
    page: Page,
    options: { targetSize?: string; order?: '1 (linear)' | '2 (quadratic)' } = {}
): Promise<void> {
    const dialog = page.locator('.cad-mesh-for-festim-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    if (options.targetSize !== undefined) {
        await dialog.getByLabel('Target size', { exact: true }).fill(options.targetSize);
    }
    if (options.order !== undefined) {
        await dialog.getByRole('combobox', { name: 'Element order' }).click();
        const list = page.locator('.nuke-select-list');
        await expect(list).toBeVisible();
        await list.getByRole('option', { name: options.order }).click();
    }
    await dialog.getByRole('button', { name: 'Mesh', exact: true }).click();
    await expect(dialog).toBeHidden();
}

/**
 * Accept the post-build mesh-quality review, whether the primary action is
 * “Hand to FESTIM” or the poor-quality override “Mesh anyway”. A zero-element
 * mesh has no primary action, so the caller's timeout owns that failure.
 */
export async function acceptFestimMeshQuality(page: Page, timeout = 240_000): Promise<void> {
    const dialog = page.locator('.cad-mesh-quality-dialog');
    await expect(dialog).toBeVisible({ timeout });
    await dialog.getByRole('button', { name: /^(Hand to FESTIM|Mesh anyway)$/ }).click();
    await expect(dialog).toBeHidden();
}

/**
 * Run New Project command and accept the default Blank template.
 * The template picker is the New Project entry point; specs that only need an
 * empty project use this helper instead of clicking through the cards.
 */
export async function createBlankProject(page: Page): Promise<void> {
    await runCommand(page, 'New Project');
    const dialog = page.locator('.new-project-dialog');
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Create Project' }).click();
    await expect(dialog).toBeHidden();
}

/**
 * Pick a Nuke Core environment from the status bar (no-op when already
 * active). The FESTIM dashboard claims the status-bar entry, so specs that
 * need a CAD interpreter must open the dashboard first or use another
 * environment picker.
 */
export async function selectEnvironmentFromStatusBar(page: Page, name: string): Promise<void> {
    const status = page.locator('[id="status-bar-nuke-core.environment"]');
    await expect(status).toBeVisible({ timeout: 30_000 });
    if (((await status.textContent()) ?? '').includes(name)) {
        return;
    }
    await status.click();
    const row = page.locator('.quick-input-widget .monaco-list-row', { hasText: name }).first();
    try {
        // The first environment listing scans conda and the workspace on a cold
        // server; give it room before deciding the environment is absent.
        await expect(row).toBeVisible({ timeout: 180_000 });
    } catch {
        const rows = await page.locator('.quick-input-widget .monaco-list-row').allTextContents();
        test.skip(true, `CAD environment '${name}' is not available. Picker rows: ${rows.join(' | ')}`);
    }
    await row.click();
    await expect(status).toContainText(name, { timeout: 60_000 });
}
