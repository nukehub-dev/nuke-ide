import { test, expect } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, runCommand, warmQuickOpen, waitForWorkbench } from './helpers';

/**
 * Opt-in live-model smoke. Requires a configured chat provider and a model
 * label available in the chat model selector (default `DeepSeek`).
 *
 * Run with:
 *   NUKE_AI_LIVE_MODEL=1 npx playwright test tests/ui/nuke-ai-live-model.spec.ts
 *
 * Override the model label with `NUKE_AI_LIVE_MODEL_NAME`. This test sends a
 * real model request, so it is never part of the regular UI smoke suite.
 */
const LIVE_ENABLED = process.env.NUKE_AI_LIVE_MODEL === '1';
const MODEL_NAME = process.env.NUKE_AI_LIVE_MODEL_NAME ?? 'DeepSeek';
const IGNORED_ERRORS = [/chat session naming/i, /transport close/i];

test.describe('NukeAI live model', () => {
    test.skip(!LIVE_ENABLED, 'set NUKE_AI_LIVE_MODEL=1 to run the live-model tool-call smoke');

    test('DeepSeek calls a read-only FESTIM tool and reports its result', async ({ page }) => {
        test.setTimeout(300_000);
        const errors = collectErrors(page);
        await page.goto('/');
        await waitForWorkbench(page);
        await warmQuickOpen(page);
        await openFileByQuickOpen(page, 'tds-demo.nuke-festim');
        await expect(page.locator('.festim-widget')).toBeVisible({ timeout: 30_000 });

        await runCommand(page, 'View: Toggle AI Chat');
        const input = page.locator('.theia-ChatInput');
        await expect(input).toBeVisible({ timeout: 30_000 });

        const selector = page.locator('.theia-ChatInput-ModelSelector');
        await selector.click();
        const model = page.locator('.theia-select-component-option', { hasText: new RegExp(`^${MODEL_NAME}$`) }).first();
        if (!(await model.isVisible({ timeout: 5_000 }).catch(() => false))) {
            test.skip(true, `chat model '${MODEL_NAME}' is not configured`);
        }
        await model.click();
        await expect(selector).toContainText(MODEL_NAME);

        const editor = input.locator('.theia-ChatInput-Editor');
        await editor.click();
        await page.keyboard.type(
            'Use the nuke_festim_summarizeCase tool on the active FESTIM case. Do not change anything. Reply with the project name.'
        );
        await page.keyboard.press('Enter');

        const chatView = page.locator('.chat-view-widget');
        const confirmation = chatView.locator('.theia-tool-confirmation').last();
        try {
            await expect(confirmation).toBeVisible({ timeout: 90_000 });
            await confirmation.locator('.theia-tool-confirmation-main-btn', { hasText: /^Allow$/ }).click();
            await expect(confirmation).toContainText('Tool execution allowed', { timeout: 30_000 });
        } catch {
            // Read-only tools may be pre-approved in some profiles; continue.
        }

        await expect.poll(async () => (await chatView.innerText()).toLowerCase(), { timeout: 120_000 }).toMatch(/nothing (was )?changed/);
        const transcript = await chatView.innerText();
        expect(transcript.toLowerCase()).toContain('nuke_festim_summarizecase');
        expect(transcript.toLowerCase()).toContain('tds-demo.nuke-festim');
        expect(errors.filter((error) => !IGNORED_ERRORS.some((pattern) => pattern.test(error)))).toEqual([]);
    });
});
