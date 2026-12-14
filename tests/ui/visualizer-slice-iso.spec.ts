import { test, expect, Page } from '@playwright/test';
import { collectErrors, waitForWorkbench, openFileByQuickOpen, closeAllEditors, runCommand } from './helpers';

/**
 * Grid isosurface shells + 3D slice-plane dragging on `volume-slice.vti`
 * (4x4x4 cell grid with flux/std), colored by `Cell: flux`.
 */

test.setTimeout(240_000);

function severe(errors: string[]): string[] {
    return errors.filter((e) => !e.includes('l10n') && !e.includes('localization bundles') && !e.includes('INVALID tab'));
}

async function openViewer(page: Page, name: string) {
    await closeAllEditors(page);
    await page.locator('#theia-app-shell').click({ position: { x: 10, y: 10 } });
    await page.keyboard.press('Control+P');
    const warm = page.locator('.quick-input-widget input');
    await expect(warm).toBeVisible({ timeout: 10_000 });
    await warm.fill('fixtures');
    await expect(page.locator('.quick-input-widget .monaco-list-row').first()).toBeVisible({ timeout: 120_000 });
    await page.keyboard.press('Escape');
    await openFileByQuickOpen(page, name);
    const container = page.locator('.openmc-output-viewer-container').first();
    await expect(container).toBeVisible({ timeout: 60_000 });
    await expect(container.locator('.openmc-output-viewer-viewarea canvas')).toBeVisible({ timeout: 30_000 });
    return container;
}

async function openViewerSettings(page: Page) {
    await runCommand(page, 'Open Viewer Settings');
    const panel = page.locator('.viewer-settings-panel');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    return panel;
}

async function ensureSectionExpanded(page: Page, section: ReturnType<Page['locator']>) {
    for (let attempt = 0; attempt < 3; attempt++) {
        const collapsed = await section.evaluate((el) => el.classList.contains('collapsed')).catch(() => false);
        if (!collapsed) {
            break;
        }
        await section
            .locator('.viewer-settings-category-header')
            .first()
            .click()
            .catch(() => {});
        await page.waitForTimeout(600);
    }
    await section.scrollIntoViewIfNeeded().catch(() => {});
}

async function selectFluxColorBy(settings: ReturnType<Page['locator']>) {
    const info = await settings.evaluate((el) => {
        const selects = Array.from(el.querySelectorAll('select'));
        for (let i = 0; i < selects.length; i++) {
            const hit = Array.from(selects[i].options).find((o) => /flux/i.test(o.value));
            if (hit) {
                return { index: i, value: hit.value };
            }
        }
        return { index: -1, value: '' };
    });
    expect(info.index, 'a flux color-by option exists').toBeGreaterThanOrEqual(0);
    await settings.locator('select').nth(info.index).selectOption(info.value);
}

test('rectilinear grid offers isosurface shells with a live triangle count', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);

    const container = await openViewer(page, 'volume-slice.vti');
    await expect(container.locator('.openmc-output-viewer-status.error')).toHaveCount(0);
    const settings = await openViewerSettings(page);
    await selectFluxColorBy(settings);

    const volumeSection = settings.locator('.viewer-settings-section', { hasText: 'Volume' }).first();
    await ensureSectionExpanded(page, volumeSection);
    const isoSwitch = settings.locator('.viewer-settings-volume-isosurfaces-enabled');
    await expect(isoSwitch).toBeVisible({ timeout: 30_000 });
    await isoSwitch.click();
    await expect(settings.locator('[aria-label="Isosurface shell 1 value"]')).toBeVisible({ timeout: 30_000 });

    // The coalesced rebuild must refresh the readout (no stale zero after enabling).
    await expect
        .poll(
            async () => {
                const text = await volumeSection.innerText().catch(() => '');
                return /[1-9][0-9,]* triangles/.test(text);
            },
            { timeout: 30_000 }
        )
        .toBe(true);

    const bad = severe(errors);
    expect(bad, `unexpected severe errors:\n${bad.join('\n')}`).toEqual([]);
});

test('slice plane drags along its axis in 3D and Escape cancels', async ({ page }) => {
    const errors = collectErrors(page);
    await page.goto('/');
    await waitForWorkbench(page);

    const container = await openViewer(page, 'volume-slice.vti');
    await expect(container.locator('.openmc-output-viewer-status.error')).toHaveCount(0);
    const settings = await openViewerSettings(page);
    await selectFluxColorBy(settings);

    const section = settings.locator('.viewer-settings-section', { hasText: 'Slice planes' }).first();
    await ensureSectionExpanded(page, section);
    // Toggle via DOM click: a labelled-switch click can double-fire through its <label>.
    await section.evaluate((el) => {
        const control = el.querySelector('[aria-label="Slice planes enabled"]');
        if (control) {
            const checked = control.getAttribute('aria-checked') === 'true' || (control as HTMLInputElement).checked === true;
            if (!checked) {
                control.click();
            }
        }
    });
    await page.waitForTimeout(1500);
    await section
        .getByRole('button', { name: 'X', exact: true })
        .first()
        .click()
        .catch(() => {});
    await page.waitForTimeout(800);

    const positionInput = section.locator('input[type="number"]').first();
    const mid = await section.evaluate((el) => {
        const input = el.querySelector('input[type="number"]');
        const min = Number(input?.getAttribute('min'));
        const max = Number(input?.getAttribute('max'));
        return Number.isFinite(min) && Number.isFinite(max) ? (min + max) / 2 : undefined;
    });
    expect(mid, 'slice position bounds').toBeDefined();
    await positionInput.fill(String(mid));
    await positionInput.press('Enter');
    await positionInput.blur();
    await page.waitForTimeout(1800);
    await expect(positionInput).toHaveValue(String(mid), { timeout: 15_000 });

    const canvas = container.locator('canvas').first();
    const box = await canvas.boundingBox();
    expect(box, 'canvas box').not.toBeNull();

    // Normalize framing with the sidebar open (fit to the shrunken canvas).
    await container
        .evaluate((el) => {
            const btns = Array.from(el.querySelectorAll('button'));
            const b = btns.find((x) => /fit/i.test(x.getAttribute('aria-label') || '') || /fit/i.test(x.getAttribute('title') || ''));
            if (b) {
                b.click();
            }
        })
        .catch(() => {});
    await page.waitForTimeout(1200);

    const readPosition = async () => positionInput.inputValue().catch(() => '');

    async function pollUntilChanged(from: string, timeoutMs: number): Promise<string> {
        const deadline = Date.now() + timeoutMs;
        let value = await readPosition();
        while (value === from && Date.now() < deadline) {
            await page.waitForTimeout(200);
            value = await readPosition();
        }
        return value;
    }

    // Find a live drag on the plane: a hit moves the readout mid-drag (the panel
    // follows host-originated slice patches); a miss only orbits the camera.
    let liveDrag: { x: number; y: number; baseline: string } | undefined;
    for (const [fx, fy] of [
        [0.45, 0.5],
        [0.5, 0.5],
        [0.4, 0.5],
        [0.45, 0.42]
    ] as const) {
        const baseline = await readPosition();
        const cx = box!.x + box!.width * fx;
        const cy = box!.y + box!.height * fy;
        await page.mouse.move(cx, cy);
        await page.waitForTimeout(350);
        await page.mouse.down();
        await page.mouse.move(cx + 140, cy + 30, { steps: 12 });
        const during = await pollUntilChanged(baseline, 3000);
        if (during !== baseline) {
            liveDrag = { x: cx, y: cy, baseline };
            break;
        }
        await page.mouse.up();
        await page.mouse.move(10, 10);
        await page.waitForTimeout(600);
    }
    expect(liveDrag, 'a drag starting on the slice plane moves its position mid-drag').toBeDefined();
    const hit = liveDrag!;

    // Escape mid-drag (same live drag) restores the drag-start position.
    await page.keyboard.press('Escape');
    await expect.poll(readPosition, { timeout: 10_000 }).toBe(hit.baseline);
    await page.mouse.up();
    await page.waitForTimeout(1000);
    await expect(positionInput).toHaveValue(hit.baseline);

    // A committed drag from the same point (plane restored, so the point is on it
    // again) moves and keeps the new position.
    await page.mouse.move(hit.x, hit.y);
    await page.waitForTimeout(350);
    await page.mouse.down();
    await page.mouse.move(hit.x + 140, hit.y + 30, { steps: 12 });
    try {
        const duringCommit = await pollUntilChanged(hit.baseline, 3000);
        expect(duringCommit).not.toBe(hit.baseline);
    } finally {
        await page.mouse.up();
    }
    await expect.poll(readPosition, { timeout: 10_000 }).not.toBe(hit.baseline);

    const bad = severe(errors);
    expect(bad, `unexpected severe errors:\n${bad.join('\n')}`).toEqual([]);
});
