// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    FORBIDDEN_PLUGIN_IDS,
    REQUIRED_PLUGINS,
    checkRuntimePlugins,
    computePinnedPluginInventory,
    downloadPluginsCommand,
    isForbiddenPluginId,
    readPluginInventoryManifest,
    resolveDownloadPlan,
    resolvePluginPlan,
    resolvePluginPlanFromRootPackage,
    stagePluginDirectory,
    validateExtensionSet,
    verifyPluginDirectory
} from './plugin-inventory.js';

const ROOT_PACKAGE_FIXTURE = {
    theiaPlugins: {
        'eclipse-theia.builtin-extension-pack': 'https://example.invalid/eclipse-theia.builtin-extension-pack-1.0.0.vsix',
        'pkief.material-icon-theme': 'https://example.invalid/PKief.material-icon-theme-1.0.0.vsix'
    },
    theiaPluginsExcludeIds: ['vscode.prompt', 'vscode.terminal-suggest']
};

const EXPECTED_EXCLUDE_IDS = [...ROOT_PACKAGE_FIXTURE.theiaPluginsExcludeIds, ...FORBIDDEN_PLUGIN_IDS];

function writeRootPackage(dir, packageJson = ROOT_PACKAGE_FIXTURE) {
    const rootPackagePath = path.join(dir, 'package.json');
    fs.writeFileSync(rootPackagePath, JSON.stringify(packageJson));
    return rootPackagePath;
}

function writePlugin(root, id, options = {}) {
    const pluginDir = path.join(root, options.directoryName ?? id);
    const nested = options.nested ?? false;
    const manifestPath = nested ? path.join(pluginDir, 'extension', 'package.json') : path.join(pluginDir, 'package.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    const [publisher, ...rest] = id.split('.');
    /** @type {Record<string, any>} */
    const manifest = {
        publisher,
        name: rest.join('.'),
        version: options.version ?? '1.0.0',
        contributes: options.contributes ?? {}
    };
    if (typeof options.main === 'string') {
        manifest.main = options.main;
    }
    if (typeof options.browser === 'string') {
        manifest.browser = options.browser;
    }
    if (Array.isArray(options.extensionPack)) {
        manifest.extensionPack = options.extensionPack;
    }
    if (Array.isArray(options.extensionDependencies)) {
        manifest.extensionDependencies = options.extensionDependencies;
    }
    if (options.manifest && typeof options.manifest === 'object') {
        Object.assign(manifest, options.manifest);
    }
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const manifestDir = path.dirname(manifestPath);
    for (const file of options.files ?? []) {
        const filePath = path.join(manifestDir, file);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, '// fixture\n');
    }
    return pluginDir;
}

function writeBuiltinPlugins(source) {
    writePlugin(source, 'vscode.ipynb', {
        main: './extension.js',
        browser: './extension.web.js',
        files: ['extension.js', 'extension.web.js']
    });
    writePlugin(source, 'vscode.python', {
        nested: true,
        main: './extension.js',
        files: ['extension.js']
    });
    writePlugin(source, 'vscode.builtin-notebook-renderers', {
        contributes: {
            notebookRenderer: [{ id: 'builtin', entrypoint: './renderer.js' }]
        },
        files: ['renderer.js']
    });
    writePlugin(source, 'pkief.material-icon-theme');
}

function createFixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-inventory-'));
    const rootPackagePath = writeRootPackage(dir);
    const source = path.join(dir, 'source');
    fs.mkdirSync(source, { recursive: true });
    writeBuiltinPlugins(source);
    writePlugin(source, 'eclipse-theia.builtin-extension-pack');
    return { dir, rootPackagePath, source };
}

describe('plugin inventory', () => {
    it('exports the required built-in plugin inventory', () => {
        expect(REQUIRED_PLUGINS).toEqual([
            'vscode.ipynb',
            'vscode.python',
            'vscode.builtin-notebook-renderers',
            'pkief.material-icon-theme'
        ]);
        expect(resolvePluginPlan).toBe(resolvePluginPlanFromRootPackage);
        expect(downloadPluginsCommand()).toBe('yarn download:plugins');
    });

    it('resolves the pinned plan from root package.json and the repository root package', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-plan-'));
        try {
            const rootPackagePath = writeRootPackage(dir);
            const plan = resolvePluginPlanFromRootPackage(rootPackagePath);
            expect(plan).toEqual({
                rootPackagePath,
                plugins: ROOT_PACKAGE_FIXTURE.theiaPlugins,
                excludeIds: EXPECTED_EXCLUDE_IDS,
                requiredIds: REQUIRED_PLUGINS
            });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }

        const realPlan = resolvePluginPlanFromRootPackage(path.resolve(process.cwd(), 'package.json'));
        expect(Object.keys(realPlan.plugins).sort()).toEqual(['eclipse-theia.builtin-extension-pack', 'pkief.material-icon-theme'].sort());
        expect(realPlan.excludeIds).toEqual(expect.arrayContaining(['vscode.prompt', 'vscode.terminal-suggest', ...FORBIDDEN_PLUGIN_IDS]));
        expect(realPlan.requiredIds).toEqual(REQUIRED_PLUGINS);
    });

    it('rejects invalid root package manifests', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-plan-invalid-'));
        try {
            const rootPackagePath = path.join(dir, 'package.json');
            const cases = [
                [{}, /no pinned theiaPlugins/],
                [{ theiaPlugins: {} }, /no pinned theiaPlugins/],
                [{ theiaPlugins: { 'example.helper': '' } }, /Plugin "example\.helper" has no pinned download URL/],
                [{ theiaPlugins: { 'example.helper': '   ' } }, /Plugin "example\.helper" has no pinned download URL/],
                [{ theiaPlugins: { 'example.helper': null } }, /Plugin "example\.helper" has no pinned download URL/],
                [
                    {
                        theiaPlugins: {
                            'example.helper': 'https://example.invalid/helper.vsix',
                            'EXAMPLE.HELPER': 'https://example.invalid/helper-2.vsix'
                        }
                    },
                    /pins duplicate plugin id/
                ],
                [
                    {
                        theiaPlugins: { 'ms-toolsai.jupyter': 'https://example.invalid/jupyter.vsix' }
                    },
                    /must not pin retired Microsoft provider "ms-toolsai\.jupyter"/
                ],
                [
                    {
                        theiaPlugins: { 'example.helper': 'https://example.invalid/helper.vsix' },
                        theiaPluginsExcludeIds: 'example.helper'
                    },
                    /Invalid package\.json theiaPluginsExcludeIds/
                ],
                [
                    {
                        theiaPlugins: { 'example.helper': 'https://example.invalid/helper.vsix' },
                        theiaPluginsExcludeIds: ['vscode.ipynb']
                    },
                    /must not exclude required built-in plugin "vscode\.ipynb"/
                ]
            ];
            for (const [manifest, matcher] of cases) {
                fs.writeFileSync(rootPackagePath, JSON.stringify(manifest));
                expect(() => resolvePluginPlanFromRootPackage(rootPackagePath), JSON.stringify(manifest)).toThrow(matcher);
            }
            fs.writeFileSync(rootPackagePath, '{ bad json');
            expect(() => resolvePluginPlanFromRootPackage(rootPackagePath)).toThrow(/Could not read root package\.json/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('computes the pinned inventory closure including required plugins and respecting exclusions', () => {
        const plan = {
            plugins: { 'eclipse-theia.builtin-extension-pack': 'https://example.invalid/pack.vsix' },
            excludeIds: ['example.excluded'],
            requiredIds: REQUIRED_PLUGINS
        };
        const manifestsById = new Map([
            [
                'eclipse-theia.builtin-extension-pack',
                {
                    extensionPack: [
                        'example.child',
                        'example.excluded',
                        'example.unlisted',
                        'ms-python.python',
                        'ms-toolsai.jupyter',
                        'MS-TOOLSAI.JUPYTER-RENDERERS'
                    ]
                }
            ],
            ['example.child', { extensionDependencies: ['example.leaf'] }],
            ['example.unlisted', { extensionDependencies: ['example.unlisted-leaf'] }],
            ['ms-toolsai.jupyter', { extensionDependencies: ['ms-toolsai.jupyter-keymap'] }]
        ]);
        const allowed = computePinnedPluginInventory(plan, manifestsById);
        expect(allowed.has('eclipse-theia.builtin-extension-pack')).toBe(true);
        expect(allowed.has('example.child')).toBe(true);
        expect(allowed.has('example.leaf')).toBe(true);
        expect(allowed.has('example.excluded')).toBe(false);
        for (const required of REQUIRED_PLUGINS) {
            expect(allowed.has(required.toLowerCase())).toBe(true);
        }
        expect(allowed.has('example.unlisted')).toBe(true);
        expect(allowed.has('example.unlisted-leaf')).toBe(true);
        expect(allowed.has('ms-python.python')).toBe(false);
        expect(allowed.has('ms-toolsai.jupyter')).toBe(false);
        expect(allowed.has('ms-toolsai.jupyter-renderers')).toBe(false);
        expect(isForbiddenPluginId('MS-TOOLSAI.JUPYTER-RENDERERS')).toBe(true);
        expect(isForbiddenPluginId('ms-python.vscode-python-envs')).toBe(true);
        expect(isForbiddenPluginId('vscode.python')).toBe(false);
    });

    it('stages and verifies all required built-in plugins with the dependency closure and manifest', () => {
        const { dir, rootPackagePath, source } = createFixture();
        try {
            writePlugin(source, 'eclipse-theia.builtin-extension-pack', { extensionPack: ['example.child'] });
            writePlugin(source, 'example.child', { extensionDependencies: ['example.leaf'] });
            writePlugin(source, 'example.leaf');
            const out = path.join(dir, 'staged');
            const manifest = stagePluginDirectory(rootPackagePath, source, out);
            const expectedIds = ['eclipse-theia.builtin-extension-pack', 'example.child', 'example.leaf', ...REQUIRED_PLUGINS].sort();
            expect(manifest).toEqual({
                schema: 1,
                plugins: expectedIds,
                excludeIds: EXPECTED_EXCLUDE_IDS,
                warnings: [],
                requiredIds: REQUIRED_PLUGINS
            });
            const onDisk = JSON.parse(fs.readFileSync(path.join(out, '.nuke-plugins.json'), 'utf-8'));
            expect(onDisk).toEqual(manifest);
            expect(readPluginInventoryManifest(out)).toEqual(manifest);
            const verification = verifyPluginDirectory(out, rootPackagePath);
            expect(verification.valid).toBe(true);
            expect(verification.errors).toEqual([]);
            expect(verification.warnings).toEqual([]);
            expect(verification.installedIds).toEqual(expectedIds);
            expect(fs.existsSync(path.join(out, 'vscode.python', 'extension', 'package.json'))).toBe(true);
            expect(verifyPluginDirectory(out).valid).toBe(true);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('fails verification when declared main, browser or renderer entrypoints are missing', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-entrypoints-'));
        try {
            const mainSource = path.join(dir, 'main-source');
            writeBuiltinPlugins(mainSource);
            writePlugin(mainSource, 'vscode.ipynb', { main: './dist/main.js' });
            const missingMain = verifyPluginDirectory(mainSource);
            expect(missingMain.valid).toBe(false);
            expect(missingMain.errors).toEqual(
                expect.arrayContaining([expect.stringContaining('plugin "vscode.ipynb" main entrypoint "./dist/main.js" is missing')])
            );

            const browserSource = path.join(dir, 'browser-source');
            writeBuiltinPlugins(browserSource);
            writePlugin(browserSource, 'vscode.ipynb', { browser: './dist/browser.js' });
            const missingBrowser = verifyPluginDirectory(browserSource);
            expect(missingBrowser.valid).toBe(false);
            expect(missingBrowser.errors).toEqual(
                expect.arrayContaining([expect.stringContaining('plugin "vscode.ipynb" browser entrypoint "./dist/browser.js" is missing')])
            );

            const rendererSource = path.join(dir, 'renderer-source');
            writeBuiltinPlugins(rendererSource);
            writePlugin(rendererSource, 'vscode.builtin-notebook-renderers', {
                contributes: { notebookRenderer: [{ id: 'builtin', entrypoint: './missing-renderer.js' }] }
            });
            const missingRenderer = verifyPluginDirectory(rendererSource);
            expect(missingRenderer.valid).toBe(false);
            expect(missingRenderer.errors).toEqual(
                expect.arrayContaining([
                    expect.stringContaining(
                        'plugin "vscode.builtin-notebook-renderers" renderer entrypoint "./missing-renderer.js" is missing'
                    )
                ])
            );

            writePlugin(rendererSource, 'vscode.builtin-notebook-renderers', {
                contributes: { notebookRenderer: [{ id: 'builtin', entrypoint: './renderer.js' }] },
                files: ['renderer.js']
            });
            expect(verifyPluginDirectory(rendererSource).valid).toBe(true);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects plugins outside the pinned inventory during staging and verification', () => {
        const { dir, rootPackagePath, source } = createFixture();
        try {
            writePlugin(source, 'example.unexpected');
            const out = path.join(dir, 'staged');
            let stagingError;
            try {
                stagePluginDirectory(rootPackagePath, source, out);
            } catch (error) {
                stagingError = error;
            }
            expect(stagingError).toBeInstanceOf(Error);
            expect(stagingError.message).toMatch(/Unexpected plugin "example\.unexpected" is outside the pinned plugin inventory\./);
            expect(stagingError.message).toContain('Remove stale or unpinned plugin directories and run "yarn download:plugins".');
            expect(fs.existsSync(out)).toBe(false);
            expect(fs.existsSync(path.join(out, '.nuke-plugins.json'))).toBe(false);

            fs.rmSync(path.join(source, 'example.unexpected'), { recursive: true, force: true });
            const manifest = stagePluginDirectory(rootPackagePath, source, out);
            expect(manifest.plugins).not.toContain('example.unexpected');

            writePlugin(out, 'example.unexpected');
            const verification = verifyPluginDirectory(out, rootPackagePath);
            expect(verification.valid).toBe(false);
            expect(
                verification.errors.some((error) =>
                    error.includes('plugin "example.unexpected" is deployed outside the pinned plugin inventory')
                )
            ).toBe(true);
            expect(verifyPluginDirectory(out).valid).toBe(true);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects duplicate plugin ids and fails closed on missing non-excluded dependencies', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-duplicates-'));
        try {
            const duplicateSource = path.join(dir, 'duplicate-source');
            writeBuiltinPlugins(duplicateSource);
            writePlugin(duplicateSource, 'vscode.ipynb', { directoryName: 'vscode-ipynb-copy' });
            const duplicate = verifyPluginDirectory(duplicateSource);
            expect(duplicate.valid).toBe(false);
            expect(duplicate.errors.some((error) => error.includes('duplicate plugin id "vscode.ipynb"'))).toBe(true);

            const rootPackagePath = writeRootPackage(dir);
            const source = path.join(dir, 'missing-dependency-source');
            writeBuiltinPlugins(source);
            writePlugin(source, 'eclipse-theia.builtin-extension-pack');
            writePlugin(source, 'vscode.ipynb', { extensionDependencies: ['missing.dep'] });
            const missing = verifyPluginDirectory(source, rootPackagePath);
            expect(missing.valid).toBe(false);
            expect(missing.errors).toEqual(
                expect.arrayContaining([
                    expect.stringContaining('plugin "vscode.ipynb" declares missing non-excluded dependency missing.dep')
                ])
            );
            const rejectedOut = path.join(dir, 'missing-dependency-staged');
            expect(() => stagePluginDirectory(rootPackagePath, source, rejectedOut)).toThrow(
                /missing non-excluded dependency missing\.dep/
            );
            expect(fs.existsSync(rejectedOut)).toBe(false);

            const excludedSource = path.join(dir, 'excluded-dependency-source');
            writeBuiltinPlugins(excludedSource);
            writePlugin(excludedSource, 'eclipse-theia.builtin-extension-pack');
            writePlugin(excludedSource, 'vscode.ipynb', { extensionDependencies: ['vscode.prompt'] });
            const out = path.join(dir, 'excluded-staged');
            const manifest = stagePluginDirectory(rootPackagePath, excludedSource, out);
            expect(manifest.warnings).toContain('plugin "vscode.ipynb" declares missing excluded dependency vscode.prompt');
            const verification = verifyPluginDirectory(out, rootPackagePath);
            expect(verification.valid).toBe(true);
            expect(verification.warnings).toContain('plugin "vscode.ipynb" declares missing excluded dependency vscode.prompt');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects retired Microsoft providers when deployed, referenced or staged', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-forbidden-'));
        try {
            const rootPackagePath = writeRootPackage(dir);
            const source = path.join(dir, 'source');
            fs.mkdirSync(source, { recursive: true });
            writeBuiltinPlugins(source);
            writePlugin(source, 'eclipse-theia.builtin-extension-pack');
            writePlugin(source, 'ms-toolsai.jupyter');
            writePlugin(source, 'MS-PYTHON.DEBUGPY');

            const deployed = verifyPluginDirectory(source, rootPackagePath);
            expect(deployed.valid).toBe(false);
            expect(deployed.errors).toEqual(
                expect.arrayContaining([
                    expect.stringContaining('forbidden retired Microsoft provider "ms-toolsai.jupyter" is deployed'),
                    expect.stringContaining('forbidden retired Microsoft provider "ms-python.debugpy" is deployed')
                ])
            );

            const out = path.join(dir, 'staged');
            const manifest = stagePluginDirectory(rootPackagePath, source, out);
            expect(manifest.plugins).not.toContain('ms-toolsai.jupyter');
            expect(manifest.plugins).not.toContain('ms-python.debugpy');
            expect(fs.existsSync(path.join(out, 'ms-toolsai.jupyter'))).toBe(false);
            expect(fs.existsSync(path.join(out, 'MS-PYTHON.DEBUGPY'))).toBe(false);

            writePlugin(source, 'eclipse-theia.builtin-extension-pack', {
                extensionPack: [...REQUIRED_PLUGINS, 'ms-toolsai.jupyter']
            });
            const rejectedOut = path.join(dir, 'staged-forbidden-ref');
            expect(() => stagePluginDirectory(rootPackagePath, source, rejectedOut)).toThrow(
                /references a forbidden retired Microsoft provider: ms-toolsai\.jupyter/
            );
            expect(fs.existsSync(rejectedOut)).toBe(false);
            expect(fs.existsSync(path.join(rejectedOut, '.nuke-plugins.json'))).toBe(false);

            const verifiedRef = verifyPluginDirectory(source, rootPackagePath);
            expect(verifiedRef.valid).toBe(false);
            expect(
                verifiedRef.errors.some((error) =>
                    error.includes(
                        'plugin "eclipse-theia.builtin-extension-pack" references a forbidden retired Microsoft provider: ms-toolsai.jupyter'
                    )
                )
            ).toBe(true);

            writePlugin(out, 'ms-toolsai.jupyter');
            expect(() => checkRuntimePlugins(out, { rootPackagePath })).toThrow(
                /forbidden retired Microsoft provider "ms-toolsai\.jupyter"/
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('preserves unrelated private project directories that contain package.json and notes', () => {
        const { dir, rootPackagePath, source } = createFixture();
        try {
            const privateProject = path.join(source, 'private-notes');
            fs.mkdirSync(privateProject, { recursive: true });
            fs.writeFileSync(
                path.join(privateProject, 'package.json'),
                JSON.stringify({ name: 'private-notes', private: true, version: '1.0.0', scripts: { test: 'echo notes' } })
            );
            fs.writeFileSync(path.join(privateProject, 'notes.md'), 'keep these notes\n');

            expect(verifyPluginDirectory(source, rootPackagePath).valid).toBe(true);
            const out = path.join(dir, 'staged-private-project');
            const manifest = stagePluginDirectory(rootPackagePath, source, out);
            expect(manifest.plugins).not.toContain('private-notes');
            expect(fs.existsSync(path.join(out, 'private-notes'))).toBe(false);
            expect(verifyPluginDirectory(out, rootPackagePath).valid).toBe(true);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('fails closed on manifestless or malformed plugin manifests', () => {
        const { dir, rootPackagePath, source } = createFixture();
        try {
            const manifestless = path.join(dir, 'manifestless');
            fs.mkdirSync(path.join(manifestless, 'vscode.ipynb'), { recursive: true });
            writePlugin(manifestless, 'vscode.python', { nested: true });
            writePlugin(manifestless, 'vscode.builtin-notebook-renderers');
            writePlugin(manifestless, 'pkief.material-icon-theme');
            const missing = verifyPluginDirectory(manifestless);
            expect(missing.valid).toBe(false);
            expect(missing.errors).toEqual(expect.arrayContaining([expect.stringContaining('required plugin "vscode.ipynb" is missing')]));

            const malformed = path.join(dir, 'malformed');
            writeBuiltinPlugins(malformed);
            fs.writeFileSync(path.join(malformed, 'vscode.ipynb', 'package.json'), '{ not json');
            expect(() => verifyPluginDirectory(malformed)).toThrow(/Invalid plugin manifest/);

            writePlugin(source, 'vscode.ipynb', { directoryName: 'vscode.ipynb' });
            fs.writeFileSync(path.join(source, 'vscode.ipynb', 'package.json'), '{ bad');
            const out = path.join(dir, 'staged');
            expect(() => stagePluginDirectory(rootPackagePath, source, out)).toThrow(/Invalid plugin manifest/);
            expect(fs.existsSync(out)).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects symlinked roots and content during verification and staging', () => {
        const { dir, rootPackagePath, source } = createFixture();
        try {
            const out = path.join(dir, 'staged');
            stagePluginDirectory(rootPackagePath, source, out);
            expect(verifyPluginDirectory(out, rootPackagePath).valid).toBe(true);

            const symlinkedRoot = path.join(dir, 'staged-link');
            fs.symlinkSync(out, symlinkedRoot, 'dir');
            expect(() => verifyPluginDirectory(symlinkedRoot)).toThrow(/Refusing to verify symlinked plugin directory/);

            const external = path.join(dir, 'external');
            writePlugin(external, 'example.external', { directoryName: 'plugin' });
            const externalPlugin = path.join(external, 'plugin');

            const linkedChild = path.join(out, 'example.linked');
            fs.symlinkSync(externalPlugin, linkedChild, 'dir');
            expect(() => verifyPluginDirectory(out)).toThrow(/Refusing to verify symlinked plugin directory/);
            fs.unlinkSync(linkedChild);

            const nestedLink = path.join(out, 'vscode.ipynb', 'linked-content');
            fs.symlinkSync(externalPlugin, nestedLink, 'dir');
            expect(() => verifyPluginDirectory(out)).toThrow(/Refusing to verify symlinked plugin content/);
            fs.unlinkSync(nestedLink);

            const sourceLink = path.join(dir, 'source-link');
            fs.symlinkSync(source, sourceLink, 'dir');
            expect(() => stagePluginDirectory(rootPackagePath, sourceLink, path.join(dir, 'staged-source-link'))).toThrow(
                /Refusing to stage symlinked plugin directory/
            );

            fs.symlinkSync(externalPlugin, path.join(source, 'example.linked'), 'dir');
            expect(() => stagePluginDirectory(rootPackagePath, source, path.join(dir, 'staged-child-link'))).toThrow(
                /Refusing to stage symlinked plugin directory/
            );
            fs.unlinkSync(path.join(source, 'example.linked'));

            fs.symlinkSync(externalPlugin, path.join(source, 'vscode.ipynb', 'linked-content'), 'dir');
            const nestedOut = path.join(dir, 'staged-nested-link');
            expect(() => stagePluginDirectory(rootPackagePath, source, nestedOut)).toThrow(/Refusing to stage symlinked plugin content/);
            expect(fs.existsSync(nestedOut)).toBe(false);
            expect(fs.existsSync(path.join(nestedOut, '.nuke-plugins.json'))).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('refuses missing directories, non-directories and unsafe staging targets', () => {
        const { dir, rootPackagePath, source } = createFixture();
        try {
            expect(() => verifyPluginDirectory(path.join(dir, 'missing'))).toThrow(/does not exist/);
            const filePath = path.join(dir, 'not-a-directory');
            fs.writeFileSync(filePath, 'file');
            expect(() => verifyPluginDirectory(filePath)).toThrow(/not a directory/);

            expect(() => stagePluginDirectory(rootPackagePath, source, source)).toThrow(
                /Refusing to stage plugins over the source plugin directory/
            );
            const inside = path.join(source, 'inside-target');
            expect(() => stagePluginDirectory(rootPackagePath, source, inside)).toThrow(
                /Refusing to stage plugins inside the source plugin directory/
            );
            expect(fs.existsSync(inside)).toBe(false);

            const symlinkOut = path.join(dir, 'symlink-out');
            const existingTarget = path.join(dir, 'existing-out');
            fs.mkdirSync(existingTarget, { recursive: true });
            fs.symlinkSync(existingTarget, symlinkOut, 'dir');
            expect(() => stagePluginDirectory(rootPackagePath, source, symlinkOut)).toThrow(/Refusing unsafe staging directory/);

            const appDir = path.join(dir, 'app');
            fs.mkdirSync(appDir, { recursive: true });
            const appRootPackage = path.join(appDir, 'package.json');
            fs.writeFileSync(appRootPackage, JSON.stringify(ROOT_PACKAGE_FIXTURE));
            const otherSource = path.join(dir, 'other-source');
            writeBuiltinPlugins(otherSource);
            expect(() => stagePluginDirectory(appRootPackage, otherSource, appDir)).toThrow(/Refusing unsafe staging directory/);
            expect(fs.existsSync(appRootPackage)).toBe(true);

            const nonEmpty = path.join(dir, 'non-empty-out');
            fs.mkdirSync(nonEmpty, { recursive: true });
            fs.writeFileSync(path.join(nonEmpty, 'keep.txt'), 'old');
            expect(() => stagePluginDirectory(rootPackagePath, source, nonEmpty)).toThrow(
                /non-empty directory without a plugin inventory manifest/
            );
            expect(fs.readFileSync(path.join(nonEmpty, 'keep.txt'), 'utf-8')).toBe('old');

            fs.writeFileSync(path.join(nonEmpty, '.nuke-plugins.json'), JSON.stringify({ schema: 1, plugins: [] }));
            const manifest = stagePluginDirectory(rootPackagePath, source, nonEmpty);
            expect(manifest.schema).toBe(1);
            expect(fs.existsSync(path.join(nonEmpty, 'keep.txt'))).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('reads and validates the plugin inventory manifest', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-manifest-'));
        try {
            expect(() => readPluginInventoryManifest(dir)).toThrow(/Plugin inventory manifest is missing/);
            const manifestPath = path.join(dir, '.nuke-plugins.json');
            fs.writeFileSync(manifestPath, '{ bad');
            expect(() => readPluginInventoryManifest(dir)).toThrow(/Invalid plugin inventory manifest/);
            fs.writeFileSync(manifestPath, JSON.stringify({ schema: 2, plugins: [] }));
            expect(() => readPluginInventoryManifest(dir)).toThrow(/Unsupported plugin inventory manifest schema "2"/);
            fs.writeFileSync(manifestPath, JSON.stringify({ schema: 1, plugins: [1, 2] }));
            expect(() => readPluginInventoryManifest(dir)).toThrow(/invalid plugin list/);
            fs.writeFileSync(manifestPath, JSON.stringify({ schema: 1, plugins: ['vscode.ipynb'], excludeIds: [42] }));
            expect(() => readPluginInventoryManifest(dir)).toThrow(/invalid excludeIds list/);
            fs.writeFileSync(manifestPath, JSON.stringify({ schema: 1, plugins: ['vscode.ipynb'] }));
            expect(readPluginInventoryManifest(dir)).toEqual({ schema: 1, plugins: ['vscode.ipynb'] });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('validates extension-set manifests without requiring a plugin selection', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-extension-set-'));
        try {
            const validMinimal = validateExtensionSet({
                version: 1,
                included: ['nuke-core', 'nuke-essentials'],
                excluded: []
            });
            expect(Object.keys(validMinimal).sort()).toEqual(['excluded', 'included', 'manifest']);
            expect(validMinimal.included).toEqual(['nuke-core', 'nuke-essentials']);
            expect(validMinimal.excluded).toEqual([]);

            const validFull = validateExtensionSet({
                version: 1,
                included: ['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'],
                excluded: ['nukelab-integration']
            });
            expect(validFull.included).toContain('nuke-notebook');

            const file = path.join(dir, 'extension-set.json');
            expect(() => validateExtensionSet(file)).toThrow(/Extension-set manifest is missing/);
            fs.writeFileSync(file, '{ bad json');
            expect(() => validateExtensionSet(file)).toThrow(/Invalid extension-set manifest/);
            fs.writeFileSync(file, JSON.stringify({ included: ['nuke-core', 'nuke-essentials'] }));
            expect(() => validateExtensionSet(file)).toThrow(/Unsupported extension-set manifest version/);
            fs.writeFileSync(file, JSON.stringify({ version: 1, included: ['nuke-core'], excluded: [] }));
            expect(() => validateExtensionSet(file)).toThrow(/missing required extension "nuke-essentials"/);
            fs.writeFileSync(
                file,
                JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials', 'nuke-ai'], excluded: ['nuke-ai'] })
            );
            expect(() => validateExtensionSet(file)).toThrow(/both included and excluded/);
            fs.writeFileSync(file, JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials', 'nuke-ai', 'nuke-ai'] }));
            expect(() => validateExtensionSet(file)).toThrow(/duplicate extensions/);
            fs.writeFileSync(file, JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials', 'unknown-extension'] }));
            expect(() => validateExtensionSet(file)).toThrow(/unknown extension "unknown-extension"/);
            fs.writeFileSync(file, JSON.stringify(validFull.manifest));
            expect(validateExtensionSet(file).included).toEqual(validFull.included);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('checks runtime plugins against the manifest, pinned inventory and extension set', () => {
        const { dir, rootPackagePath, source } = createFixture();
        try {
            const out = path.join(dir, 'staged');
            const manifest = stagePluginDirectory(rootPackagePath, source, out);
            const extensionSetPath = path.join(dir, 'extension-set.json');
            fs.writeFileSync(
                extensionSetPath,
                JSON.stringify({
                    version: 1,
                    included: ['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'],
                    excluded: []
                })
            );
            const result = checkRuntimePlugins(out, { rootPackagePath, extensionSetPath });
            expect(Object.keys(result).sort()).toEqual(['extensionSet', 'installedIds', 'manifest', 'warnings']);
            expect(result.manifest).toEqual(manifest);
            expect(result.installedIds).toEqual(manifest.plugins);
            expect(result.warnings).toEqual([]);
            expect(result.extensionSet.included).toContain('nuke-notebook');

            const withoutExtensionSet = checkRuntimePlugins(out, { rootPackagePath });
            expect(withoutExtensionSet.extensionSet).toBeUndefined();

            fs.rmSync(extensionSetPath);
            expect(() => checkRuntimePlugins(out, { rootPackagePath, extensionSetPath })).toThrow(/Extension-set manifest is missing/);

            const manifestPath = path.join(out, '.nuke-plugins.json');
            const tamperedManifest = { ...manifest, plugins: manifest.plugins.filter((id) => id !== 'vscode.python') };
            fs.writeFileSync(manifestPath, JSON.stringify(tamperedManifest));
            expect(() => checkRuntimePlugins(out, { rootPackagePath })).toThrow(/plugin list does not match the deployed plugins/);
            fs.writeFileSync(manifestPath, JSON.stringify(manifest));

            writePlugin(out, 'example.unexpected');
            expect(() => checkRuntimePlugins(out, { rootPackagePath })).toThrow(/outside the pinned plugin inventory/);

            expect(() => checkRuntimePlugins(path.join(dir, 'missing'))).toThrow(/Plugin inventory manifest is missing/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('resolves the pinned download plan without extra fields', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-plan-'));
        try {
            const packageJson = { ...ROOT_PACKAGE_FIXTURE, theiaPluginsDir: 'vendor-plugins' };
            const rootPackagePath = writeRootPackage(dir, packageJson);
            const plan = resolveDownloadPlan({ rootPackagePath, repoRoot: dir });
            expect(plan).toEqual({
                rootPackagePath,
                pluginsDir: path.join(dir, 'vendor-plugins'),
                theiaPluginsDir: 'vendor-plugins',
                plugins: ROOT_PACKAGE_FIXTURE.theiaPlugins,
                excludeIds: EXPECTED_EXCLUDE_IDS,
                requiredIds: REQUIRED_PLUGINS
            });
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
