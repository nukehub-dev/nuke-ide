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
import { checkProfileExtensionCompatibility } from './stage-electron-plugins.js';

const REQUIRED_PACKAGED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'];
const PROFILE_PROVIDERS = {
    legacy: ['ms-python.python', 'ms-toolsai.jupyter'],
    bridge: ['ms-toolsai.jupyter'],
    native: [],
    'native-with-python': ['ms-python.python'],
    minimal: []
};

function writePackagedPlugin(plugins, id) {
    const [publisher, ...rest] = id.split('.');
    const directory = path.join(plugins, id);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(
        path.join(directory, 'package.json'),
        JSON.stringify({ publisher, name: rest.join('.'), version: '1.0.0', contributes: {} })
    );
}

function packagedLayout(profile = 'native') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-plugin-runtime-'));
    const plugins = path.join(root, 'app', 'plugins');
    fs.mkdirSync(plugins, { recursive: true });
    const pluginIds = [...REQUIRED_PACKAGED_PLUGINS, ...(PROFILE_PROVIDERS[profile] || [])];
    for (const id of pluginIds) {
        writePackagedPlugin(plugins, id);
    }
    fs.writeFileSync(path.join(plugins, '.nuke-plugin-profile.json'), JSON.stringify({ schema: 1, profile, plugins: pluginIds }));
    return { root, plugins };
}

describe('electron-plugin-runtime', () => {
    it('uses the packaged profile manifest as authoritative and rejects mismatched overrides', () => {
        const { root, plugins } = packagedLayout('native');
        try {
            const runtime = resolvePackagedPluginRuntime({ resourcesPath: root, envProfile: '' });
            expect(runtime.profile).toBe('native');
            expect(runtime.pluginsDir).toBe(plugins);
            expect(runtime.defaultPlugins).toBe(`local-dir:${plugins}`);
            expect(resolvePackagedPluginRuntime({ resourcesPath: root, envProfile: ' NATIVE ' }).profile).toBe('native');
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root, envProfile: 'legacy' })).toThrow(/does not match/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('rejects a packaged plugin tree missing required plugins or disagreeing with its manifest list', () => {
        const { root, plugins } = packagedLayout('legacy');
        try {
            fs.rmSync(path.join(plugins, 'vscode.ipynb'), { recursive: true, force: true });
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root, envProfile: 'legacy' })).toThrow(
                /failed verification[\s\S]*required plugin "vscode\.ipynb" is missing/
            );
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }

        const extra = packagedLayout('native');
        try {
            writePackagedPlugin(extra.plugins, 'unexpected.extra');
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: extra.root })).toThrow(
                /plugin list does not match the packaged plugins/
            );
        } finally {
            fs.rmSync(extra.root, { recursive: true, force: true });
        }
    });

    it('fails closed when the packaged manifest is missing, malformed or unsupported', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-plugin-runtime-'));
        try {
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root })).toThrow(/manifest is missing/);
            const plugins = path.join(root, 'app', 'plugins');
            fs.mkdirSync(plugins, { recursive: true });
            fs.writeFileSync(path.join(plugins, '.nuke-plugin-profile.json'), '{ bad');
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root })).toThrow(/manifest is invalid/);
            fs.writeFileSync(path.join(plugins, '.nuke-plugin-profile.json'), JSON.stringify({ profile: 'mystery' }));
            expect(() => resolvePackagedPluginRuntime({ resourcesPath: root })).toThrow(/not supported/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('requires the Electron extension set to include a profile owner extensions before staging', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-electron-extension-set-'));
        try {
            fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
            fs.writeFileSync(path.join(root, 'lib', 'extension-set.json'), JSON.stringify({ included: ['nuke-core', 'nuke-essentials'] }));
            expect(() => checkProfileExtensionCompatibility('legacy', root)).not.toThrow();
            expect(() => checkProfileExtensionCompatibility('minimal', root)).not.toThrow();
            fs.writeFileSync(
                path.join(root, 'lib', 'extension-set.json'),
                JSON.stringify({
                    included: [
                        'nuke-core',
                        'nuke-essentials',
                        'nuke-ai',
                        'nuke-docs',
                        'nuke-fileinfo',
                        'nuke-notebook',
                        'nuke-python',
                        'nuke-sysmon',
                        'nuke-visualizer',
                        'openmc-studio',
                        'nuke-cad'
                    ]
                })
            );
            expect(() => checkProfileExtensionCompatibility('minimal', root)).toThrow(
                /minimal.*pruned extension set|additional extensions/
            );
            fs.writeFileSync(path.join(root, 'lib', 'extension-set.json'), JSON.stringify({ included: ['nuke-core', 'nuke-essentials'] }));
            expect(() => checkProfileExtensionCompatibility('bridge', root)).toThrow(/requires nuke-python/);
            expect(() => checkProfileExtensionCompatibility('native', root)).toThrow(/requires nuke-notebook, nuke-python/);
            fs.writeFileSync(
                path.join(root, 'lib', 'extension-set.json'),
                JSON.stringify({ included: ['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'] })
            );
            expect(() => checkProfileExtensionCompatibility('native', root)).not.toThrow();
            fs.rmSync(path.join(root, 'lib', 'extension-set.json'));
            expect(() => checkProfileExtensionCompatibility('native', root)).toThrow(/extension-set\.json.*missing/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('unpacks every packaged extension Python backend from node_modules', () => {
        const configPath = path.resolve(
            path.dirname(fileURLToPath(import.meta.url)),
            '..',
            'applications',
            'electron',
            'electron-builder.yml'
        );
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
    });

    it('configures packaged, staged dev and shared dev environments without double plugin sources', () => {
        const { root, plugins } = packagedLayout('minimal');
        try {
            const packagedEnv = { NUKE_PLUGIN_PROFILE: 'minimal' };
            expect(configureElectronPluginEnvironment({ isPackaged: true, resourcesPath: root, env: packagedEnv, argv: [] })).toMatchObject(
                { mode: 'packaged', profile: 'minimal' }
            );
            expect(packagedEnv.THEIA_DEFAULT_PLUGINS).toBe(`local-dir:${plugins}`);

            const stagedEnv = { NUKE_PLUGIN_PROFILE: ' Native ' };
            expect(
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env: stagedEnv,
                    argv: [],
                    devPluginsDir: root
                })
            ).toEqual({ mode: 'dev-staged', profile: 'native' });
            expect(stagedEnv.NUKE_PLUGIN_PROFILE).toBe('native');
            expect(stagedEnv.THEIA_DEFAULT_PLUGINS).toBeUndefined();

            const cliEnv = { NUKE_PLUGIN_PROFILE: 'native' };
            expect(
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env: cliEnv,
                    argv: ['--plugins=local-dir:/staged'],
                    devPluginsDir: root
                })
            ).toMatchObject({ mode: 'cli-plugins', profile: 'native' });
            expect(cliEnv.THEIA_DEFAULT_PLUGINS).toBeUndefined();

            const sharedEnv = {};
            expect(
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env: sharedEnv,
                    argv: [],
                    devPluginsDir: root
                })
            ).toEqual({ mode: 'dev-shared', pluginsDir: root });
            expect(sharedEnv.THEIA_DEFAULT_PLUGINS).toBe(`local-dir:${root}`);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
