// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
    configureElectronPluginEnvironment,
    resolvePackagedPluginRuntime
} from '../applications/electron/scripts/electron-plugin-runtime.js';
import { REQUIRED_PLUGINS } from './plugin-inventory.js';
import { checkExtensionSet } from './stage-electron-plugins.js';

const BUILTIN_IDS = [...REQUIRED_PLUGINS, 'eclipse-theia.builtin-extension-pack'];

function writePackagedPlugin(plugins, id, version = '1.0.0') {
    const [publisher, ...rest] = id.split('.');
    const directory = path.join(plugins, id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ publisher, name: rest.join('.'), version, contributes: {} }));
}

function writePluginLayout(plugins, extraIds = []) {
    fs.mkdirSync(plugins, { recursive: true });
    for (const id of [...BUILTIN_IDS, ...extraIds]) {
        writePackagedPlugin(plugins, id);
    }
    return [...BUILTIN_IDS, ...extraIds];
}

function packagedLayout() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-plugin-runtime-'));
    const plugins = path.join(root, 'app', 'plugins');
    const pluginIds = writePluginLayout(plugins);
    fs.writeFileSync(
        path.join(plugins, '.nuke-plugins.json'),
        JSON.stringify({ schema: 1, plugins: pluginIds, warnings: [], requiredIds: REQUIRED_PLUGINS })
    );
    return { root, plugins, pluginIds };
}

function sharedLayout(extraIds = []) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-shared-'));
    const plugins = path.join(root, 'plugins');
    writePluginLayout(plugins, extraIds);
    return { root, plugins };
}

describe('electron-plugin-runtime', () => {
    it('loads a verified packaged plugin inventory manifest and sets THEIA_DEFAULT_PLUGINS', () => {
        const { root, plugins } = packagedLayout();
        try {
            const runtime = resolvePackagedPluginRuntime({ resourcesPath: root });
            expect(runtime).toEqual({ mode: 'packaged', pluginsDir: plugins });
            const env = {};
            expect(configureElectronPluginEnvironment({ isPackaged: true, resourcesPath: root, env, argv: [] })).toEqual({
                mode: 'packaged',
                pluginsDir: plugins
            });
            expect(env.THEIA_DEFAULT_PLUGINS).toBe(`local-dir:${plugins}`);
            expect(Object.keys(env)).toEqual(['THEIA_DEFAULT_PLUGINS']);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('rejects a packaged plugin tree missing required plugins or disagreeing with its manifest list', () => {
        const missing = packagedLayout();
        try {
            fs.rmSync(path.join(missing.plugins, 'vscode.ipynb'), { recursive: true, force: true });
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: missing.root })).toThrow(
                /Packaged plugin inventory failed verification:[\s\S]*required plugin "vscode\.ipynb" is missing/
            );
        } finally {
            fs.rmSync(missing.root, { recursive: true, force: true });
        }

        const mismatch = packagedLayout();
        try {
            writePackagedPlugin(mismatch.plugins, 'unexpected.extra');
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: mismatch.root })).toThrow(
                /plugin list does not match the packaged plugins/
            );
        } finally {
            fs.rmSync(mismatch.root, { recursive: true, force: true });
        }

        const manifestMismatch = packagedLayout();
        try {
            const manifestPath = path.join(manifestMismatch.plugins, '.nuke-plugins.json');
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
            manifest.plugins = manifest.plugins.filter((id) => id !== 'vscode.python');
            fs.writeFileSync(manifestPath, JSON.stringify(manifest));
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: manifestMismatch.root })).toThrow(
                /plugin list does not match the packaged plugins/
            );
        } finally {
            fs.rmSync(manifestMismatch.root, { recursive: true, force: true });
        }
    });

    it('fails closed when the packaged inventory manifest is missing, malformed or unsupported', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-plugin-runtime-'));
        try {
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root })).toThrow(/Packaged plugin inventory manifest is missing/);
            const plugins = path.join(root, 'app', 'plugins');
            fs.mkdirSync(plugins, { recursive: true });
            const manifestPath = path.join(plugins, '.nuke-plugins.json');
            fs.writeFileSync(manifestPath, '{ bad');
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root })).toThrow(/Packaged plugin inventory manifest is invalid/);
            fs.writeFileSync(manifestPath, JSON.stringify({ schema: 2, plugins: [] }));
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root })).toThrow(
                /Packaged plugin inventory manifest is invalid[\s\S]*Unsupported plugin inventory manifest schema/
            );
            fs.writeFileSync(manifestPath, JSON.stringify({ schema: 1, plugins: [42] }));
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root })).toThrow(
                /Packaged plugin inventory manifest is invalid[\s\S]*invalid plugin list/
            );
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('respects existing default and CLI plugin sources without overriding them', () => {
        const existingEnv = { THEIA_DEFAULT_PLUGINS: 'local-dir:/elsewhere' };
        expect(configureElectronPluginEnvironment({ isPackaged: false, env: existingEnv, argv: [] })).toEqual({
            mode: 'existing-default'
        });
        expect(existingEnv).toEqual({ THEIA_DEFAULT_PLUGINS: 'local-dir:/elsewhere' });

        const cliEnv = {};
        expect(
            configureElectronPluginEnvironment({
                isPackaged: false,
                env: cliEnv,
                argv: ['--plugins=local-dir:/staged']
            })
        ).toEqual({ mode: 'cli-plugins' });
        expect(cliEnv).toEqual({});

        const bareCliEnv = {};
        expect(
            configureElectronPluginEnvironment({
                isPackaged: false,
                env: bareCliEnv,
                argv: ['--plugins', 'local-dir:/staged']
            })
        ).toEqual({ mode: 'cli-plugins' });
        expect(bareCliEnv).toEqual({});
    });

    it('selects a complete shared development plugin directory from bundled or dev paths', () => {
        const dev = sharedLayout();
        const bundled = sharedLayout();
        try {
            const bundledEnv = {};
            expect(
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env: bundledEnv,
                    argv: [],
                    bundledPluginsDir: bundled.plugins,
                    devPluginsDir: path.join(bundled.root, 'missing')
                })
            ).toEqual({ mode: 'dev-shared', pluginsDir: bundled.plugins });
            expect(bundledEnv).toEqual({ THEIA_DEFAULT_PLUGINS: `local-dir:${bundled.plugins}` });

            const devEnv = {};
            expect(
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env: devEnv,
                    argv: [],
                    bundledPluginsDir: path.join(dev.root, 'missing-bundled'),
                    devPluginsDir: dev.plugins
                })
            ).toEqual({ mode: 'dev-shared', pluginsDir: dev.plugins });
            expect(devEnv).toEqual({ THEIA_DEFAULT_PLUGINS: `local-dir:${dev.plugins}` });
        } finally {
            fs.rmSync(dev.root, { recursive: true, force: true });
            fs.rmSync(bundled.root, { recursive: true, force: true });
        }
    });

    it('fails closed on empty, partial or invalid shared development plugin directories', () => {
        const emptyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-shared-empty-'));
        try {
            const env = {};
            expect(() =>
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env,
                    argv: [],
                    devPluginsDir: emptyRoot
                })
            ).toThrow(
                /shared electron development plugin directory[\s\S]*complete verified plugin inventory[\s\S]*required plugin "vscode\.ipynb" is missing[\s\S]*yarn download:plugins[\s\S]*explicit staged/i
            );
            expect(env).toEqual({});
        } finally {
            fs.rmSync(emptyRoot, { recursive: true, force: true });
        }

        const partialRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-shared-partial-'));
        try {
            writePackagedPlugin(partialRoot, 'example.helper');
            fs.mkdirSync(path.join(partialRoot, 'example.empty'));
            const env = {};
            expect(() =>
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env,
                    argv: [],
                    devPluginsDir: partialRoot
                })
            ).toThrow(/required plugin "vscode\.ipynb" is missing/);
            expect(env).toEqual({});
        } finally {
            fs.rmSync(partialRoot, { recursive: true, force: true });
        }

        const symlinked = sharedLayout();
        const externalRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-shared-external-'));
        try {
            writePackagedPlugin(externalRoot, 'example.external');
            fs.symlinkSync(path.join(externalRoot, 'example.external'), path.join(symlinked.plugins, 'example.linked'), 'dir');
            const env = {};
            expect(() =>
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env,
                    argv: [],
                    devPluginsDir: symlinked.plugins
                })
            ).toThrow(/Refusing to verify symlinked plugin directory/);
            expect(env).toEqual({});
        } finally {
            fs.rmSync(externalRoot, { recursive: true, force: true });
            fs.rmSync(symlinked.root, { recursive: true, force: true });
        }
    });

    it('rejects shared development plugins outside the adjacent repository root inventory', () => {
        const { root, plugins } = sharedLayout();
        try {
            const repoPkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8'));
            fs.writeFileSync(
                path.join(root, 'package.json'),
                JSON.stringify({
                    theiaPlugins: repoPkg.theiaPlugins,
                    theiaPluginsExcludeIds: repoPkg.theiaPluginsExcludeIds
                })
            );
            const validEnv = {};
            expect(
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env: validEnv,
                    argv: [],
                    devPluginsDir: plugins
                })
            ).toEqual({ mode: 'dev-shared', pluginsDir: plugins });
            expect(validEnv.THEIA_DEFAULT_PLUGINS).toBe(`local-dir:${plugins}`);

            writePackagedPlugin(plugins, 'example.extra');
            const env = {};
            expect(() =>
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env,
                    argv: [],
                    devPluginsDir: plugins
                })
            ).toThrow(/outside the pinned plugin inventory/);
            expect(env).toEqual({});
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('validates the Electron extension-set manifest before packaging', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-extension-set-'));
        try {
            fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
            const manifestPath = path.join(root, 'lib', 'extension-set.json');
            const writeManifest = (manifest) => fs.writeFileSync(manifestPath, JSON.stringify(manifest));
            expect(() => checkExtensionSet(manifestPath, root)).toThrow(/extension-set\.json.*missing/);
            writeManifest({ version: 1, included: ['nuke-core', 'nuke-essentials'], excluded: [] });
            expect(checkExtensionSet(manifestPath, root).included).toEqual(['nuke-core', 'nuke-essentials']);
            writeManifest({
                version: 1,
                included: ['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'],
                excluded: []
            });
            expect(checkExtensionSet(manifestPath, root).included).toContain('nuke-notebook');
            expect(checkExtensionSet(undefined, root).included).toContain('nuke-core');
            writeManifest({ version: 1, included: ['nuke-core'], excluded: [] });
            expect(() => checkExtensionSet(manifestPath, root)).toThrow(/missing required extension "nuke-essentials"/);
            writeManifest({ included: ['nuke-core', 'nuke-essentials'] });
            expect(() => checkExtensionSet(manifestPath, root)).toThrow(/Unsupported extension-set manifest version/);
            fs.writeFileSync(manifestPath, '{ bad json');
            expect(() => checkExtensionSet(manifestPath, root)).toThrow(/Invalid extension-set manifest/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('wires app start scripts and packages the plugin inventory resources', () => {
        const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
        const electronPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'applications', 'electron', 'package.json'), 'utf-8'));
        const browserPkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'applications', 'browser', 'package.json'), 'utf-8'));
        expect(electronPkg.scripts.start).toBe('node ../../scripts/start-with-isolated-plugins.js electron');
        expect(browserPkg.scripts.start).toBe('node ../../scripts/start-with-isolated-plugins.js browser');

        const configPath = path.join(repoRoot, 'applications', 'electron', 'electron-builder.yml');
        const config = fs.readFileSync(configPath, 'utf-8');
        for (const packageName of [
            'nuke-cad',
            'festim-studio',
            'nuke-notebook',
            'nuke-python',
            'nuke-visualizer',
            'openfoam-studio',
            'openmc-studio'
        ]) {
            expect(config).toContain(`- 'node_modules/${packageName}/python/**/*'`);
        }
        expect(config).toContain("- 'node_modules/nuke-ai/skills/**/*'");
        expect(config).toContain('from: .plugins-staged');
        expect(config).toContain('to: app/plugins');
        expect(config).toContain("- '.nuke-plugins.json'");
        expect(config).toContain('- plugin-inventory.js');
        expect(config).toContain('- extension-catalog.js');
    });
});
