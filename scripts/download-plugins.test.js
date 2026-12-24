// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildDownloadPackage, parseArgs, resolveDownloadPlan, runDownload } from './download-plugins.js';

const COMPATIBILITY_IDS = [
    'ms-python.python',
    'ms-python.debugpy',
    'ms-python.vscode-python-envs',
    'ms-toolsai.jupyter',
    'ms-toolsai.jupyter-keymap',
    'ms-toolsai.jupyter-renderers',
    'ms-toolsai.vscode-jupyter-cell-tags',
    'ms-toolsai.vscode-jupyter-slideshow'
];

describe('download-plugins wrapper', () => {
    it('parses profile and plan arguments', () => {
        expect(parseArgs([])).toEqual({ plan: false, help: false });
        expect(parseArgs(['--profile', 'native'])).toEqual({ plan: false, help: false, profile: 'native' });
        expect(parseArgs(['--profile=bridge', '--plan'])).toEqual({ plan: true, help: false, profile: 'bridge' });
        expect(parseArgs(['--help'])).toEqual({ plan: false, help: true });
        expect(() => parseArgs(['--profile'])).toThrow(/Missing value/);
        expect(() => parseArgs(['--unknown'])).toThrow(/Unknown argument/);
    });

    it('builds a profile-scoped temporary Theia package with pinned compatibility manifests', () => {
        const rootPackagePath = path.resolve(process.cwd(), 'package.json');
        const legacy = resolveDownloadPlan({ profileName: 'legacy', rootPackagePath });
        const native = resolveDownloadPlan({ profileName: 'native', rootPackagePath });
        const minimal = resolveDownloadPlan({ profileName: 'minimal', rootPackagePath });
        const legacyPackage = buildDownloadPackage(legacy);
        const nativePackage = buildDownloadPackage(native);

        expect(path.isAbsolute(legacyPackage.theiaPluginsDir)).toBe(true);
        expect(Object.keys(legacyPackage.theiaPlugins)).toEqual(expect.arrayContaining(COMPATIBILITY_IDS));
        expect(Object.keys(nativePackage.theiaPlugins)).toEqual(
            expect.arrayContaining(['eclipse-theia.builtin-extension-pack', 'pkief.material-icon-theme'])
        );
        expect(Object.keys(nativePackage.theiaPlugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))).toBe(
            false
        );
        expect(Object.keys(minimal.plugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))).toBe(false);
        for (const id of COMPATIBILITY_IDS) {
            expect(nativePackage.theiaPluginsExcludeIds).toContain(id);
            expect(minimal.excludeIds).toContain(id);
            expect(legacy.excludeIds).toContain(id);
        }
        expect(legacyPackage.theiaPluginsExcludeIds).toEqual(
            expect.arrayContaining(['ms-python.vscode-pylance', 'vscode.prompt', 'vscode.terminal-suggest'])
        );
    });

    it('runs Theia download without --ignore-errors from a temporary package and cleans up', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-script-'));
        try {
            const theiaBin = path.join(repoRoot, 'node_modules', '@theia', 'cli', 'bin', 'theia.js');
            fs.mkdirSync(path.dirname(theiaBin), { recursive: true });
            fs.writeFileSync(theiaBin, '// stub\n');
            const pluginRoot = path.join(repoRoot, 'download-root');
            fs.mkdirSync(pluginRoot, { recursive: true });
            const plan = resolveDownloadPlan({
                profileName: 'native',
                rootPackagePath: path.resolve(process.cwd(), 'package.json'),
                repoRoot: pluginRoot
            });
            let observed;
            const status = runDownload(plan, {
                repoRoot,
                run: (options) => {
                    const tempDir = options.cwd;
                    const tempPackage = JSON.parse(fs.readFileSync(path.join(tempDir, 'package.json'), 'utf-8'));
                    observed = {
                        args: options.args,
                        env: options.env,
                        tempDir,
                        tempPackage
                    };
                    expect(fs.existsSync(plan.pluginsDir)).toBe(true);
                    return 0;
                }
            });
            expect(status).toBe(0);
            expect(observed.args).not.toContain('--ignore-errors');
            expect(observed.args).toEqual([theiaBin, 'download:plugins', '--rate-limit=15', '--parallel=false']);
            expect(observed.env.NUKE_PLUGIN_PROFILE).toBeUndefined();
            expect(observed.tempPackage.theiaPluginsDir).toBe(plan.pluginsDir);
            expect(Object.keys(observed.tempPackage.theiaPlugins)).toEqual(
                expect.arrayContaining(['eclipse-theia.builtin-extension-pack', 'pkief.material-icon-theme'])
            );
            expect(Object.keys(observed.tempPackage.theiaPlugins).some((id) => id.startsWith('ms-python.'))).toBe(false);
            expect(observed.tempPackage.theiaPluginsExcludeIds).toEqual(expect.arrayContaining(COMPATIBILITY_IDS));
            expect(fs.existsSync(observed.tempDir)).toBe(false);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('fails with actionable guidance when Theia CLI is missing', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-missing-cli-'));
        try {
            const plan = resolveDownloadPlan({
                profileName: 'native',
                rootPackagePath: path.resolve(process.cwd(), 'package.json'),
                repoRoot
            });
            expect(() => runDownload(plan, { repoRoot })).toThrow(/Theia CLI is missing/);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });
});
