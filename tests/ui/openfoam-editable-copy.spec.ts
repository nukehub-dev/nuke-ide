import * as fs from 'fs';
import * as path from 'path';
import { test, expect, type Page } from '@playwright/test';
import { collectErrors, openFileByQuickOpen, runCommand, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * Editable-copy pilot: save a read-only external case reference, open the
 * dockable panel, create a managed copy, apply one `system/controlDict`
 * endTime change, restore the previous bytes, and prove the source file never
 * changed. Requires only the built browser app; no OpenFOAM toolchain runs.
 */

const CASES_DIRECTORY = path.resolve('openfoam-cases');

const CONTROL_DICT = `/*--------------------------------*- C++ -*----------------------------------*\\
| =========                 |                                                 |
\\*---------------------------------------------------------------------------*/
FoamFile
{
    version     2.0;
    format      ascii;
    class       dictionary;
    object      controlDict;
}

application     icoFoam;
startFrom       startTime;
startTime       0;
stopAt          endTime;
endTime         1; // pilot value
deltaT          0.005;
writeControl    timeStep;
writeInterval   20;
`;

interface Fixture {
    root: string;
    projectFile: string;
    sourceControlDict: string;
}

function writeFixture(): Fixture {
    fs.mkdirSync(CASES_DIRECTORY, { recursive: true });
    const root = fs.mkdtempSync(path.join(CASES_DIRECTORY, 'editable-copy-'));
    const source = path.join(root, 'source');
    const files: Record<string, string> = {
        'system/controlDict': CONTROL_DICT,
        'system/fvSchemes': 'ddtSchemes\n{\n    default Euler;\n}\n',
        'system/fvSolution': 'solvers\n{\n    p\n    {\n        solver PCG;\n    }\n}\n',
        'constant/transportProperties': 'nu              0.01;\n',
        '0/U': 'internalField uniform (0 0 0);\n',
        '0/p': 'internalField uniform 0;\n'
    };
    for (const [relative, content] of Object.entries(files)) {
        const target = path.join(source, ...relative.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, content, 'utf8');
    }
    const projectFile = path.join(root, 'external-channel.nuke-openfoam');
    fs.writeFileSync(
        projectFile,
        JSON.stringify(
            {
                version: '0.1.0',
                state: {
                    kind: 'external',
                    metadata: {
                        name: 'External channel',
                        created: '2026-01-01T00:00:00.000Z',
                        modified: '2026-01-01T00:00:00.000Z'
                    },
                    source: 'source',
                    artifacts: {}
                }
            },
            null,
            2
        ),
        'utf8'
    );
    return { root, projectFile, sourceControlDict: path.join(source, 'system', 'controlDict') };
}

async function openEditablePanel(page: Page): Promise<ReturnType<Page['locator']>> {
    await runCommand(page, 'Open OpenFOAM Editable Copy');
    const panel = page.locator('.openfoam-case-edit-widget');
    await expect(panel).toBeVisible({ timeout: 30_000 });
    return panel;
}

test.describe('openfoam editable copy', () => {
    test('copies, edits, restores, and leaves the imported source unchanged', async ({ page }) => {
        const fixture = writeFixture();
        const sourceBefore = fs.readFileSync(fixture.sourceControlDict);
        const errors = collectErrors(page);
        try {
            await page.setViewportSize({ width: 1280, height: 1000 });
            await page.goto('/');
            await waitForWorkbench(page);
            await warmQuickOpen(page);
            await openFileByQuickOpen(page, path.basename(fixture.projectFile));
            await expect(page.locator('.openfoam-widget.openfoam-dashboard')).toBeVisible({ timeout: 30_000 });

            const panel = await openEditablePanel(page);
            await expect(panel.getByText('Make editable copy')).toBeVisible();
            const destination = panel.getByLabel('Copy destination folder');
            await expect(destination).toHaveValue(/external-channel-copy$/);
            const destinationFolder = await destination.inputValue();
            await panel.getByRole('button', { name: 'Preview copy' }).click();
            await expect(panel.getByText('Copy preview')).toBeVisible({ timeout: 30_000 });
            await expect(panel.getByText('system/controlDict', { exact: true }).first()).toBeVisible();
            await panel.getByRole('button', { name: 'Create copy' }).click();
            await expect(panel.getByRole('heading', { name: 'Editable copy', exact: true })).toBeVisible({ timeout: 30_000 });
            await expect(panel.getByText('Current end time')).toBeVisible();
            await expect(panel.locator('.openfoam-case-edit-summary').filter({ hasText: 'Current end time' })).toContainText('1 s');

            const endTime = panel.getByLabel('New controlDict endTime');
            await endTime.fill('2.5');
            await panel.getByRole('button', { name: 'Preview change' }).click();
            const diff = panel.locator('.openfoam-case-edit-diff');
            await expect(diff).toBeVisible({ timeout: 30_000 });
            await expect(diff).toContainText('- endTime         1; // pilot value');
            await expect(diff).toContainText('+ endTime         2.5; // pilot value');
            await panel.getByRole('button', { name: 'Apply to copy' }).click();
            await expect(panel.locator('.openfoam-case-edit-applied').filter({ hasText: 'Previous value' })).toBeVisible({
                timeout: 30_000
            });
            await expect(panel.getByRole('heading', { name: 'Previous revision', exact: true })).toBeVisible();
            await expect(panel.locator('.openfoam-case-edit-summary').filter({ hasText: 'Current end time' })).toContainText('2.5 s');

            await panel.getByRole('button', { name: 'Restore previous value' }).click();
            await expect(panel.getByRole('button', { name: 'Confirm restore' })).toBeVisible({ timeout: 30_000 });
            await panel.getByRole('button', { name: 'Confirm restore' }).click();
            await expect(panel.locator('.openfoam-case-edit-summary').filter({ hasText: 'Current end time' })).toContainText('1 s', {
                timeout: 30_000
            });
            await expect(panel.getByRole('heading', { name: 'Previous revision', exact: true })).toHaveCount(0);

            expect(fs.readFileSync(fixture.sourceControlDict).equals(sourceBefore)).toBe(true);
            expect(fs.readFileSync(path.join(destinationFolder, 'case', 'system', 'controlDict'), 'utf8')).toContain('endTime         1;');
        } finally {
            fs.rmSync(fixture.root, { recursive: true, force: true });
            if (fs.existsSync(CASES_DIRECTORY) && fs.readdirSync(CASES_DIRECTORY).length === 0) {
                fs.rmdirSync(CASES_DIRECTORY);
            }
        }
        expect(errors.filter((error) => !error.includes('l10n') && !error.includes('localization bundles'))).toEqual([]);
    });
});
