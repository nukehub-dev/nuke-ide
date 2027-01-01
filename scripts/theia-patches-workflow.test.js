// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const WORKFLOWS_WITH_SCRIPTLESS_INSTALL = [
    '.github/workflows/ci.yml',
    '.github/workflows/ui-smoke.yml',
    '.github/workflows/openmc-dev.yml'
];

describe('Theia dependency patch application', () => {
    it('applies tracked patches after every scriptless CI install and before compilation', () => {
        for (const relativePath of WORKFLOWS_WITH_SCRIPTLESS_INSTALL) {
            const workflow = fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf-8');
            const lines = workflow.split('\n');
            const installLines = lines
                .map((line, index) => ({ line, index }))
                .filter(({ line }) => /yarn install --frozen-lockfile --ignore-scripts/.test(line));
            expect(installLines.length, `${relativePath} scriptless install count`).toBeGreaterThan(0);
            for (const { index } of installLines) {
                const remaining = lines.slice(index + 1);
                const patchIndex = remaining.findIndex((line) => /yarn patch-package --error-on-fail/.test(line));
                const compileIndex = remaining.findIndex((line) => /npx lerna run build|theia build|vite build/.test(line));
                expect(patchIndex, `${relativePath} applies patch-package after install`).toBeGreaterThanOrEqual(0);
                expect(compileIndex === -1 || patchIndex < compileIndex, `${relativePath} applies patch-package before compilation`).toBe(
                    true
                );
            }
        }
    });

    it('keeps patch-package wired into postinstall and the tracked patches present', () => {
        const rootPackage = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8'));
        expect(rootPackage.scripts.postinstall).toContain('patch-package');
        expect(rootPackage.devDependencies['patch-package']).toBeTruthy();
        const browserPackage = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'applications/browser/package.json'), 'utf-8'));
        const theiaVersion = browserPackage.dependencies['@theia/core'];
        expect(typeof theiaVersion).toBe('string');
        for (const packageName of ['notebook', 'plugin-ext']) {
            const patch = `@theia+${packageName}+${theiaVersion}.patch`;
            const patchPath = path.resolve(process.cwd(), 'patches', patch);
            expect(fs.existsSync(patchPath), `${patch} exists`).toBe(true);
            expect(fs.readFileSync(patchPath, 'utf-8').length).toBeGreaterThan(0);
        }
    });
});
