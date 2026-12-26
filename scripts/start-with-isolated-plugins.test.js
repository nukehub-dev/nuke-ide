// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveStartPlan, stageLaunchPlugins } from './start-with-isolated-plugins.js';
import { REQUIRED_PLUGINS, verifyPluginDirectory } from './plugin-inventory.js';

function writePlugin(pluginsDir, id, options = {}) {
    const pluginDir = path.join(pluginsDir, id);
    const nested = options.nested ?? false;
    const manifestPath = nested ? path.join(pluginDir, 'extension', 'package.json') : path.join(pluginDir, 'package.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    const [publisher, ...rest] = id.split('.');
    /** @type {Record<string, any>} */
    const manifest = {
        publisher,
        name: rest.join('.'),
        version: '1.0.0',
        contributes: options.contributes ?? {}
    };
    if (typeof options.main === 'string') {
        manifest.main = options.main;
    }
    if (typeof options.browser === 'string') {
        manifest.browser = options.browser;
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

function writeBuiltins(pluginsDir) {
    writePlugin(pluginsDir, 'vscode.ipynb', {
        main: './extension.js',
        browser: './extension.web.js',
        files: ['extension.js', 'extension.web.js']
    });
    writePlugin(pluginsDir, 'vscode.python', { nested: true, main: './extension.js', files: ['extension.js'] });
    writePlugin(pluginsDir, 'vscode.builtin-notebook-renderers', {
        contributes: { notebookRenderer: [{ id: 'builtin', entrypoint: './renderer.js' }] },
        files: ['renderer.js']
    });
    writePlugin(pluginsDir, 'pkief.material-icon-theme');
    writePlugin(pluginsDir, 'eclipse-theia.builtin-extension-pack');
}

function createFakeRepo() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-start-plan-'));
    for (const app of ['browser', 'electron']) {
        const dir = path.join(root, 'applications', app);
        fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'package.json'), '{}');
        fs.writeFileSync(
            path.join(dir, 'lib', 'extension-set.json'),
            JSON.stringify({
                version: 1,
                included: ['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'],
                excluded: []
            })
        );
    }
    const repoPkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8'));
    fs.writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({
            theiaPlugins: repoPkg.theiaPlugins,
            theiaPluginsExcludeIds: repoPkg.theiaPluginsExcludeIds
        })
    );
    const plugins = path.join(root, 'plugins');
    fs.mkdirSync(plugins, { recursive: true });
    writeBuiltins(plugins);
    return { root, plugins };
}

function stagingDirs(root) {
    return fs.readdirSync(root).filter((name) => name.startsWith('.plugins-run-'));
}

describe('start-with-isolated-plugins', () => {
    it('validates application names, conflicting plugin sources and plan fields', () => {
        const { root } = createFakeRepo();
        try {
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: '' })).toThrow(/Usage/);
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'unknown' })).toThrow(/Unknown application/);
            expect(() =>
                resolveStartPlan({
                    repoRoot: root,
                    appDirName: 'browser',
                    passthroughArgs: ['--plugins=local-dir:/elsewhere'],
                    env: {}
                })
            ).toThrow(/duplicate plugin source/);
            expect(() =>
                resolveStartPlan({
                    repoRoot: root,
                    appDirName: 'browser',
                    env: { THEIA_DEFAULT_PLUGINS: 'local-dir:/elsewhere' }
                })
            ).toThrow(/conflicting plugin source/);
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { THEIA_PLUGINS: '/elsewhere' } })).toThrow(
                /conflicting plugin source/
            );

            const plan = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { CUSTOM_FLAG: '1' } });
            expect(Object.keys(plan).sort()).toEqual(['appDir', 'extensionSet', 'rootPackagePath', 'sharedPluginsDir']);
            expect(plan.appDir).toBe(path.join(root, 'applications', 'browser'));
            expect(plan.sharedPluginsDir).toBe(path.join(root, 'plugins'));
            expect(plan.rootPackagePath).toBe(path.join(root, 'package.json'));
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('always stages and verifies a fresh isolated per-launch plugin tree', () => {
        const { root } = createFakeRepo();
        const stagedDirs = [];
        const cleanupStaged = () => {
            for (const dir of stagedDirs.splice(0)) {
                fs.rmSync(dir, { recursive: true, force: true });
            }
        };
        try {
            const plan = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} });
            const first = stageLaunchPlugins(plan, root);
            stagedDirs.push(first.pluginsDir);
            const second = stageLaunchPlugins(plan, root);
            stagedDirs.push(second.pluginsDir);
            expect(first.staged).toBe(true);
            expect(second.staged).toBe(true);
            expect(first.pluginsDir).not.toBe(plan.sharedPluginsDir);
            expect(second.pluginsDir).not.toBe(plan.sharedPluginsDir);
            expect(first.pluginsDir).not.toBe(second.pluginsDir);
            expect(path.basename(first.pluginsDir)).toMatch(/^\.plugins-run-/);
            for (const staged of [first, second]) {
                const manifest = JSON.parse(fs.readFileSync(path.join(staged.pluginsDir, '.nuke-plugins.json'), 'utf-8'));
                expect(manifest.schema).toBe(1);
                expect(manifest.requiredIds).toEqual(REQUIRED_PLUGINS);
                expect(manifest.plugins).toEqual(expect.arrayContaining([...REQUIRED_PLUGINS, 'eclipse-theia.builtin-extension-pack']));
                expect(verifyPluginDirectory(staged.pluginsDir, plan.rootPackagePath).valid).toBe(true);
            }

            // Mutating the shared tree after launch does not affect an active
            // staged tree, and a later download cannot disturb it.
            const shared = path.join(root, 'plugins');
            fs.rmSync(path.join(shared, 'vscode.ipynb'), { recursive: true, force: true });
            expect(fs.existsSync(path.join(shared, 'vscode.ipynb'))).toBe(false);
            expect(fs.existsSync(path.join(first.pluginsDir, 'vscode.ipynb'))).toBe(true);
            expect(verifyPluginDirectory(first.pluginsDir, plan.rootPackagePath).valid).toBe(true);
            cleanupStaged();

            expect(() => stageLaunchPlugins(plan, root)).toThrow(/required plugin "vscode\.ipynb" is missing/);
            expect(() => stageLaunchPlugins(plan, root)).toThrow(/yarn download:plugins/);
            expect(stagingDirs(root)).toEqual([]);
        } finally {
            cleanupStaged();
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('fails closed when the shared plugin tree contains a symlinked plugin directory', () => {
        const { root, plugins } = createFakeRepo();
        try {
            const external = path.join(root, 'external-plugin');
            fs.mkdirSync(external, { recursive: true });
            fs.writeFileSync(
                path.join(external, 'package.json'),
                JSON.stringify({ publisher: 'example', name: 'linked', version: '1.0.0', contributes: {} })
            );
            fs.symlinkSync(external, path.join(plugins, 'example.linked'), 'dir');
            const plan = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} });
            expect(() => stageLaunchPlugins(plan, root)).toThrow(/Refusing to stage symlinked plugin directory/);
            expect(stagingDirs(root)).toEqual([]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }

        const symlinkedRootRepo = createFakeRepo();
        try {
            const movedPlugins = path.join(symlinkedRootRepo.root, 'moved-plugins');
            fs.renameSync(symlinkedRootRepo.plugins, movedPlugins);
            fs.symlinkSync(movedPlugins, symlinkedRootRepo.plugins, 'dir');
            const plan = resolveStartPlan({ repoRoot: symlinkedRootRepo.root, appDirName: 'browser', env: {} });
            expect(() => stageLaunchPlugins(plan, symlinkedRootRepo.root)).toThrow(/Refusing to stage symlinked plugin directory/);
            expect(stagingDirs(symlinkedRootRepo.root)).toEqual([]);
        } finally {
            fs.rmSync(symlinkedRootRepo.root, { recursive: true, force: true });
        }
    });

    it('validates the generated extension-set manifest before launch', () => {
        const { root } = createFakeRepo();
        try {
            const browserSet = path.join(root, 'applications', 'browser', 'lib', 'extension-set.json');
            const valid = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} });
            expect(valid.extensionSet.included).toContain('nuke-notebook');

            // Any valid catalog selection is accepted; there is no plugin
            // selection contract attached to the extension set.
            fs.writeFileSync(browserSet, JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials'], excluded: [] }));
            expect(resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} }).extensionSet.included).toEqual([
                'nuke-core',
                'nuke-essentials'
            ]);

            fs.writeFileSync(browserSet, JSON.stringify({ version: 1, included: ['nuke-core'], excluded: [] }));
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(
                /missing required extension "nuke-essentials"/
            );
            fs.writeFileSync(
                browserSet,
                JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials', 'nuke-ai'], excluded: ['nuke-ai'] })
            );
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(/both included and excluded/);
            fs.writeFileSync(
                browserSet,
                JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials', 'unknown-extension'], excluded: [] })
            );
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(
                /unknown extension "unknown-extension"/
            );
            fs.writeFileSync(browserSet, JSON.stringify({ included: ['nuke-core', 'nuke-essentials'] }));
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(
                /Unsupported extension-set manifest version/
            );
            fs.writeFileSync(browserSet, '{ bad json');
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(/Invalid extension-set manifest/);
            fs.rmSync(browserSet);
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(/Extension-set manifest is missing/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('fails when the shared plugins directory is missing with download guidance', () => {
        const { root, plugins } = createFakeRepo();
        try {
            fs.rmSync(plugins, { recursive: true, force: true });
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(
                /No downloaded plugins[\s\S]*yarn download:plugins/
            );
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
