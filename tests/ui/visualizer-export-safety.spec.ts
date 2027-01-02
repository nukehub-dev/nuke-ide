import { expect, test, type Locator, type Page } from '@playwright/test';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { closeAllEditors, collectErrors, dismissNotifications, openFileByQuickOpen, waitForWorkbench, warmQuickOpen } from './helpers';

/**
 * Dataset export and persistent mesh-quality safety for the native viewer.
 *
 * Uses a disposable scratch folder inside the workspace so sibling files are
 * visible to Quick Open without ever touching committed fixtures.
 */

test.setTimeout(240_000);

const FIXTURES = path.join(process.cwd(), 'tests/ui/fixtures');

function severe(errors: readonly string[]): string[] {
    return errors.filter(
        (error) =>
            !error.includes('l10n') &&
            !error.includes('localization bundles') &&
            !error.includes('INVALID tab') &&
            !(
                error.includes('plugin-host ERROR') &&
                error.includes('DeprecationWarning') &&
                (error.includes('[DEP0205]') || error.includes('[DEP0040]'))
            )
    );
}

function makeScratch(): string {
    return fs.mkdtempSync(path.join(FIXTURES, 'visualizer-export-safety-'));
}

function copyFixture(scratch: string, name: string, targetName = name): string {
    const target = path.join(scratch, targetName);
    fs.copyFileSync(path.join(FIXTURES, name), target);
    return target;
}

function stagedDirectories(): string[] {
    return fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('nuke-visualizer-export-'));
}

async function openNative(page: Page, name: string): Promise<Locator> {
    await openFileByQuickOpen(page, name);
    const container = page.locator('.openmc-output-viewer-container:not(.wout-viewer)').last();
    await expect(container).toBeVisible({ timeout: 60_000 });
    await expect(container.locator('.openmc-output-viewer-viewarea canvas').first()).toBeVisible({ timeout: 60_000 });
    await expect(container.locator('.openmc-output-viewer-status.error')).toHaveCount(0);
    return container;
}

async function openExportMenu(page: Page, container: Locator) {
    const trigger = container.locator('.viewer-export-trigger');
    await trigger.click();
    const popover = container.locator('.viewer-export-popover');
    await expect(popover).toBeVisible({ timeout: 30_000 });
    return { trigger, popover };
}

test('dataset CSV/VTK downloads stage privately, preserve existing sibling files, and clean up owned temp dirs', async ({
    page
}, testInfo) => {
    const errors = collectErrors(page);
    const scratch = makeScratch();
    const beforeStaged = new Set(stagedDirectories());
    try {
        const uniqueName = 'export-safety-volume.vti';
        const source = copyFixture(scratch, 'volume-slice.vti', uniqueName);
        const sourceBefore = fs.readFileSync(source);
        const siblingCsv = path.join(scratch, `${uniqueName}.viewer-export.csv`);
        const siblingVtk = path.join(scratch, `${uniqueName}.viewer-export.vti`);
        const unrelated = path.join(scratch, 'keep-me.txt');
        const siblingCsvBytes = Buffer.from('example,quantity\nsaved,1\n', 'utf8');
        const siblingVtkBytes = Buffer.from('saved-vtk-bytes\n', 'utf8');
        fs.writeFileSync(siblingCsv, siblingCsvBytes);
        fs.writeFileSync(siblingVtk, siblingVtkBytes);
        fs.writeFileSync(unrelated, 'unrelated\n', 'utf8');

        await page.goto('/');
        await waitForWorkbench(page);
        await warmQuickOpen(page);
        const container = await openNative(page, uniqueName);

        const { trigger, popover } = await openExportMenu(page, container);
        await expect(trigger).toHaveAttribute('aria-label', 'Export screenshot or dataset');
        await expect(popover).toHaveAttribute('aria-label', 'Export screenshot or dataset');
        await expect(popover.locator('.viewer-export-data-csv')).toBeVisible();
        await expect(popover.locator('.viewer-export-data-vtk')).toBeVisible();

        // Start CSV, reopen immediately, and start VTK while CSV is in flight.
        const downloads: Array<import('@playwright/test').Download> = [];
        const onDownload = (download: import('@playwright/test').Download) => downloads.push(download);
        page.on('download', onDownload);
        await popover.locator('.viewer-export-data-csv').click();
        await expect(popover).toHaveCount(0);
        await trigger.click();
        await expect(popover).toBeVisible({ timeout: 30_000 });
        await popover.locator('.viewer-export-data-vtk').click();
        await expect.poll(() => downloads.length, { timeout: 60_000 }).toBe(2);
        page.off('download', onDownload);
        const byName = new Map(downloads.map((download) => [download.suggestedFilename(), download]));
        const csvDownload = byName.get(`${uniqueName}.export.csv`);
        const vtkDownload = byName.get(`${uniqueName}.export.vti`);
        expect(csvDownload, `downloads: ${[...byName.keys()].join(', ')}`).toBeTruthy();
        expect(vtkDownload, `downloads: ${[...byName.keys()].join(', ')}`).toBeTruthy();
        const csvPath = testInfo.outputPath(`${uniqueName}.export.csv`);
        const vtkPath = testInfo.outputPath(`${uniqueName}.export.vti`);
        await csvDownload.saveAs(csvPath);
        await vtkDownload.saveAs(vtkPath);

        const csvText = fs.readFileSync(csvPath, 'utf8');
        const csvLines = csvText.trim().split(/\r?\n/);
        expect(csvLines[0]).toContain('tuple');
        expect(csvLines[0]).toContain('flux');
        expect(csvLines[0]).toContain('std');
        expect(csvLines).toHaveLength(65);
        expect(csvText).not.toBe(siblingCsvBytes.toString('utf8'));

        const vtkText = fs.readFileSync(vtkPath, 'utf8');
        expect(vtkText).toContain('<VTKFile');
        expect(vtkText).toContain('ImageData');
        expect(vtkText).toContain('flux');
        expect(vtkText).toContain('std');

        expect(fs.readFileSync(siblingCsv)).toEqual(siblingCsvBytes);
        expect(fs.readFileSync(siblingVtk)).toEqual(siblingVtkBytes);
        expect(fs.readFileSync(unrelated, 'utf8')).toBe('unrelated\n');
        expect(fs.readFileSync(source)).toEqual(sourceBefore);
        expect(fs.readdirSync(scratch).sort()).toEqual(
            ['keep-me.txt', uniqueName, `${uniqueName}.viewer-export.csv`, `${uniqueName}.viewer-export.vti`].sort()
        );
        await expect.poll(() => stagedDirectories().filter((name) => !beforeStaged.has(name)).length, { timeout: 20_000 }).toBe(0);
        expect(severe(errors)).toEqual([]);
    } finally {
        fs.rmSync(scratch, { recursive: true, force: true });
        void closeAllEditors(page).catch(() => undefined);
    }
});

test('a failed dataset export preserves sibling files and cleans its owned staging directory', async ({ page }) => {
    const errors = collectErrors(page);
    const scratch = makeScratch();
    const beforeStaged = new Set(stagedDirectories());
    try {
        const source = path.join(scratch, 'no-arrays.vtp');
        fs.writeFileSync(
            source,
            [
                '<?xml version="1.0"?>',
                '<VTKFile type="PolyData" version="0.1" byte_order="LittleEndian">',
                '  <PolyData>',
                '    <Piece NumberOfPoints="3" NumberOfVerts="0" NumberOfLines="0" NumberOfStrips="0" NumberOfPolys="1">',
                '      <Points><DataArray type="Float32" NumberOfComponents="3" format="ascii">0 0 0 1 0 0 0 1 0</DataArray></Points>',
                '      <Polys><DataArray type="Int32" Name="connectivity" format="ascii">0 1 2</DataArray><DataArray type="Int32" Name="offsets" format="ascii">3</DataArray></Polys>',
                '      <PointData></PointData>',
                '      <CellData></CellData>',
                '    </Piece>',
                '  </PolyData>',
                '</VTKFile>',
                ''
            ].join('\n'),
            'utf8'
        );
        const sibling = path.join(scratch, 'no-arrays.vtp.viewer-export.csv');
        const siblingBytes = Buffer.from('do not delete\n', 'utf8');
        fs.writeFileSync(sibling, siblingBytes);
        const sourceBefore = fs.readFileSync(source);

        await page.goto('/');
        await waitForWorkbench(page);
        await warmQuickOpen(page);
        const container = await openNative(page, 'no-arrays.vtp');
        const { popover } = await openExportMenu(page, container);
        await expect(popover.locator('.viewer-export-data-csv')).toBeVisible();
        const downloadPromise = page.waitForEvent('download', { timeout: 4_000 }).catch(() => undefined);
        await popover.locator('.viewer-export-data-csv').click();
        const download = await downloadPromise;
        expect(download, 'a failed export must not download a partial file').toBeUndefined();

        await expect(page.locator('.theia-notifications-overlay')).toContainText(/no point or cell arrays/i, {
            timeout: 30_000
        });
        expect(fs.readFileSync(sibling)).toEqual(siblingBytes);
        expect(fs.readFileSync(source)).toEqual(sourceBefore);
        expect(fs.readdirSync(scratch).sort()).toEqual(['no-arrays.vtp', 'no-arrays.vtp.viewer-export.csv'].sort());
        await expect.poll(() => stagedDirectories().filter((name) => !beforeStaged.has(name)).length, { timeout: 20_000 }).toBe(0);
        expect(severe(errors)).toEqual([]);
    } finally {
        await closeAllEditors(page).catch(() => undefined);
        fs.rmSync(scratch, { recursive: true, force: true });
    }
});

test('mesh quality writes a unique new dataset and never overwrites an existing quality file', async ({ page }) => {
    const errors = collectErrors(page);
    const scratch = makeScratch();
    try {
        const uniqueName = 'export-safety-quality.vti';
        const source = copyFixture(scratch, 'volume-slice.vti', uniqueName);
        const legacyQuality = path.join(scratch, `${uniqueName}.quality.vtu`);
        const existingQuality = path.join(scratch, `${uniqueName}.quality.vti`);
        const legacyBytes = Buffer.from('existing legacy quality bytes\n', 'utf8');
        const existingBytes = Buffer.from('existing current quality bytes\n', 'utf8');
        fs.writeFileSync(legacyQuality, legacyBytes);
        fs.writeFileSync(existingQuality, existingBytes);
        const sourceBefore = fs.readFileSync(source);

        await page.goto('/');
        await waitForWorkbench(page);
        await warmQuickOpen(page);
        const container = await openNative(page, uniqueName);
        await dismissNotifications(page);
        await container.locator('.viewer-quality-trigger').click();
        const popover = container.locator('.viewer-quality-popover');
        await expect(popover).toBeVisible({ timeout: 30_000 });
        await popover.locator('.viewer-quality-select .nuke-select-trigger').click();
        await page.locator('.nuke-select-list .nuke-select-option', { hasText: 'Volume' }).click();
        await popover.locator('.viewer-quality-apply').click();

        const expectedNew = path.join(scratch, `${uniqueName}.quality-2.vti`);
        // The first headless base command on a cold backend may spend time
        // resolving the configured Python environment before writing.
        await expect.poll(() => fs.existsSync(expectedNew), { timeout: 90_000 }).toBe(true);
        expect(fs.readFileSync(legacyQuality)).toEqual(legacyBytes);
        expect(fs.readFileSync(existingQuality)).toEqual(existingBytes);
        expect(fs.readFileSync(source)).toEqual(sourceBefore);
        const newText = fs.readFileSync(expectedNew, 'utf8');
        expect(newText).toContain('<VTKFile');
        expect(newText).toContain('mesh_quality_volume');
        const newTab = page.locator('.lm-TabBar-tab', { hasText: `${uniqueName}.quality-2.vti` });
        await expect(newTab).toBeVisible({ timeout: 60_000 });
        expect(severe(errors)).toEqual([]);
    } finally {
        await closeAllEditors(page).catch(() => undefined);
        fs.rmSync(scratch, { recursive: true, force: true });
    }
});
