// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    DEFAULT_DOWNLOAD_PROFILE,
    DEFAULT_PROFILE,
    PROFILES,
    REQUIRED_PLUGINS,
    SUPPORTED_PROFILES,
    checkExistingCompatibilityPluginVersions,
    checkRuntimePluginProfile,
    loadCompatibilityPluginManifest,
    resolveDownloadPlan,
    resolvePluginProfile,
    resolvePluginProfileFromRootPackage,
    resolveProfileName,
    stagePluginDirectory,
    validateDeployedPlugins,
    validateProfileExtensionSet,
    verifyDownloadedCompatibilityPlugins,
    verifyPluginDirectory
} from './plugin-profiles.js';

const rootPackage = {
    theiaPlugins: {
        'eclipse-theia.builtin-extension-pack': 'https://example.invalid/builtin.vsix',
        'ms-python.python': 'https://example.invalid/python.vsix',
        'ms-toolsai.jupyter': 'https://example.invalid/jupyter.vsix',
        'pkief.material-icon-theme': 'https://example.invalid/icons.vsix'
    }
};

const PROVIDER_IDS = ['ms-python.python', 'ms-toolsai.jupyter'];

const EXPECTED_PROVIDERS = {
    legacy: ['ms-python.python', 'ms-toolsai.jupyter'],
    bridge: ['ms-toolsai.jupyter'],
    native: [],
    'native-with-python': ['ms-python.python'],
    minimal: []
};

function deployedPlugins(providerIds = []) {
    const base = REQUIRED_PLUGINS.map((id) => ({
        id,
        version: '1.0.0',
        packageJson: {
            publisher: id.split('.')[0],
            name: id.split('.').slice(1).join('.'),
            version: '1.0.0',
            contributes: {}
        },
        files: new Set()
    }));
    const providers = providerIds.map((id) => ({
        id,
        version: '1.0.0',
        packageJson: {
            publisher: id.split('.')[0],
            name: id.split('.').slice(1).join('.'),
            version: '1.0.0',
            contributes: {}
        },
        files: new Set()
    }));
    return [...base, ...providers];
}

const COMPATIBILITY_PINS = loadCompatibilityPluginManifest().plugins;

function writePlugin(source, id, extra = {}) {
    const pluginDir = path.join(source, id);
    fs.mkdirSync(pluginDir, { recursive: true });
    const [publisher, ...rest] = id.split('.');
    const version = extra.version ?? COMPATIBILITY_PINS[id]?.version ?? '1.0.0';
    fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ publisher, name: rest.join('.'), version, ...extra }));
}

function createPluginSource(root, providerIds) {
    const source = path.join(root, 'source');
    fs.mkdirSync(source, { recursive: true });
    for (const id of REQUIRED_PLUGINS) {
        writePlugin(source, id);
    }
    const compatibilityIds = providerIds ?? Object.keys(COMPATIBILITY_PINS);
    for (const id of compatibilityIds) {
        writePlugin(source, id);
    }
    return source;
}

describe('plugin profiles', () => {
    it('lists all proposed profiles with independent Microsoft plugin selection', () => {
        expect(resolvePluginProfile('legacy', rootPackage).excludeIds).toEqual([]);
        expect(resolvePluginProfile('bridge', rootPackage).excludeIds).toEqual(['ms-python.python']);
        expect(resolvePluginProfile('native', rootPackage).excludeIds).toEqual(['ms-python.python', 'ms-toolsai.jupyter']);
        expect(resolvePluginProfile('native-with-python', rootPackage).excludeIds).toEqual(['ms-toolsai.jupyter']);
        expect(resolvePluginProfile('minimal', rootPackage).nativeExtensions).toEqual([]);
        for (const [profile, providers] of Object.entries(EXPECTED_PROVIDERS)) {
            expect(resolvePluginProfile(profile, rootPackage).requiredProviderIds).toEqual(providers);
        }
    });

    it('includes profile-specific provider plugins in requiredIds', () => {
        for (const [profile, providers] of Object.entries(EXPECTED_PROVIDERS)) {
            const plan = resolvePluginProfile(profile, rootPackage);
            expect(plan.requiredIds).toEqual([...REQUIRED_PLUGINS, ...providers]);
            for (const provider of PROVIDER_IDS) {
                if (providers.includes(provider)) {
                    expect(plan.requiredIds).toContain(provider);
                } else {
                    expect(plan.requiredIds).not.toContain(provider);
                }
            }
        }
    });

    it('filters excluded plugins from the pinned manifest', () => {
        const native = resolvePluginProfile('native', rootPackage);
        expect(Object.keys(native.plugins)).not.toContain('ms-python.python');
        expect(Object.keys(native.plugins)).not.toContain('ms-toolsai.jupyter');
        expect(Object.keys(native.plugins)).toContain('eclipse-theia.builtin-extension-pack');
    });

    it('rejects unknown profiles and unpinned URLs', () => {
        expect(() => resolvePluginProfile('mystery', rootPackage)).toThrow(/Unknown plugin profile/);
        expect(() => resolvePluginProfile('legacy', { theiaPlugins: { 'ms-python.python': '' } })).toThrow(/no pinned/);
        expect(() => resolvePluginProfile('legacy', {})).toThrow(/no pinned theiaPlugins/);
        expect(() =>
            resolvePluginProfile('bridge', { theiaPlugins: { 'ms-python.python': 'https://example.invalid/python.vsix' } })
        ).toThrow(/requires provider plugin "ms-toolsai\.jupyter"/);
    });

    it('accepts a clean native plugin tree', () => {
        const result = validateDeployedPlugins('native', deployedPlugins());
        expect(result.valid).toBe(true);
        expect(result.errors).toEqual([]);
    });

    it('requires the profile-specific provider plugins in deployed trees', () => {
        const validCases = [
            ['legacy', PROVIDER_IDS],
            ['bridge', ['ms-toolsai.jupyter']],
            ['native', []],
            ['native-with-python', ['ms-python.python']],
            ['minimal', []]
        ];
        for (const [profile, providers] of validCases) {
            expect(validateDeployedPlugins(profile, deployedPlugins(providers)).valid, `${profile} valid`).toBe(true);
        }
        const missingCases = [
            ['legacy', ['ms-toolsai.jupyter'], 'ms-python.python'],
            ['legacy', ['ms-python.python'], 'ms-toolsai.jupyter'],
            ['bridge', [], 'ms-toolsai.jupyter'],
            ['native-with-python', [], 'ms-python.python']
        ];
        for (const [profile, providers, missing] of missingCases) {
            const result = validateDeployedPlugins(profile, deployedPlugins(providers));
            expect(result.valid, `${profile} missing ${missing}`).toBe(false);
            expect(
                result.errors.some(
                    (error) =>
                        error.includes(`required plugin "${missing}" is missing for profile "${profile}"`) &&
                        /required provider/.test(error)
                )
            ).toBe(true);
        }
    });

    it('fails closed when a forbidden plugin is deployed or referenced indirectly', () => {
        const withPython = [
            ...deployedPlugins(),
            ...deployedPlugins(['ms-python.python']).filter((plugin) => plugin.id === 'ms-python.python')
        ];
        expect(validateDeployedPlugins('native', withPython).errors.some((e) => /forbidden.*plugin/.test(e))).toBe(true);
        const indirect = deployedPlugins(['ms-toolsai.jupyter']).map((plugin) =>
            plugin.id === 'vscode.ipynb'
                ? {
                      ...plugin,
                      packageJson: {
                          ...plugin.packageJson,
                          extensionDependencies: ['ms-toolsai.jupyter']
                      }
                  }
                : plugin
        );
        expect(validateDeployedPlugins('native', indirect).errors.some((e) => e.includes('references a forbidden'))).toBe(true);
        expect(validateDeployedPlugins('bridge', indirect).valid).toBe(true);
    });

    it('fails closed when a required built-in or renderer entrypoint is missing', () => {
        const missing = deployedPlugins().filter((plugin) => plugin.id !== 'vscode.ipynb');
        expect(validateDeployedPlugins('native', missing).errors.some((e) => e.includes('vscode.ipynb'))).toBe(true);
        const brokenRenderer = deployedPlugins().map((plugin) =>
            plugin.id === 'vscode.builtin-notebook-renderers'
                ? {
                      ...plugin,
                      packageJson: {
                          ...plugin.packageJson,
                          contributes: {
                              notebookRenderer: [{ id: 'x', entrypoint: './renderer.js' }]
                          }
                      },
                      files: new Set()
                  }
                : plugin
        );
        expect(validateDeployedPlugins('native', brokenRenderer).errors.some((e) => e.includes('renderer entrypoint'))).toBe(true);
    });

    it('fails closed when a string browser entrypoint is missing and accepts present files', () => {
        const withProvider = deployedPlugins(PROVIDER_IDS).map((plugin) =>
            plugin.id === 'ms-toolsai.jupyter'
                ? {
                      ...plugin,
                      packageJson: {
                          ...plugin.packageJson,
                          main: './dist/extension.node.proxy.js',
                          browser: './dist/extension.web.bundle.js'
                      },
                      files: new Set()
                  }
                : plugin
        );
        const missing = validateDeployedPlugins('legacy', withProvider);
        expect(missing.valid).toBe(false);
        expect(missing.errors).toEqual(
            expect.arrayContaining([
                expect.stringContaining('plugin "ms-toolsai.jupyter" main entrypoint "./dist/extension.node.proxy.js" is missing'),
                expect.stringContaining('plugin "ms-toolsai.jupyter" browser entrypoint "./dist/extension.web.bundle.js" is missing')
            ])
        );
        const present = withProvider.map((plugin) =>
            plugin.id === 'ms-toolsai.jupyter'
                ? {
                      ...plugin,
                      files: new Set(['dist/extension.node.proxy.js', 'dist/extension.web.bundle.js'])
                  }
                : plugin
        );
        expect(validateDeployedPlugins('legacy', present).valid).toBe(true);
    });

    it('stages only allowed plugins and verifies the staged tree', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const source = path.join(dir, 'source');
            const out = path.join(dir, 'staged');
            const root = path.join(dir, 'package.json');
            fs.mkdirSync(source, { recursive: true });
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            for (const id of REQUIRED_PLUGINS) {
                writePlugin(source, id);
            }
            writePlugin(source, 'ms-python.python');
            writePlugin(source, 'ms-python.debugpy', { extensionDependencies: ['ms-python.python'] });
            writePlugin(source, 'ms-toolsai.jupyter');
            writePlugin(source, 'ms-toolsai.jupyter-renderers');
            const manifest = stagePluginDirectory('native', root, source, out);
            expect(manifest.profile).toBe('native');
            expect(manifest.requiredIds).toEqual(REQUIRED_PLUGINS);
            expect(manifest.plugins).not.toContain('ms-python.python');
            expect(manifest.plugins).not.toContain('ms-python.debugpy');
            expect(manifest.plugins).not.toContain('ms-toolsai.jupyter');
            expect(manifest.plugins).not.toContain('ms-toolsai.jupyter-renderers');
            expect(fs.existsSync(path.join(out, 'ms-python.python'))).toBe(false);
            expect(fs.existsSync(path.join(out, 'ms-python.debugpy'))).toBe(false);
            expect(verifyPluginDirectory('native', out).valid).toBe(true);
            // An allowed plugin still carrying an indirect dependency on a
            // forbidden Microsoft plugin fails closed instead of being staged.
            writePlugin(source, 'related.python-helper', { extensionDependencies: ['ms-python.python'] });
            expect(() => stagePluginDirectory('native', root, source, out)).toThrow(/forbidden Microsoft plugin/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('stages and verifies every profile when its required providers are present', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const source = createPluginSource(dir);
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            for (const [profile, providers] of Object.entries(EXPECTED_PROVIDERS)) {
                const out = path.join(dir, `staged-${profile}`);
                const manifest = stagePluginDirectory(profile, root, source, out);
                expect(manifest.profile).toBe(profile);
                expect(manifest.requiredIds).toEqual([...REQUIRED_PLUGINS, ...providers]);
                expect(manifest.plugins).toEqual(expect.arrayContaining([...REQUIRED_PLUGINS, ...providers]));
                for (const provider of PROVIDER_IDS) {
                    if (providers.includes(provider)) {
                        expect(manifest.plugins).toContain(provider);
                        expect(fs.existsSync(path.join(out, provider))).toBe(true);
                    } else {
                        expect(manifest.plugins).not.toContain(provider);
                        expect(fs.existsSync(path.join(out, provider))).toBe(false);
                    }
                }
                expect(verifyPluginDirectory(profile, out).valid).toBe(true);
            }
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects verifying a native staging directory as a profile that requires providers', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const source = createPluginSource(dir);
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            const nativeOut = path.join(dir, 'staged-native');
            stagePluginDirectory('native', root, source, nativeOut);
            expect(verifyPluginDirectory('native', nativeOut).valid).toBe(true);
            const mismatched = [
                ['legacy', ['ms-python.python', 'ms-toolsai.jupyter']],
                ['bridge', ['ms-toolsai.jupyter']],
                ['native-with-python', ['ms-python.python']]
            ];
            for (const [profile, missingProviders] of mismatched) {
                const result = verifyPluginDirectory(profile, nativeOut);
                expect(result.valid, `${profile} must reject the native tree`).toBe(false);
                for (const missing of missingProviders) {
                    expect(result.errors.some((error) => error.includes(missing) && error.includes(profile))).toBe(true);
                }
            }
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects symlinked plugin directories and nested symlinks during verification', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const source = createPluginSource(dir);
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            const out = path.join(dir, 'staged-native');
            stagePluginDirectory('native', root, source, out);
            expect(verifyPluginDirectory('native', out, root).valid).toBe(true);

            const symlinkedRoot = path.join(dir, 'staged-native-link');
            fs.symlinkSync(out, symlinkedRoot, 'dir');
            expect(() => verifyPluginDirectory('native', symlinkedRoot, root)).toThrow(/Refusing to verify symlinked plugin directory/);

            const externalParent = path.join(dir, 'external');
            writePlugin(externalParent, 'ms-python.python');
            const externalPlugin = path.join(externalParent, 'ms-python.python');

            const linkedProvider = path.join(out, 'ms-python.python');
            fs.symlinkSync(externalPlugin, linkedProvider, 'dir');
            expect(() => verifyPluginDirectory('native', out, root)).toThrow(/Refusing to verify symlinked plugin directory/);
            expect(() => checkRuntimePluginProfile(out, { envProfile: 'native', rootPackagePath: root })).toThrow(/symlink/i);
            fs.unlinkSync(linkedProvider);

            fs.symlinkSync(externalPlugin, path.join(out, 'vscode.ipynb', 'linked-provider'), 'dir');
            expect(() => verifyPluginDirectory('native', out, root)).toThrow(/Refusing to verify symlinked plugin content/);
            expect(() => checkRuntimePluginProfile(out, { envProfile: 'native', rootPackagePath: root })).toThrow(/symlink/i);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects symlinked plugin directories in source without creating a staged tree', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));

            const source = createPluginSource(path.join(dir, 'top-level'), []);
            const externalParent = path.join(dir, 'external');
            writePlugin(externalParent, 'ms-python.python');
            fs.symlinkSync(path.join(externalParent, 'ms-python.python'), path.join(source, 'ms-python.python'), 'dir');
            const out = path.join(dir, 'staged-top-level');
            expect(() => stagePluginDirectory('native', root, source, out)).toThrow(/Refusing to stage symlinked plugin directory/);
            expect(fs.existsSync(out)).toBe(false);
            expect(fs.existsSync(path.join(out, '.nuke-plugin-profile.json'))).toBe(false);

            const nestedSource = createPluginSource(path.join(dir, 'nested'), []);
            const nestedExternalParent = path.join(dir, 'nested-external');
            writePlugin(nestedExternalParent, 'ms-toolsai.jupyter');
            fs.symlinkSync(
                path.join(nestedExternalParent, 'ms-toolsai.jupyter'),
                path.join(nestedSource, 'vscode.ipynb', 'linked-provider'),
                'dir'
            );
            const nestedOut = path.join(dir, 'staged-nested');
            expect(() => stagePluginDirectory('native', root, nestedSource, nestedOut)).toThrow(
                /Refusing to stage symlinked plugin content/
            );
            expect(fs.existsSync(nestedOut)).toBe(false);
            expect(fs.existsSync(path.join(nestedOut, '.nuke-plugin-profile.json'))).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('fails staging without a success manifest when a source tree is missing a required provider', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            const legacySource = createPluginSource(path.join(dir, 'legacy-partial'), ['ms-toolsai.jupyter']);
            const legacyOut = path.join(dir, 'staged-legacy');
            let legacyError;
            try {
                stagePluginDirectory('legacy', root, legacySource, legacyOut);
            } catch (error) {
                legacyError = error;
            }
            expect(legacyError).toBeInstanceOf(Error);
            expect(
                (legacyError instanceof Error ? legacyError.message : '').includes('required plugin "ms-python.python" is missing')
            ).toBe(true);
            expect((legacyError instanceof Error ? legacyError.message : '').includes('(required provider)')).toBe(true);
            expect((legacyError instanceof Error ? legacyError.message : '').includes('yarn download:plugins')).toBe(true);
            expect(fs.existsSync(path.join(legacyOut, '.nuke-plugin-profile.json'))).toBe(false);
            expect(fs.existsSync(legacyOut)).toBe(false);

            const bridgeSource = createPluginSource(path.join(dir, 'bridge-partial'), ['ms-python.python']);
            const bridgeOut = path.join(dir, 'staged-bridge');
            expect(() => stagePluginDirectory('bridge', root, bridgeSource, bridgeOut)).toThrow(
                /required plugin "ms-toolsai\.jupyter" is missing for profile "bridge" \(required provider\)/
            );
            expect(fs.existsSync(path.join(bridgeOut, '.nuke-plugin-profile.json'))).toBe(false);
            expect(fs.existsSync(bridgeOut)).toBe(false);

            const nativeWithPythonSource = createPluginSource(path.join(dir, 'native-with-python-partial'), ['ms-toolsai.jupyter']);
            const nativeWithPythonOut = path.join(dir, 'staged-native-with-python');
            expect(() => stagePluginDirectory('native-with-python', root, nativeWithPythonSource, nativeWithPythonOut)).toThrow(
                /required plugin "ms-python\.python" is missing for profile "native-with-python" \(required provider\)/
            );
            expect(fs.existsSync(path.join(nativeWithPythonOut, '.nuke-plugin-profile.json'))).toBe(false);
            expect(fs.existsSync(nativeWithPythonOut)).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('supports unpacked VSIX extension/package.json layouts and checks declared dependencies', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const source = path.join(dir, 'source');
            const out = path.join(dir, 'staged');
            const root = path.join(dir, 'package.json');
            fs.mkdirSync(source, { recursive: true });
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            for (const id of REQUIRED_PLUGINS) {
                const [publisher, ...rest] = id.split('.');
                const pluginDir = path.join(source, id, 'extension');
                fs.mkdirSync(pluginDir, { recursive: true });
                fs.writeFileSync(
                    path.join(pluginDir, 'package.json'),
                    JSON.stringify({ publisher, name: rest.join('.'), version: '1.0.0' })
                );
            }
            const manifest = stagePluginDirectory('native', root, source, out);
            expect(manifest.plugins).toHaveLength(REQUIRED_PLUGINS.length);
            expect(fs.existsSync(path.join(out, 'vscode.ipynb', 'extension', 'package.json'))).toBe(true);
            const result = verifyPluginDirectory('native', out);
            expect(result.valid).toBe(true);
            expect(result.warnings).toEqual([]);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects unexpected plugins outside the pinned extension-pack inventory', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const source = createPluginSource(dir);
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            writePlugin(source, 'eclipse-theia.builtin-extension-pack', {
                extensionPack: [...REQUIRED_PLUGINS, 'vscode.child']
            });
            writePlugin(source, 'vscode.child');
            writePlugin(source, 'example.extra');
            const out = path.join(dir, 'staged');
            expect(() => stagePluginDirectory('legacy', root, source, out)).toThrow(
                /Unexpected plugin "example\.extra" is outside the pinned plugin inventory/
            );
            expect(fs.existsSync(out)).toBe(false);

            fs.rmSync(path.join(source, 'example.extra'), { recursive: true, force: true });
            const manifest = stagePluginDirectory('legacy', root, source, out);
            expect(manifest.plugins).toContain('vscode.child');
            expect(manifest.plugins).not.toContain('example.extra');

            // Verification with the root package also rejects extra deployed plugins.
            writePlugin(out, 'example.extra');
            const verification = verifyPluginDirectory('legacy', out, root);
            expect(verification.valid).toBe(false);
            expect(
                verification.errors.some((error) =>
                    error.includes('plugin "example.extra" is deployed outside the pinned plugin inventory')
                )
            ).toBe(true);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('checks the deployed runtime profile manifest against the runtime environment', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const source = createPluginSource(dir);
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            const out = path.join(dir, 'staged');
            stagePluginDirectory('legacy', root, source, out);

            const matched = checkRuntimePluginProfile(out, { envProfile: ' Legacy ', rootPackagePath: root });
            expect(matched.profile).toBe('legacy');
            expect(matched.installedIds).toContain('ms-python.python');
            expect(() => checkRuntimePluginProfile(out, { envProfile: undefined, rootPackagePath: root })).toThrow(
                /resolves to profile "native".*does not match the deployed plugin profile "legacy"/
            );
            expect(checkRuntimePluginProfile(out, { envProfile: 'legacy', rootPackagePath: root }).profile).toBe('legacy');
            expect(() => checkRuntimePluginProfile(out, { envProfile: 'native', rootPackagePath: root })).toThrow(
                /does not match the deployed plugin profile "legacy"/
            );
            expect(() => checkRuntimePluginProfile(out, { envProfile: '   ', rootPackagePath: root })).toThrow(
                /resolves to profile "native".*does not match the deployed plugin profile "legacy"/
            );
            expect(() => checkRuntimePluginProfile(out, { envProfile: 'bogus', rootPackagePath: root })).toThrow(/Unknown plugin profile/);

            const nativeOut = path.join(dir, 'staged-native');
            stagePluginDirectory('native', root, source, nativeOut);
            expect(checkRuntimePluginProfile(nativeOut, { envProfile: 'native', rootPackagePath: root }).profile).toBe('native');
            for (const emptyOverride of ['', '   ', undefined]) {
                expect(
                    checkRuntimePluginProfile(nativeOut, { envProfile: emptyOverride, rootPackagePath: root }).profile,
                    `empty runtime override ${JSON.stringify(emptyOverride)} resolves to the native default`
                ).toBe('native');
            }
            expect(() => checkRuntimePluginProfile(path.join(dir, 'missing'), { envProfile: 'legacy' })).toThrow(/manifest is missing/);

            writePlugin(out, 'example.extra');
            expect(() => checkRuntimePluginProfile(out, { envProfile: 'legacy', rootPackagePath: root })).toThrow(
                /outside the pinned plugin inventory/
            );
            fs.rmSync(path.join(out, 'example.extra'), { recursive: true, force: true });

            const manifestPath = path.join(out, '.nuke-plugin-profile.json');
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
            manifest.plugins = manifest.plugins.filter((/** @type {string} */ id) => id !== 'vscode.ipynb');
            fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
            expect(() => checkRuntimePluginProfile(out, { envProfile: 'legacy', rootPackagePath: root })).toThrow(
                /plugin list does not match the deployed plugins/
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('refuses unsafe staging targets', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const source = path.join(dir, 'source');
            fs.mkdirSync(source, { recursive: true });
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            expect(() => stagePluginDirectory('native', root, source, source)).toThrow(/Refusing to stage/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('keeps the declared profile registry aligned with supported profiles and required built-ins', () => {
        expect(SUPPORTED_PROFILES).toEqual(['legacy', 'bridge', 'native', 'native-with-python', 'minimal']);
        expect(Object.keys(PROFILES)).toEqual(SUPPORTED_PROFILES);
        expect(REQUIRED_PLUGINS).toEqual([
            'vscode.ipynb',
            'vscode.python',
            'vscode.builtin-notebook-renderers',
            'pkief.material-icon-theme'
        ]);
        for (const profile of SUPPORTED_PROFILES) {
            const plan = resolvePluginProfile(profile, rootPackage);
            expect(plan.name).toBe(profile);
            expect(plan.description.length).toBeGreaterThan(0);
            expect(plan.requiredIds).toEqual([...new Set([...REQUIRED_PLUGINS, ...plan.requiredProviderIds])]);
            expect(plan.requiredIds).toEqual(expect.arrayContaining(REQUIRED_PLUGINS));
            expect(plan.notebookExecution).toBe(PROFILES[profile].notebookExecution);
        }
    });

    it('applies excluded id prefixes while keeping each profile provider set exact', () => {
        const fullSuite = {
            theiaPlugins: {
                ...rootPackage.theiaPlugins,
                'ms-python.debugpy': 'https://example.invalid/debugpy.vsix',
                'ms-toolsai.jupyter-renderers': 'https://example.invalid/jupyter-renderers.vsix',
                'example.helper': 'https://example.invalid/helper.vsix'
            }
        };
        const suiteIds = ['ms-python.python', 'ms-python.debugpy', 'ms-toolsai.jupyter', 'ms-toolsai.jupyter-renderers'];
        const expectedKept = {
            legacy: suiteIds,
            bridge: ['ms-toolsai.jupyter', 'ms-toolsai.jupyter-renderers'],
            native: [],
            'native-with-python': ['ms-python.python', 'ms-python.debugpy'],
            minimal: []
        };
        for (const [profile, kept] of Object.entries(expectedKept)) {
            const plan = resolvePluginProfile(profile, fullSuite);
            const pinnedPlugins = Object.keys(plan.plugins);
            for (const id of suiteIds) {
                expect(pinnedPlugins.includes(id), `${profile} ${id}`).toBe(kept.includes(id));
            }
            expect(pinnedPlugins).toContain('example.helper');
        }
    });

    it('rejects missing, whitespace, or non-string pinned URLs on allowed plugins', () => {
        for (const badUrl of ['', '   ', null, 42]) {
            const incompatibleRoot = {
                theiaPlugins: {
                    ...rootPackage.theiaPlugins,
                    'example.helper': badUrl
                }
            };
            expect(() => resolvePluginProfile('native', incompatibleRoot)).toThrow(/Plugin "example\.helper" has no pinned download URL/);
        }
    });

    it('refuses profile definitions that exclude required built-ins or required providers', () => {
        const savedNative = PROFILES.native;
        const savedLegacy = PROFILES.legacy;
        try {
            PROFILES.native = { ...savedNative, excludeIds: ['vscode.ipynb'], excludePrefixes: [] };
            expect(() => resolvePluginProfile('native', rootPackage)).toThrow(/excludes required built-in plugin "vscode\.ipynb"/);
            PROFILES.legacy = { ...savedLegacy, excludeIds: ['ms-python.python'], excludePrefixes: ['ms-python.'] };
            expect(() => resolvePluginProfile('legacy', rootPackage)).toThrow(/excludes required provider plugin "ms-python\.python"/);
        } finally {
            PROFILES.native = savedNative;
            PROFILES.legacy = savedLegacy;
        }
    });

    it('fails closed on duplicate case aliases, forbidden prefix variants, and extension packs', () => {
        const plugin = (id, packageJson = {}) => {
            const [publisher, ...rest] = id.split('.');
            return {
                id,
                version: '1.0.0',
                packageJson: { publisher, name: rest.join('.'), version: '1.0.0', contributes: {}, ...packageJson },
                files: new Set()
            };
        };
        const duplicate = [...deployedPlugins(), plugin('VSCODE.IPYNB')];
        const duplicateResult = validateDeployedPlugins('native', duplicate);
        expect(duplicateResult.valid).toBe(false);
        expect(duplicateResult.errors.some((error) => error.includes('duplicate plugin id "vscode.ipynb"'))).toBe(true);

        const forbiddenAlias = [...deployedPlugins(), plugin('MS-PYTHON.DEBUGPY')];
        const forbiddenAliasResult = validateDeployedPlugins('native', forbiddenAlias);
        expect(forbiddenAliasResult.valid).toBe(false);
        expect(forbiddenAliasResult.errors.some((error) => error.includes('forbidden Microsoft plugin "ms-python.debugpy"'))).toBe(true);

        const forbiddenPack = deployedPlugins().map((entry) =>
            entry.id === 'vscode.ipynb' ? { ...entry, packageJson: { ...entry.packageJson, extensionPack: ['ms-toolsai.jupyter'] } } : entry
        );
        const packResult = validateDeployedPlugins('native', forbiddenPack);
        expect(packResult.valid).toBe(false);
        expect(packResult.errors.some((error) => error.includes('references a forbidden Microsoft plugin: ms-toolsai.jupyter'))).toBe(true);
    });

    it('verifies string browser entrypoints for retained provider and built-in plugins', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const tree = createPluginSource(dir);
            writePlugin(tree, 'ms-toolsai.jupyter', { browser: './dist/extension.web.bundle.js' });
            const missingJupyterBrowser = verifyPluginDirectory('legacy', tree);
            expect(missingJupyterBrowser.valid).toBe(false);
            expect(
                missingJupyterBrowser.errors.some((error) =>
                    error.includes('plugin "ms-toolsai.jupyter" browser entrypoint "./dist/extension.web.bundle.js" is missing')
                )
            ).toBe(true);
            const jupyterDist = path.join(tree, 'ms-toolsai.jupyter', 'dist');
            fs.mkdirSync(jupyterDist, { recursive: true });
            fs.writeFileSync(path.join(jupyterDist, 'extension.web.bundle.js'), '// fixture\n');
            expect(verifyPluginDirectory('legacy', tree).valid).toBe(true);

            writePlugin(tree, 'vscode.ipynb', {
                main: './dist/ipynbMain.node.js',
                browser: './dist/browser/ipynbMain.browser.js'
            });
            const missingIpynbBrowser = verifyPluginDirectory('legacy', tree);
            expect(missingIpynbBrowser.valid).toBe(false);
            expect(
                missingIpynbBrowser.errors.some((error) =>
                    error.includes('plugin "vscode.ipynb" browser entrypoint "./dist/browser/ipynbMain.browser.js" is missing')
                )
            ).toBe(true);
            fs.mkdirSync(path.join(tree, 'vscode.ipynb', 'dist', 'browser'), { recursive: true });
            fs.writeFileSync(path.join(tree, 'vscode.ipynb', 'dist', 'ipynbMain.node.js'), '// fixture\n');
            fs.writeFileSync(path.join(tree, 'vscode.ipynb', 'dist', 'browser', 'ipynbMain.browser.js'), '// fixture\n');
            expect(verifyPluginDirectory('legacy', tree).valid).toBe(true);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('fails closed on malformed or missing manifests and missing main entrypoints', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            expect(() => verifyPluginDirectory('native', path.join(dir, 'missing'))).toThrow(/does not exist/);

            const manifestless = path.join(dir, 'manifestless');
            for (const id of REQUIRED_PLUGINS) {
                if (id === 'vscode.ipynb') {
                    fs.mkdirSync(path.join(manifestless, id), { recursive: true });
                } else {
                    writePlugin(manifestless, id);
                }
            }
            const manifestlessResult = verifyPluginDirectory('native', manifestless);
            expect(manifestlessResult.valid).toBe(false);
            expect(manifestlessResult.errors).toEqual(
                expect.arrayContaining([expect.stringContaining('required plugin "vscode.ipynb" is missing')])
            );

            const malformed = path.join(dir, 'malformed');
            for (const id of REQUIRED_PLUGINS) {
                writePlugin(malformed, id);
            }
            fs.writeFileSync(path.join(malformed, 'vscode.ipynb', 'package.json'), '{ not json');
            expect(() => verifyPluginDirectory('native', malformed)).toThrow(/Invalid plugin manifest/);

            const missingMain = deployedPlugins().map((entry) =>
                entry.id === 'vscode.ipynb'
                    ? {
                          ...entry,
                          packageJson: { ...entry.packageJson, main: './out/win32.node' },
                          files: new Set(['extension.js'])
                      }
                    : entry
            );
            expect(validateDeployedPlugins('native', missingMain).errors).toEqual(
                expect.arrayContaining([expect.stringMatching(/main entrypoint "\.\/out\/win32\.node" is missing/)])
            );

            const source = createPluginSource(path.join(dir, 'stage'));
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            fs.writeFileSync(path.join(source, 'vscode.ipynb', 'package.json'), '{ bad');
            const out = path.join(dir, 'staged');
            fs.mkdirSync(out, { recursive: true });
            fs.writeFileSync(path.join(out, 'keep.txt'), 'old');
            expect(() => stagePluginDirectory('native', root, source, out)).toThrow(/non-empty directory without a profile manifest/);
            expect(fs.readFileSync(path.join(out, 'keep.txt'), 'utf-8')).toBe('old');
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('refuses staging over ancestors or inside the source, symlinked destinations and root package directory', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-plugin-profile-'));
        try {
            const inner = path.join(dir, 'inner');
            const source = createPluginSource(inner);
            const outsideRoot = path.join(dir, 'package-outside.json');
            fs.writeFileSync(outsideRoot, JSON.stringify(rootPackage));
            expect(() => stagePluginDirectory('native', outsideRoot, source, inner)).toThrow(
                /Refusing to stage plugins over the source plugin directory/
            );
            const inside = path.join(source, 'inside-target');
            fs.mkdirSync(inside, { recursive: true });
            fs.writeFileSync(path.join(inside, 'keep.txt'), 'source sentinel');
            expect(() => stagePluginDirectory('native', outsideRoot, source, inside)).toThrow(
                /Refusing to stage plugins inside the source plugin directory/
            );
            expect(fs.readFileSync(path.join(inside, 'keep.txt'), 'utf-8')).toBe('source sentinel');

            const parent = path.join(dir, 'parent');
            fs.mkdirSync(parent, { recursive: true });
            fs.symlinkSync(source, path.join(parent, 'link'), 'dir');
            expect(() => stagePluginDirectory('native', outsideRoot, source, path.join(parent, 'link', 'inside-target'))).toThrow(
                /Refusing to stage plugins inside the source plugin directory/
            );
            expect(fs.readFileSync(path.join(inside, 'keep.txt'), 'utf-8')).toBe('source sentinel');

            const symlinkOut = path.join(dir, 'symlink-out');
            const existingTarget = path.join(dir, 'existing-out');
            fs.mkdirSync(existingTarget, { recursive: true });
            fs.symlinkSync(existingTarget, symlinkOut, 'dir');
            expect(() => stagePluginDirectory('native', outsideRoot, source, symlinkOut)).toThrow(/Refusing unsafe staging directory/);
            expect(fs.existsSync(symlinkOut)).toBe(true);
            expect(fs.existsSync(existingTarget)).toBe(true);

            const appDir = path.join(dir, 'app');
            fs.mkdirSync(appDir, { recursive: true });
            const root = path.join(appDir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            const otherSource = createPluginSource(path.join(dir, 'other'));
            expect(() => stagePluginDirectory('native', root, otherSource, appDir)).toThrow(/Refusing unsafe staging directory/);
            expect(fs.existsSync(root)).toBe(true);
            expect(fs.existsSync(path.join(appDir, '.nuke-plugin-profile.json'))).toBe(false);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

const COMPATIBILITY_PROVIDER_IDS = [
    'ms-python.debugpy',
    'ms-python.python',
    'ms-python.vscode-python-envs',
    'ms-toolsai.jupyter',
    'ms-toolsai.jupyter-keymap',
    'ms-toolsai.jupyter-renderers',
    'ms-toolsai.vscode-jupyter-cell-tags',
    'ms-toolsai.vscode-jupyter-slideshow'
];

const COMPATIBILITY_VERSIONS = {
    'ms-python.python': '2026.2.0',
    'ms-python.debugpy': '2026.6.0',
    'ms-python.vscode-python-envs': '1.46.0',
    'ms-toolsai.jupyter': '2025.9.1',
    'ms-toolsai.jupyter-keymap': '1.1.2',
    'ms-toolsai.jupyter-renderers': '1.3.0',
    'ms-toolsai.vscode-jupyter-cell-tags': '0.1.9',
    'ms-toolsai.vscode-jupyter-slideshow': '0.1.6'
};

function writeManifestVersion(dir, id, version) {
    const pluginDir = path.join(dir, id);
    fs.mkdirSync(pluginDir, { recursive: true });
    const [publisher, ...rest] = id.split('.');
    fs.writeFileSync(path.join(pluginDir, 'package.json'), JSON.stringify({ publisher, name: rest.join('.'), version, contributes: {} }));
}

describe('pinned compatibility plugin manifest', () => {
    it('pins all eight Microsoft provider IDs with exact versions and URLs', () => {
        const manifest = loadCompatibilityPluginManifest();
        expect(Object.keys(manifest.plugins).sort()).toEqual([...COMPATIBILITY_PROVIDER_IDS].sort());
        for (const [id, pin] of Object.entries(manifest.plugins)) {
            expect(pin.version).toBe(COMPATIBILITY_VERSIONS[id]);
            expect(pin.url).toMatch(/^https:\/\/open-vsx\.org\/api\//);
            expect(pin.url).toContain(pin.version);
            expect(pin.url.endsWith('.vsix')).toBe(true);
        }
        expect(manifest.excludedExtensionIds).toEqual(expect.arrayContaining(['ms-python.vscode-pylance']));
    });

    it('defaults downloads to native built-ins and keeps explicit legacy rollback pins', () => {
        const rootPackagePath = path.resolve(process.cwd(), 'package.json');
        const legacy = resolveDownloadPlan({ profileName: 'legacy', rootPackagePath });
        const bridgePlan = resolveDownloadPlan({ profileName: ' bridge ', rootPackagePath });
        const nativeWithPython = resolveDownloadPlan({ profileName: 'NATIVE-WITH-PYTHON', rootPackagePath });
        const native = resolveDownloadPlan({ profileName: 'native', rootPackagePath });
        const minimal = resolveDownloadPlan({ profileName: 'minimal', rootPackagePath });
        const defaultPlan = resolveDownloadPlan({ profileName: undefined, rootPackagePath });
        const envDefaultPlan = resolveDownloadPlan({ envProfile: undefined, rootPackagePath });
        const emptyDefaultPlan = resolveDownloadPlan({ profileName: '   ', rootPackagePath });

        for (const plan of [legacy, bridgePlan, nativeWithPython, native, minimal, defaultPlan, envDefaultPlan, emptyDefaultPlan]) {
            expect(Object.keys(plan.plugins)).toEqual(
                expect.arrayContaining(['eclipse-theia.builtin-extension-pack', 'pkief.material-icon-theme'])
            );
            for (const id of COMPATIBILITY_PROVIDER_IDS) {
                expect(plan.excludeIds).toContain(id);
            }
            expect(plan.excludeIds).toEqual(
                expect.arrayContaining(['ms-python.vscode-pylance', 'vscode.prompt', 'vscode.terminal-suggest'])
            );
        }

        expect(Object.keys(legacy.plugins)).toEqual(expect.arrayContaining(COMPATIBILITY_PROVIDER_IDS));
        expect(Object.keys(legacy.compatibilityPins).sort()).toEqual([...COMPATIBILITY_PROVIDER_IDS].sort());
        expect(legacy.forbiddenIds).toEqual([]);
        expect(legacy.forbiddenPrefixes).toEqual([]);
        expect(Object.keys(bridgePlan.plugins).filter((id) => id.startsWith('ms-python.'))).toEqual([]);
        expect(Object.keys(bridgePlan.plugins).filter((id) => id.startsWith('ms-toolsai.'))).toEqual(
            COMPATIBILITY_PROVIDER_IDS.filter((id) => id.startsWith('ms-toolsai.'))
        );
        expect(bridgePlan.forbiddenPrefixes).toEqual(['ms-python.']);
        expect(
            Object.keys(nativeWithPython.plugins)
                .filter((id) => id.startsWith('ms-python.'))
                .sort()
        ).toEqual(COMPATIBILITY_PROVIDER_IDS.filter((id) => id.startsWith('ms-python.')).sort());
        expect(Object.keys(nativeWithPython.plugins).filter((id) => id.startsWith('ms-toolsai.'))).toEqual([]);
        expect(nativeWithPython.forbiddenPrefixes).toEqual(['ms-toolsai.']);
        for (const plan of [native, minimal, defaultPlan, envDefaultPlan, emptyDefaultPlan]) {
            expect(plan.profile).toBe(plan === minimal ? 'minimal' : 'native');
            expect(Object.keys(plan.plugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))).toBe(false);
            expect(plan.compatibilityPins).toEqual({});
            expect(plan.forbiddenIds).toEqual(['ms-python.python', 'ms-toolsai.jupyter']);
            expect(plan.forbiddenPrefixes).toEqual(['ms-python.', 'ms-toolsai.']);
            expect(plan.requiredIds).toEqual(
                expect.arrayContaining(['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'])
            );
        }
        expect(resolveProfileName(undefined)).toBe('native');
        expect(DEFAULT_PROFILE).toBe('native');
        expect(DEFAULT_DOWNLOAD_PROFILE).toBe('native');
        expect(() => resolveDownloadPlan({ profileName: 'mystery', rootPackagePath })).toThrow(
            /Unknown plugin profile "mystery"\. Known profiles: legacy, bridge, native, native-with-python, minimal/
        );
    });

    it('fails closed when existing or downloaded compatibility versions disagree with the pins', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-compat-versions-'));
        try {
            const rootPackagePath = path.resolve(process.cwd(), 'package.json');
            const plan = resolveDownloadPlan({ profileName: 'legacy', rootPackagePath, repoRoot: dir });
            expect(plan.pluginsDir).toBe(path.join(dir, 'plugins'));
            writeManifestVersion(plan.pluginsDir, 'ms-python.python', '2026.2.0');
            writeManifestVersion(plan.pluginsDir, 'ms-python.debugpy', '2025.1.0');
            expect(() => checkExistingCompatibilityPluginVersions(plan)).toThrow(/ms-python\.debugpy.*2025\.1\.0.*expected "2026\.6\.0"/);
            writeManifestVersion(plan.pluginsDir, 'ms-python.debugpy', '2026.6.0');
            expect(() => checkExistingCompatibilityPluginVersions(plan)).not.toThrow();
            expect(() => verifyDownloadedCompatibilityPlugins(plan)).toThrow(/Pinned compatibility plugin .* is missing/);
            for (const id of COMPATIBILITY_PROVIDER_IDS) {
                writeManifestVersion(plan.pluginsDir, id, COMPATIBILITY_VERSIONS[id]);
            }
            expect(verifyDownloadedCompatibilityPlugins(plan).sort()).toEqual([...COMPATIBILITY_PROVIDER_IDS].sort());
            writeManifestVersion(plan.pluginsDir, 'ms-toolsai.jupyter', '2024.1.0');
            expect(() => verifyDownloadedCompatibilityPlugins(plan)).toThrow(/ms-toolsai\.jupyter.*2024\.1\.0.*expected "2025\.9\.1"/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('resolves profiles from root package + compatibility manifest without floating providers', () => {
        const rootPackagePath = path.resolve(process.cwd(), 'package.json');
        const legacy = resolvePluginProfileFromRootPackage('legacy', rootPackagePath);
        expect(Object.keys(legacy.plugins)).toEqual(expect.arrayContaining(COMPATIBILITY_PROVIDER_IDS));
        const native = resolvePluginProfileFromRootPackage('native', rootPackagePath);
        expect(Object.keys(native.plugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))).toBe(false);
        expect(native.requiredExtensions).toEqual(['nuke-notebook', 'nuke-python']);
        expect(resolvePluginProfileFromRootPackage('minimal', rootPackagePath).minimal).toBe(true);
    });

    it('enforces pinned compatibility versions and completeness across verify, stage and runtime', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-compat-enforce-'));
        try {
            const root = path.join(dir, 'package.json');
            fs.writeFileSync(root, JSON.stringify(rootPackage));
            const source = createPluginSource(dir);
            const out = path.join(dir, 'staged-legacy');
            expect(stagePluginDirectory('legacy', root, source, out).profile).toBe('legacy');
            expect(verifyPluginDirectory('legacy', out, root).valid).toBe(true);
            expect(checkRuntimePluginProfile(out, { envProfile: 'legacy', rootPackagePath: root }).profile).toBe('legacy');

            // Wrong compatibility provider version: launch/verify, staging and runtime must all reject.
            writePlugin(source, 'ms-python.python', { version: '2025.1.0' });
            expect(verifyPluginDirectory('legacy', source, root).errors).toEqual(
                expect.arrayContaining([expect.stringMatching(/ms-python\.python.*version "2025\.1\.0".*expected "2026\.2\.0"/)])
            );
            expect(() => stagePluginDirectory('legacy', root, source, path.join(dir, 'staged-stale'))).toThrow(
                /ms-python\.python.*version "2025\.1\.0".*expected "2026\.2\.0"/
            );
            const staleStaged = path.join(dir, 'staged-legacy');
            writePlugin(staleStaged, 'ms-python.python', { version: '2025.1.0' });
            expect(() => checkRuntimePluginProfile(staleStaged, { envProfile: 'legacy', rootPackagePath: root })).toThrow(
                /ms-python\.python.*version "2025\.1\.0".*expected "2026\.2\.0"/
            );
            writePlugin(staleStaged, 'ms-python.python', { version: COMPATIBILITY_VERSIONS['ms-python.python'] });
            expect(checkRuntimePluginProfile(staleStaged, { envProfile: 'legacy', rootPackagePath: root }).profile).toBe('legacy');

            // Missing transitive compatibility provider: launch/verify, staging and runtime must all reject.
            writePlugin(source, 'ms-python.python', { version: COMPATIBILITY_VERSIONS['ms-python.python'] });
            fs.rmSync(path.join(source, 'ms-python.debugpy'), { recursive: true, force: true });
            expect(verifyPluginDirectory('legacy', source, root).errors).toEqual(
                expect.arrayContaining([expect.stringMatching(/ms-python\.debugpy.*is missing for profile "legacy"/)])
            );
            expect(() => stagePluginDirectory('legacy', root, source, path.join(dir, 'staged-missing'))).toThrow(
                /ms-python\.debugpy.*is missing for profile "legacy"/
            );
            fs.rmSync(path.join(staleStaged, 'ms-python.debugpy'), { recursive: true, force: true });
            expect(() => checkRuntimePluginProfile(staleStaged, { envProfile: 'legacy', rootPackagePath: root })).toThrow(
                /ms-python\.debugpy.*is missing for profile "legacy"/
            );
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('rejects malformed compatibility manifests', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-compat-manifest-'));
        try {
            const bad = path.join(dir, 'bad.json');
            fs.writeFileSync(bad, JSON.stringify({ schema: 1, plugins: { 'ms-python.python': { version: '1', url: 'not-a-url' } } }));
            expect(() => loadCompatibilityPluginManifest(bad)).toThrow(/no pinned \.vsix/);
            fs.writeFileSync(
                bad,
                JSON.stringify({ schema: 1, plugins: { 'ms-python.python': { version: '1', url: 'https://x/y/2.vsix' } } })
            );
            expect(() => loadCompatibilityPluginManifest(bad)).toThrow(/does not include the pinned version/);
            fs.writeFileSync(bad, JSON.stringify({ schema: 2, plugins: {} }));
            expect(() => loadCompatibilityPluginManifest(bad)).toThrow(/schema must be 1/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});

describe('profile extension-set manifest validation', () => {
    function manifest(included, excluded = []) {
        return { version: 1, included, excluded };
    }

    it('accepts each profile with its required extension set and rejects mismatches', () => {
        expect(validateProfileExtensionSet('legacy', manifest(['nuke-core', 'nuke-essentials'])).profile).toBe('legacy');
        expect(validateProfileExtensionSet('legacy', manifest(['nuke-core', 'nuke-essentials', 'nuke-ai'])).profile).toBe('legacy');
        for (const profile of ['bridge', 'native', 'native-with-python']) {
            expect(
                validateProfileExtensionSet(profile, manifest(['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'])).profile
            ).toBe(profile);
        }
        expect(() => validateProfileExtensionSet('bridge', manifest(['nuke-core', 'nuke-essentials']))).toThrow(/requires nuke-python/);
        expect(() => validateProfileExtensionSet('native', manifest(['nuke-core', 'nuke-essentials', 'nuke-python']))).toThrow(
            /requires nuke-notebook/
        );
        expect(() =>
            validateProfileExtensionSet('native-with-python', manifest(['nuke-core', 'nuke-essentials', 'nuke-notebook']))
        ).toThrow(/requires nuke-python/);
        expect(validateProfileExtensionSet('minimal', manifest(['nuke-core', 'nuke-essentials'])).profile).toBe('minimal');
        expect(() => validateProfileExtensionSet('minimal', manifest(['nuke-core', 'nuke-essentials', 'nuke-notebook']))).toThrow(
            /pruned extension set/
        );
        expect(() => validateProfileExtensionSet('mystery', manifest(['nuke-core', 'nuke-essentials']))).toThrow(/Unknown plugin profile/);
    });

    it('fails closed on missing, malformed, incomplete and overlapping manifests', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-extension-set-'));
        try {
            const file = path.join(dir, 'extension-set.json');
            expect(() => validateProfileExtensionSet('legacy', file)).toThrow(/Extension-set manifest is missing/);
            fs.writeFileSync(file, '{ bad json');
            expect(() => validateProfileExtensionSet('legacy', file)).toThrow(/Invalid extension-set manifest/);
            fs.writeFileSync(file, JSON.stringify({ included: ['nuke-core', 'nuke-essentials'] }));
            expect(() => validateProfileExtensionSet('legacy', file)).toThrow(/Unsupported extension-set manifest version/);
            fs.writeFileSync(file, JSON.stringify(manifest(['nuke-core'])));
            expect(() => validateProfileExtensionSet('legacy', file)).toThrow(/missing required extension "nuke-essentials"/);
            fs.writeFileSync(file, JSON.stringify(manifest(['nuke-core', 'nuke-essentials', 'nuke-ai'], ['nuke-ai'])));
            expect(() => validateProfileExtensionSet('legacy', file)).toThrow(/both included and excluded/);
            fs.writeFileSync(file, JSON.stringify(manifest(['nuke-core', 'nuke-essentials', 'nuke-ai', 'nuke-ai'])));
            expect(() => validateProfileExtensionSet('legacy', file)).toThrow(/duplicate extensions/);
            fs.writeFileSync(file, JSON.stringify(manifest(['nuke-core', 'nuke-essentials', 'unknown-extension'])));
            expect(() => validateProfileExtensionSet('legacy', file)).toThrow(/unknown extension "unknown-extension"/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });

    it('checks extension-set compatibility from check-runtime when supplied', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-check-runtime-extension-set-'));
        try {
            const { source, root } = (() => {
                const source = createPluginSource(dir);
                const root = path.join(dir, 'package.json');
                fs.writeFileSync(root, JSON.stringify(rootPackage));
                return { source, root };
            })();
            const out = path.join(dir, 'staged-native');
            stagePluginDirectory('native', root, source, out);
            const extensionSet = path.join(dir, 'extension-set.json');
            fs.writeFileSync(extensionSet, JSON.stringify(manifest(['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'])));
            const result = checkRuntimePluginProfile(out, {
                envProfile: 'native',
                rootPackagePath: root,
                extensionSetPath: extensionSet
            });
            expect(result.profile).toBe('native');
            expect(result.extensionSet.included).toContain('nuke-notebook');
            fs.writeFileSync(extensionSet, JSON.stringify(manifest(['nuke-core', 'nuke-essentials'])));
            expect(() =>
                checkRuntimePluginProfile(out, { envProfile: 'native', rootPackagePath: root, extensionSetPath: extensionSet })
            ).toThrow(/requires nuke-notebook/);
            fs.rmSync(extensionSet);
            expect(() =>
                checkRuntimePluginProfile(out, { envProfile: 'native', rootPackagePath: root, extensionSetPath: extensionSet })
            ).toThrow(/Extension-set manifest is missing/);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    });
});
