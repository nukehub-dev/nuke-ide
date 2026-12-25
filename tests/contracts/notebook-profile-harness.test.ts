import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    NUKE_PLUGIN_PROFILES as CORE_PLUGIN_PROFILES,
    isNativeNotebookExecutionProfile,
    isNukePythonActionOwnerProfile
} from '../../extensions/nuke-core/src/common/nuke-plugin-profile';
import {
    BoundedLogBuffer,
    NATIVE_SMOKE_CELL_IDS,
    NATIVE_SMOKE_NOTEBOOK,
    NUKE_PLUGIN_PROFILES as HARNESS_PLUGIN_PROFILES,
    NATIVE_TWO_TARGET_CELL_IDS,
    NATIVE_TWO_TARGET_NOTEBOOK,
    NOTEBOOK_TARGET_MARKER_MODULE,
    NotebookHarnessPrerequisiteError,
    assertNotebookBundleReady,
    assertNotebookProfileName,
    assertPluginSourceDirectory,
    assertProfilePlugins,
    buildBackendArgs,
    buildBackendEnv,
    cleanupIsolatedLayout,
    cleanupManagedPythonTargetRoot,
    copyManagedNotebookPythonVenv,
    createIsolatedLayout,
    createTwoNotebookPythonTargets,
    describePythonTarget,
    filterPageErrors,
    findRepoRoot,
    formatServerUrl,
    inspectNotebookPythonVenv,
    inspectPluginIdentities,
    isKnownBaselinePageError,
    isPathInside,
    linkWorkspacePythonVenv,
    notebookOutputText,
    preflightNotebookProfile,
    readNotebookFile,
    resolveContainedPath,
    resolveNotebookTargetSitePackages,
    scanNotebookServerErrors,
    selectTargetRowIndex,
    stageProfilePlugins,
    validateServerPort,
    writeNativeSmokeNotebook,
    writeNativeTwoTargetNotebook,
    writeNotebook,
    writeNotebookTargetMarker,
    writeWorkspacePythonSettings,
    writeWorkspaceSettings
} from '../ui/notebook-profile-launcher';

const repoRoot = path.resolve(__dirname, '..', '..');
const requireFromRoot = createRequire(path.join(repoRoot, 'package.json'));
const pluginProfiles = requireFromRoot(path.join(repoRoot, 'scripts/plugin-profiles.js')) as {
    SUPPORTED_PROFILES: string[];
    REQUIRED_PLUGINS: string[];
    resolvePluginProfileFromRootPackage(
        profileName: string,
        rootPackagePath: string
    ): {
        name: string;
        description: string;
        notebookExecution: boolean;
        nativeExtensions?: string[];
        plugins: Record<string, string>;
        excludeIds: string[];
        forbiddenIds: string[];
        forbiddenPrefixes: string[];
        requiredIds: string[];
        requiredProviderIds: string[];
        requiredExtensions: string[];
        minimal: boolean;
    };
};
const extensionSelection = requireFromRoot(path.join(repoRoot, 'scripts/with-extension-set.js')) as {
    REQUIRED: string[];
    OPTIONAL: Record<string, string[]>;
    DEFAULT_EXCLUDED: string[];
    computeExclusion(availableOptional: string[], env: NodeJS.ProcessEnv): { excluded: string[]; notes: string[] };
};
const EXPECTED_PROVIDER_CONTRACT: Record<string, string[]> = {
    legacy: ['ms-python.python', 'ms-toolsai.jupyter'],
    bridge: ['ms-toolsai.jupyter'],
    native: [],
    'native-with-python': ['ms-python.python'],
    minimal: []
};

const EXPECTED_NATIVE_EXECUTION: Record<string, boolean> = {
    legacy: false,
    bridge: false,
    native: true,
    'native-with-python': true,
    minimal: false
};

const EXPECTED_PYTHON_ACTION_OWNER: Record<string, boolean> = {
    legacy: false,
    bridge: true,
    native: true,
    'native-with-python': false,
    minimal: false
};

const tempDirs: string[] = [];

function makeTempDir(prefix = 'nuke-notebook-contract-'): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
}

function writePlugin(
    sourceDir: string,
    id: string,
    options: { version?: string; extra?: Record<string, unknown>; files?: Record<string, string> } = {}
): string {
    const [publisher, ...rest] = id.split('.');
    const name = rest.join('.');
    const dir = path.join(sourceDir, id);
    fs.mkdirSync(dir, { recursive: true });
    const pjson = {
        publisher,
        name,
        version: options.version ?? '1.0.0',
        ...(options.extra ?? {})
    };
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pjson, null, 2) + '\n', 'utf-8');
    for (const [relative, content] of Object.entries(options.files ?? {})) {
        const filePath = path.join(dir, relative);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content, 'utf-8');
    }
    return dir;
}

function writeNestedVsixPlugin(
    sourceDir: string,
    id: string,
    options: { extra?: Record<string, unknown>; files?: Record<string, string> } = {}
): string {
    const [publisher, ...rest] = id.split('.');
    const name = rest.join('.');
    const dir = path.join(sourceDir, id);
    const extensionDir = path.join(dir, 'extension');
    fs.mkdirSync(extensionDir, { recursive: true });
    const pjson = {
        publisher,
        name,
        version: '1.0.0',
        ...(options.extra ?? {})
    };
    fs.writeFileSync(path.join(extensionDir, 'package.json'), JSON.stringify(pjson, null, 2) + '\n', 'utf-8');
    fs.writeFileSync(path.join(dir, 'extension.vsixmanifest'), '<PackageManifest />\n', 'utf-8');
    for (const [relative, content] of Object.entries(options.files ?? {})) {
        const filePath = path.join(extensionDir, relative);
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, content, 'utf-8');
    }
    return dir;
}

function createPluginSource(root: string): string {
    const source = path.join(root, 'source-plugins');
    fs.mkdirSync(source, { recursive: true });
    writePlugin(source, 'vscode.ipynb', { files: { 'extension.js': '// ipynb serializer\n' } });
    writePlugin(source, 'vscode.python', { files: { 'extension.js': '// python\n' } });
    writePlugin(source, 'vscode.builtin-notebook-renderers', {
        extra: {
            contributes: {
                notebookRenderer: [{ id: 'builtin-renderer', entrypoint: './out/renderer.js' }]
            }
        },
        files: { 'out/renderer.js': '// renderer\n' }
    });
    writePlugin(source, 'pkief.material-icon-theme');
    const compatibility = JSON.parse(fs.readFileSync(path.join(repoRoot, 'scripts', 'compatibility-plugins.json'), 'utf-8')) as {
        plugins: Record<string, { version: string }>;
    };
    for (const [id, pin] of Object.entries(compatibility.plugins)) {
        writePlugin(source, id, {
            version: pin.version,
            files: { 'extension.js': id === 'ms-python.python' ? '// microsoft python\n' : '// microsoft compatibility provider\n' }
        });
    }
    return source;
}

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

describe('notebook profile plugin staging', () => {
    it('stages the native profile without Microsoft plugins and validates manifest/IDs', () => {
        const root = makeTempDir();
        const source = createPluginSource(root);
        const out = path.join(root, 'staged-native');
        writePlugin(source, 'unexpected.extra');
        expect(() => stageProfilePlugins({ profile: 'native', sourceDir: source, outDir: out, repoRoot })).toThrow(
            /outside the pinned plugin inventory/
        );
        fs.rmSync(path.join(source, 'unexpected.extra'), { recursive: true, force: true });
        const manifest = stageProfilePlugins({ profile: 'native', sourceDir: source, outDir: out, repoRoot });
        expect(manifest.schema).toBe(1);
        expect(manifest.profile).toBe('native');
        expect(manifest.notebookExecution).toBe(true);
        expect(manifest.requiredIds).toEqual(
            expect.arrayContaining(['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'])
        );
        expect(manifest.plugins).toEqual(expect.arrayContaining(['vscode.ipynb']));
        expect(manifest.plugins).not.toContain('ms-python.python');
        expect(manifest.plugins).not.toContain('ms-toolsai.jupyter');
        expect(fs.existsSync(path.join(out, 'ms-python.python'))).toBe(false);
        expect(fs.existsSync(path.join(out, 'ms-toolsai.jupyter'))).toBe(false);
        const ids = assertProfilePlugins(out, 'native', repoRoot);
        expect(ids).toEqual([...manifest.plugins].sort());
        expect(inspectPluginIdentities(out)).toEqual(ids);
        expect(ids).not.toContain('ms-python.python');
        expect(ids).not.toContain('ms-toolsai.jupyter');
        expect(ids).toContain('vscode.builtin-notebook-renderers');
    });

    it('keeps bridge/legacy differences explicit', () => {
        const root = makeTempDir();
        const source = createPluginSource(root);
        const bridgeOut = path.join(root, 'staged-bridge');
        const bridge = stageProfilePlugins({ profile: 'bridge', sourceDir: source, outDir: bridgeOut, repoRoot });
        expect(bridge.notebookExecution).toBe(false);
        expect(bridge.plugins).toContain('ms-toolsai.jupyter');
        expect(bridge.plugins).not.toContain('ms-python.python');
        const legacyOut = path.join(root, 'staged-legacy');
        const legacy = stageProfilePlugins({ profile: 'legacy', sourceDir: source, outDir: legacyOut, repoRoot });
        expect(legacy.plugins).toContain('ms-python.python');
        expect(legacy.plugins).toContain('ms-toolsai.jupyter');
        expect(assertProfilePlugins(legacyOut, 'legacy', repoRoot)).toEqual([...legacy.plugins].sort());
    });

    it('reports missing/empty plugin sources as actionable prerequisites without downloading', () => {
        const root = makeTempDir();
        const missing = path.join(root, 'missing-plugins');
        const out = path.join(root, 'staged');
        let error: unknown;
        try {
            stageProfilePlugins({ profile: 'native', sourceDir: missing, outDir: out, repoRoot });
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((error as NotebookHarnessPrerequisiteError).kind).toBe('missing-plugins');
        expect((error as Error).message).toContain('yarn download:plugins');
        expect((error as Error).message).toContain('NUKE_NOTEBOOK_E2E=1');
        expect((error as Error).message).toContain('never download');
        expect(fs.existsSync(out)).toBe(false);

        let legacyError: unknown;
        try {
            stageProfilePlugins({ profile: 'legacy', sourceDir: missing, outDir: path.join(root, 'staged-legacy'), repoRoot });
        } catch (caught) {
            legacyError = caught;
        }
        expect(legacyError).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((legacyError as NotebookHarnessPrerequisiteError).kind).toBe('missing-plugins');
        expect((legacyError as Error).message).toContain('NUKE_PLUGIN_PROFILE=legacy yarn download:plugins');
        expect((legacyError as Error).message).toContain('NUKE_PLUGINS_DIR');
        expect((legacyError as Error).message).toContain('never download');

        const empty = path.join(root, 'empty-plugins');
        fs.mkdirSync(empty, { recursive: true });
        expect(() => assertPluginSourceDirectory(empty)).toThrow(NotebookHarnessPrerequisiteError);
    });

    it('treats an incomplete required-plugin tree as a missing-plugin prerequisite', () => {
        const root = makeTempDir();
        const source = path.join(root, 'incomplete');
        fs.mkdirSync(source, { recursive: true });
        writePlugin(source, 'vscode.ipynb');
        writePlugin(source, 'vscode.python');
        writePlugin(source, 'pkief.material-icon-theme');
        let error: unknown;
        try {
            stageProfilePlugins({ profile: 'native', sourceDir: source, outDir: path.join(root, 'out'), repoRoot });
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((error as NotebookHarnessPrerequisiteError).kind).toBe('missing-plugins');
        expect((error as Error).message).toContain('vscode.builtin-notebook-renderers');
        expect((error as Error).message).toContain('yarn download:plugins');

        const legacySource = path.join(root, 'legacy-incomplete');
        fs.mkdirSync(legacySource, { recursive: true });
        for (const id of ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme']) {
            writePlugin(legacySource, id);
        }
        let legacyError: unknown;
        try {
            stageProfilePlugins({ profile: 'legacy', sourceDir: legacySource, outDir: path.join(root, 'out-legacy'), repoRoot });
        } catch (caught) {
            legacyError = caught;
        }
        expect(legacyError).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((legacyError as NotebookHarnessPrerequisiteError).kind).toBe('missing-plugins');
        expect((legacyError as Error).message).toContain('NUKE_PLUGIN_PROFILE=legacy yarn download:plugins');
        expect((legacyError as Error).message).toContain('ms-python.python');
    });

    it('fails closed on indirect forbidden dependencies and tampered staged manifests', () => {
        const root = makeTempDir();
        const source = createPluginSource(root);
        writePlugin(source, 'related.python-helper', { extra: { extensionDependencies: ['ms-python.python'] } });
        let dependencyError: unknown;
        try {
            stageProfilePlugins({ profile: 'native', sourceDir: source, outDir: path.join(root, 'bad'), repoRoot });
        } catch (caught) {
            dependencyError = caught;
        }
        expect(dependencyError).toBeInstanceOf(Error);
        expect(dependencyError).not.toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((dependencyError as Error).message).toMatch(/forbidden Microsoft plugin/i);
        fs.rmSync(path.join(source, 'related.python-helper'), { recursive: true, force: true });

        const out = path.join(root, 'valid');
        stageProfilePlugins({ profile: 'native', sourceDir: source, outDir: out, repoRoot });
        const manifestPath = path.join(out, '.nuke-plugin-profile.json');
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as { profile: string };
        manifest.profile = 'legacy';
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
        expect(() => assertProfilePlugins(out, 'native', repoRoot)).toThrow(/does not match requested/);

        // Restore manifest, then inject a forbidden plugin directory.
        stageProfilePlugins({ profile: 'native', sourceDir: source, outDir: out, repoRoot });
        fs.cpSync(path.join(source, 'ms-python.python'), path.join(out, 'ms-python.python'), { recursive: true });
        expect(() => assertProfilePlugins(out, 'native', repoRoot)).toThrow(/forbidden plugin|does not match/);

        // Missing manifest and unknown profile fail.
        fs.rmSync(manifestPath);
        expect(() => assertProfilePlugins(out, 'native', repoRoot)).toThrow(/\.nuke-plugin-profile\.json/);
        expect(() => assertProfilePlugins(out, 'mystery', repoRoot)).toThrow(/Unknown plugin profile/);
        expect(assertNotebookProfileName(' NATIVE ')).toBe('native');
    });

    it('supports unpacked VSIX layouts (extension/package.json) end to end', () => {
        const root = makeTempDir();
        const source = path.join(root, 'nested-plugins');
        writeNestedVsixPlugin(source, 'vscode.ipynb', { files: { 'extension.js': '// ipynb\n' } });
        writeNestedVsixPlugin(source, 'vscode.python', { files: { 'extension.js': '// python\n' } });
        writeNestedVsixPlugin(source, 'vscode.builtin-notebook-renderers', {
            extra: { contributes: { notebookRenderer: [{ id: 'builtin', entrypoint: './out/renderer.js' }] } },
            files: { 'out/renderer.js': '// renderer\n' }
        });
        writeNestedVsixPlugin(source, 'pkief.material-icon-theme');
        writeNestedVsixPlugin(source, 'ms-python.python', { files: { 'extension.js': '// python\n' } });
        writeNestedVsixPlugin(source, 'ms-toolsai.jupyter', { files: { 'extension.js': '// jupyter\n' } });
        const out = path.join(root, 'staged-nested');
        const manifest = stageProfilePlugins({ profile: 'native', sourceDir: source, outDir: out, repoRoot });
        expect(manifest.plugins).toEqual(
            expect.arrayContaining(['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'])
        );
        expect(manifest.plugins).not.toContain('ms-python.python');
        expect(manifest.plugins).not.toContain('ms-toolsai.jupyter');
        const ids = assertProfilePlugins(out, 'native', repoRoot);
        expect(ids).toEqual([...manifest.plugins].sort());
        expect(inspectPluginIdentities(out)).toEqual(ids);
        expect(fs.existsSync(path.join(out, 'ms-toolsai.jupyter'))).toBe(false);
    });

    it('inspectPluginIdentities derives IDs from package.json publisher/name', () => {
        const root = makeTempDir();
        const staged = path.join(root, 'staged');
        writePlugin(staged, 'vscode.ipynb');
        writePlugin(staged, 'dotless-name');
        fs.writeFileSync(
            path.join(staged, 'dotless-name', 'package.json'),
            JSON.stringify({ name: 'pkg.with.dots', version: '1.0.0' }) + '\n',
            'utf-8'
        );
        writeNestedVsixPlugin(staged, 'example.nested');
        fs.mkdirSync(path.join(staged, 'not-a-plugin'), { recursive: true });
        expect(inspectPluginIdentities(staged)).toEqual(['example.nested', 'pkg.with.dots', 'vscode.ipynb']);
    });
});

describe('profile ownership and extension-selection contracts', () => {
    it('keeps build profile registries aligned with Core profile contracts', () => {
        expect([...HARNESS_PLUGIN_PROFILES]).toEqual([...CORE_PLUGIN_PROFILES]);
        expect([...pluginProfiles.SUPPORTED_PROFILES]).toEqual([...CORE_PLUGIN_PROFILES]);
        for (const profile of CORE_PLUGIN_PROFILES) {
            const plan = pluginProfiles.resolvePluginProfileFromRootPackage(profile, path.join(repoRoot, 'package.json'));
            expect(plan.name).toBe(profile);
            expect(plan.requiredProviderIds).toEqual(EXPECTED_PROVIDER_CONTRACT[profile]);
            expect(plan.notebookExecution).toBe(EXPECTED_NATIVE_EXECUTION[profile]);
            expect(plan.notebookExecution).toBe(isNativeNotebookExecutionProfile(profile));
            expect(isNukePythonActionOwnerProfile(profile)).toBe(EXPECTED_PYTHON_ACTION_OWNER[profile]);
            expect(plan.requiredIds).toEqual(expect.arrayContaining([...pluginProfiles.REQUIRED_PLUGINS, ...plan.requiredProviderIds]));
        }
    });

    it('writes staged manifest fields that match the resolved profile contract for every profile', () => {
        const root = makeTempDir();
        const source = createPluginSource(root);
        for (const profile of CORE_PLUGIN_PROFILES) {
            const plan = pluginProfiles.resolvePluginProfileFromRootPackage(profile, path.join(repoRoot, 'package.json'));
            const out = path.join(root, `staged-${profile}`);
            const manifest = stageProfilePlugins({ profile, sourceDir: source, outDir: out, repoRoot });
            const persisted = readJson(path.join(out, '.nuke-plugin-profile.json')) as Record<string, unknown>;
            expect(manifest.schema).toBe(1);
            expect(manifest.profile).toBe(profile);
            expect(persisted.schema).toBe(1);
            expect(persisted.profile).toBe(profile);
            expect(persisted.description).toBe(plan.description);
            expect(persisted.notebookExecution).toBe(plan.notebookExecution);
            expect(persisted.notebookExecution).toBe(isNativeNotebookExecutionProfile(profile));
            expect(persisted.nativeExtensions).toEqual(plan.nativeExtensions);
            expect(persisted.forbiddenIds).toEqual(plan.forbiddenIds);
            expect(persisted.forbiddenPrefixes).toEqual(plan.forbiddenPrefixes);
            expect(persisted.requiredIds).toEqual(plan.requiredIds);
            expect(manifest.forbiddenIds).toEqual(plan.forbiddenIds);
            expect(manifest.forbiddenPrefixes).toEqual(plan.forbiddenPrefixes);
            expect(manifest.requiredIds).toEqual(plan.requiredIds);
            expect(manifest.notebookExecution).toBe(plan.notebookExecution);
            const installed = inspectPluginIdentities(out);
            expect(persisted.plugins).toEqual([...manifest.plugins].sort());
            expect(persisted.plugins).toEqual(installed);
            expect(persisted.plugins).toEqual(expect.arrayContaining(pluginProfiles.REQUIRED_PLUGINS));
            for (const provider of ['ms-python.python', 'ms-toolsai.jupyter']) {
                if (plan.requiredProviderIds.includes(provider)) {
                    expect(persisted.plugins).toContain(provider);
                } else {
                    expect(persisted.plugins).not.toContain(provider);
                }
            }
        }
    });

    it('guards minimal and native-profile extension selections before a build', () => {
        expect(extensionSelection.REQUIRED).toEqual(['nuke-core', 'nuke-essentials']);
        const optional = Object.keys(extensionSelection.OPTIONAL);
        expect(optional).toEqual(expect.arrayContaining(['nuke-notebook', 'nuke-python']));
        for (const name of extensionSelection.REQUIRED) {
            expect(optional).not.toContain(name);
        }
        const minimal = extensionSelection.computeExclusion(optional, { NUKE_PLUGIN_PROFILE: 'minimal' });
        for (const name of optional) {
            expect(minimal.excluded).toContain(name);
        }
        expect(minimal.excluded).not.toContain('nuke-core');
        expect(minimal.excluded).not.toContain('nuke-essentials');
        expect(() => extensionSelection.computeExclusion(optional, { NUKE_PLUGIN_PROFILE: 'minimal', NUKE_EXTENSIONS: 'all' })).toThrow(
            /minimal/
        );
        expect(() =>
            extensionSelection.computeExclusion(optional, { NUKE_PLUGIN_PROFILE: 'minimal', NUKE_EXTENSIONS: 'nuke-notebook' })
        ).toThrow(/minimal/);

        for (const profile of ['native', 'native-with-python']) {
            const base = { NUKE_PLUGIN_PROFILE: profile };
            const defaultSet = extensionSelection.computeExclusion(optional, base);
            expect(defaultSet.excluded).not.toContain('nuke-notebook');
            expect(defaultSet.excluded).not.toContain('nuke-python');
            for (const required of ['nuke-notebook', 'nuke-python']) {
                const omitted = required === 'nuke-notebook' ? 'nuke-python' : 'nuke-notebook';
                expect(() => extensionSelection.computeExclusion(optional, { ...base, NUKE_EXCLUDE_EXTENSIONS: required })).toThrow(
                    new RegExp(required)
                );
                expect(() => extensionSelection.computeExclusion(optional, { ...base, NUKE_EXTENSIONS: omitted })).toThrow(
                    new RegExp(required)
                );
            }
            expect(() => extensionSelection.computeExclusion(optional, { ...base, NUKE_EXCLUDE_EXTENSIONS: 'all' })).toThrow(
                /requires nuke-notebook/
            );
            const all = extensionSelection.computeExclusion(optional, { ...base, NUKE_EXTENSIONS: 'all' });
            expect(all.excluded).not.toContain('nuke-notebook');
            expect(all.excluded).not.toContain('nuke-python');
            const explicit = extensionSelection.computeExclusion(optional, {
                ...base,
                NUKE_EXTENSIONS: 'nuke-notebook,nuke-python,nuke-cad'
            });
            expect(explicit.excluded).not.toContain('nuke-notebook');
            expect(explicit.excluded).not.toContain('nuke-python');
            expect(explicit.excluded).toContain('nuke-docs');
        }
    });

    it('keeps native kernel registration disabled after readiness reports native execution off', async () => {
        vi.resetModules();
        const noopDecorator = (): undefined => undefined;
        const mockIds = [
            '@theia/core/shared/inversify',
            '@theia/core/lib/common',
            '@theia/notebook/lib/browser/service/notebook-kernel-service',
            '@theia/notebook/lib/browser/service/notebook-service',
            '@theia/notebook/lib/browser/service/notebook-execution-state-service',
            '@theia/workspace/lib/browser',
            '@theia/workspace/lib/browser/workspace-trust-service',
            '@theia/core/lib/common/message-service',
            '@theia/core/lib/common/quick-pick-service',
            'nuke-core/lib/browser/services',
            '../../extensions/nuke-notebook/src/browser/notebook-session-service',
            '../../extensions/nuke-notebook/src/browser/kernel/native-notebook-kernel'
        ];
        vi.doMock('@theia/core/shared/inversify', () => ({
            injectable: () => (target: unknown) => target,
            inject: () => noopDecorator,
            optional: () => noopDecorator,
            postConstruct: () => noopDecorator
        }));
        vi.doMock('@theia/core/lib/common', () => ({
            Disposable: { create: (dispose: () => void) => ({ dispose }) },
            DisposableCollection: class {
                push(): void {}
                dispose(): void {}
            },
            Emitter: class {
                readonly event = () => ({ dispose: () => undefined });
                fire(): void {}
                dispose(): void {}
            }
        }));
        vi.doMock('@theia/notebook/lib/browser/service/notebook-kernel-service', () => ({
            NotebookKernelService: class NotebookKernelService {}
        }));
        vi.doMock('@theia/notebook/lib/browser/service/notebook-service', () => ({
            NotebookService: class NotebookService {}
        }));
        vi.doMock('@theia/notebook/lib/browser/service/notebook-execution-state-service', () => ({
            NotebookExecutionStateService: class NotebookExecutionStateService {}
        }));
        vi.doMock('@theia/workspace/lib/browser', () => ({ WorkspaceService: class WorkspaceService {} }));
        vi.doMock('@theia/workspace/lib/browser/workspace-trust-service', () => ({
            WorkspaceTrustService: class WorkspaceTrustService {}
        }));
        vi.doMock('@theia/core/lib/common/message-service', () => ({ MessageService: class MessageService {} }));
        vi.doMock('@theia/core/lib/common/quick-pick-service', () => ({ QuickPickService: Symbol('QuickPickService') }));
        vi.doMock('nuke-core/lib/browser/services', () => ({ NukeCoreService: class NukeCoreService {} }));
        vi.doMock('../../extensions/nuke-notebook/src/browser/notebook-session-service', () => ({
            NotebookSessionService: class NotebookSessionService {}
        }));
        vi.doMock('../../extensions/nuke-notebook/src/browser/kernel/native-notebook-kernel', () => ({
            NativeNotebookKernel: class NativeNotebookKernel {}
        }));
        try {
            const { NotebookKernelController } = await import('../../extensions/nuke-notebook/src/browser/kernel/kernel-controller');
            const envListeners: Array<() => void> = [];
            const registerKernel = vi.fn(() => ({ dispose: vi.fn() }));
            const listPythonTargets = vi.fn(async () => ({ targets: [], selectedTargetId: undefined }));
            const controller = new NotebookKernelController();
            const internals = controller as unknown as Record<string, unknown>;
            internals.notebookKernelService = { registerKernel, selectKernelForNotebook: vi.fn() };
            internals.notebookSessionService = {
                executeCellsFromKernel: vi.fn(async () => undefined),
                cancelCellsFromKernel: vi.fn(async () => undefined),
                failExecutionRequest: vi.fn(async () => undefined),
                selectTargetForNotebook: vi.fn(async () => ({ ok: true }))
            };
            internals.nukeCore = {
                listPythonTargets,
                onEnvironmentChanged: (listener: () => void) => {
                    envListeners.push(listener);
                    return { dispose: vi.fn() };
                }
            };
            internals.backendService = {
                getReadiness: vi.fn(async () => ({ ready: false, nativeExecution: false, profile: 'legacy' }))
            };
            (controller as unknown as { init(): void }).init();
            await vi.waitFor(() => expect(controller.isNativeExecutionEnabled()).toBe(false));
            expect(envListeners).toHaveLength(1);
            envListeners[0]();
            await new Promise((resolve) => setTimeout(resolve, 0));
            expect(listPythonTargets).not.toHaveBeenCalled();
            expect(registerKernel).not.toHaveBeenCalled();
            expect(controller.getRegisteredKernels()).toEqual([]);
            controller.dispose();
        } finally {
            for (const id of mockIds) {
                vi.doUnmock(id);
            }
            vi.resetModules();
        }
    });
});

describe('notebook fixtures and save validation', () => {
    it('writes and reads the canonical nbformat 4.5 native smoke notebook with stable IDs', () => {
        const layout = createIsolatedLayout({ baseDir: makeTempDir() });
        const firstPath = writeNativeSmokeNotebook(layout.workspace);
        const secondPath = writeNativeSmokeNotebook(layout.workspace, 'copy-native-smoke.ipynb');
        expect(fs.existsSync(firstPath)).toBe(true);
        expect(fs.existsSync(secondPath)).toBe(true);
        const doc = readNotebookFile(layout.workspace, NATIVE_SMOKE_NOTEBOOK);
        expect(doc.nbformat).toBe(4);
        expect(doc.nbformat_minor).toBe(5);
        expect(doc.cells.map((cell) => cell.id)).toEqual([
            NATIVE_SMOKE_CELL_IDS.markdown,
            NATIVE_SMOKE_CELL_IDS.setup,
            NATIVE_SMOKE_CELL_IDS.print
        ]);
        expect(doc.cells[0].cell_type).toBe('markdown');
        expect(doc.cells[0].source).toContain('# Native notebook smoke');
        expect(doc.cells[0].metadata.nukeTest).toEqual({ preserve: 'markdown-metadata' });
        expect(doc.cells[0].attachments?.['pixel.png']?.['image/png']).toBeTruthy();
        expect(doc.cells[1].source).toBe('import sys\nvalue = 41\nvalue += 1');
        expect(doc.cells[1].execution_count).toBeNull();
        expect(doc.cells[1].outputs).toEqual([]);
        expect(doc.cells[1].metadata).toEqual({ tags: ['smoke'], nukeTest: { preserve: 'setup-metadata' } });
        expect(doc.cells[2].source).toContain('print("first", 6 * 7, sys.executable)');
        expect(doc.cells[2].execution_count).toBe(7);
        expect(notebookOutputText(doc.cells[2])).toContain('saved passive output before execution');
        expect(doc.metadata.nukeTest).toEqual({ preserve: 'notebook-metadata' });
        expect((doc.metadata.kernelspec as { name: string }).name).toBe('python3');
        const copy = readNotebookFile(layout.workspace, 'copy-native-smoke.ipynb');
        expect(copy.cells.map((cell) => cell.id)).toEqual(doc.cells.map((cell) => cell.id));

        const deterministicIdPath = writeNotebook(layout.workspace, 'deterministic.ipynb', [
            { cellType: 'code', source: 'x = 1' },
            { cellType: 'markdown', source: '# Title' }
        ]);
        const deterministic = readNotebookFile(layout.workspace, 'deterministic.ipynb');
        expect(deterministic.cells.map((cell) => cell.id)).toEqual(['cell-code-01', 'cell-markdown-02']);
        expect(deterministicIdPath).toBe(resolveContainedPath(layout.workspace, 'deterministic.ipynb'));

        cleanupIsolatedLayout(layout, { keepEnvOverride: false });
    });

    it('enforces path containment and rejects malformed notebooks', () => {
        const layout = createIsolatedLayout({ baseDir: makeTempDir() });
        try {
            expect(() => writeNotebook(layout.workspace, '../escape.ipynb', [{ cellType: 'code', source: 'x' }])).toThrow(/escapes/);
            expect(() =>
                writeNotebook(layout.workspace, path.join(layout.rootDir, 'abs.ipynb'), [{ cellType: 'code', source: 'x' }])
            ).toThrow(/relative/);
            expect(() => writeNotebook(layout.workspace, 'not-notebook.txt', [{ cellType: 'code', source: 'x' }])).toThrow(/\.ipynb/);
            expect(() => readNotebookFile(layout.workspace, '../escape.ipynb')).toThrow(/escapes/);
            expect(() => resolveContainedPath(layout.workspace, '../escape.txt')).toThrow(/escapes/);

            const duplicate = path.join(layout.workspace, 'duplicate.ipynb');
            fs.writeFileSync(
                duplicate,
                JSON.stringify({
                    nbformat: 4,
                    nbformat_minor: 5,
                    metadata: {},
                    cells: [
                        { id: 'same-id', cell_type: 'code', source: [], metadata: {}, outputs: [], execution_count: null },
                        { id: 'same-id', cell_type: 'code', source: [], metadata: {}, outputs: [], execution_count: null }
                    ]
                }),
                'utf-8'
            );
            expect(() => readNotebookFile(layout.workspace, 'duplicate.ipynb')).toThrow(/duplicates "same-id"/);

            const badVersion = path.join(layout.workspace, 'bad-version.ipynb');
            fs.writeFileSync(badVersion, JSON.stringify({ nbformat: 3, nbformat_minor: 0, metadata: {}, cells: [] }), 'utf-8');
            expect(() => readNotebookFile(layout.workspace, 'bad-version.ipynb')).toThrow(/nbformat 4/);

            const badJson = path.join(layout.workspace, 'bad.ipynb');
            fs.writeFileSync(badJson, '{not json', 'utf-8');
            expect(() => readNotebookFile(layout.workspace, 'bad.ipynb')).toThrow(/Could not parse/);

            const invalidCellId = path.join(layout.workspace, 'bad-id.ipynb');
            fs.writeFileSync(
                invalidCellId,
                JSON.stringify({
                    nbformat: 4,
                    nbformat_minor: 5,
                    metadata: {},
                    cells: [{ id: 'bad id!', cell_type: 'markdown', source: 'x', metadata: {} }]
                }),
                'utf-8'
            );
            expect(() => readNotebookFile(layout.workspace, 'bad-id.ipynb')).toThrow(/id is missing or invalid/);
        } finally {
            cleanupIsolatedLayout(layout, { keepEnvOverride: false });
        }
    });

    it('writes workspace nuke.pythonPath settings without touching personal files', () => {
        const layout = createIsolatedLayout({ baseDir: makeTempDir() });
        try {
            const bin = path.join(layout.rootDir, 'fake-python', 'bin');
            fs.mkdirSync(bin, { recursive: true });
            const executable = path.join(bin, 'python');
            fs.writeFileSync(executable, '#!/bin/sh\nexit 0\n', 'utf-8');
            const settingsPath = writeWorkspacePythonSettings(layout.workspace, executable);
            expect(settingsPath).toBe(path.join(layout.workspace, '.nuke-ide', 'settings.json'));
            expect(readJson(settingsPath)).toEqual({ 'nuke.pythonPath': executable });

            fs.writeFileSync(
                settingsPath,
                JSON.stringify({ 'editor.fontSize': 15, 'nuke.pythonPath': '/old/python' }, null, 2) + '\n',
                'utf-8'
            );
            writeWorkspacePythonSettings(layout.workspace, executable);
            expect(readJson(settingsPath)).toEqual({ 'editor.fontSize': 15, 'nuke.pythonPath': executable });
            expect(isPathInside(layout.workspace, settingsPath)).toBe(true);
            expect(() => writeWorkspacePythonSettings(layout.workspace, 'relative/python')).toThrow(/absolute/);
            expect(() => writeWorkspacePythonSettings(layout.workspace, path.join(layout.rootDir, 'missing-python'))).toThrow(
                /does not exist/
            );
        } finally {
            cleanupIsolatedLayout(layout, { keepEnvOverride: false });
        }
    });
});

function readJson(filePath: string): unknown {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

function writeFakeVenv(root: string, options: { pyvenv?: boolean; pythonScript?: string; withSitePackages?: boolean } = {}): string {
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    if (options.withSitePackages ?? true) {
        fs.mkdirSync(path.join(root, 'lib', 'python3.11', 'site-packages'), { recursive: true });
    }
    if (options.pyvenv ?? true) {
        fs.writeFileSync(path.join(root, 'pyvenv.cfg'), 'home = /usr/bin\ninclude-system-site-packages = false\n', 'utf-8');
    }
    const executable = path.join(bin, 'python');
    fs.writeFileSync(executable, options.pythonScript ?? '#!/bin/sh\nexit 0\n', 'utf-8');
    fs.chmodSync(executable, 0o755);
    return executable;
}

const FAKE_NOTEBOOK_PYTHON_SCRIPT = `#!/bin/sh
if [ "$1" = "-c" ]; then
    case "$2" in
        *"site.getsitepackages"*)
            root="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
            echo "$root/lib/python3.11/site-packages"
            exit 0
            ;;
        *)
            echo "notebook-python-ready 3.11.0"
            exit 0
            ;;
    esac
fi
echo "notebook-python-ready 3.11.0"
exit 0
`;

describe('isolated layout, URL, environment, cleanup and logs', () => {
    it('creates isolated temp directories and refuses unsafe cleanup targets', () => {
        const base = makeTempDir();
        const layout = createIsolatedLayout({ baseDir: base });
        const roots = [
            layout.workspace,
            layout.configDir,
            layout.runtimeDir,
            layout.tmpDir,
            layout.homeDir,
            layout.jupyterRuntimeDir,
            layout.jupyterConfigDir,
            layout.jupyterDataDir,
            layout.ipythonDir,
            layout.xdgConfigHome,
            layout.xdgDataHome,
            layout.xdgCacheHome,
            layout.stagedPluginsDir,
            layout.logsDir
        ];
        expect(fs.existsSync(layout.rootDir)).toBe(true);
        expect(path.basename(layout.rootDir).startsWith('nuke-notebook-e2e-')).toBe(true);
        expect(path.dirname(layout.rootDir)).toBe(base);
        expect(layout.ownsWorkspace).toBe(true);
        for (const dir of roots) {
            expect(fs.existsSync(dir), `${dir} exists`).toBe(true);
            expect(isPathInside(layout.rootDir, dir), `${dir} is inside root`).toBe(true);
        }
        expect(isPathInside('/tmp/a', '/tmp/a')).toBe(false);
        expect(isPathInside('/tmp/a', '/tmp/ab')).toBe(false);
        expect(isPathInside('/tmp/a', '/tmp/a/b')).toBe(true);

        const removed = cleanupIsolatedLayout(layout, { keepEnvOverride: false });
        expect(removed.removed).toBe(true);
        expect(fs.existsSync(layout.rootDir)).toBe(false);

        const externalWorkspace = makeTempDir('nuke-notebook-external-workspace-');
        const marker = path.join(externalWorkspace, 'keep.txt');
        fs.writeFileSync(marker, 'keep', 'utf-8');
        const externalLayout = createIsolatedLayout({ baseDir: makeTempDir(), workspace: externalWorkspace });
        expect(externalLayout.ownsWorkspace).toBe(false);
        expect(externalLayout.workspace).toBe(path.resolve(externalWorkspace));
        cleanupIsolatedLayout(externalLayout, { keepEnvOverride: false });
        expect(fs.existsSync(externalLayout.rootDir)).toBe(false);
        expect(fs.existsSync(marker)).toBe(true);

        const unmanaged = path.join(base, 'unmanaged-dir');
        fs.mkdirSync(unmanaged, { recursive: true });
        const bogus = { ...createIsolatedLayout({ baseDir: base }), rootDir: unmanaged };
        expect(() => cleanupIsolatedLayout(bogus, { keepEnvOverride: false })).toThrow(/Refusing to remove unmanaged temp directory/);
        expect(fs.existsSync(unmanaged)).toBe(true);
    });

    it('preserves failure artifacts with NUKE_KEEP_NOTEBOOK_ARTIFACTS or preserve:true', () => {
        const base = makeTempDir();
        const artifactDir = path.join(base, 'output-artifacts');
        const layout = createIsolatedLayout({ baseDir: base });
        fs.writeFileSync(path.join(layout.workspace, 'kept.txt'), 'kept', 'utf-8');
        fs.writeFileSync(layout.logPath, 'server log\n', 'utf-8');
        const result = cleanupIsolatedLayout(layout, { preserve: true, artifactDir, keepEnvOverride: false });
        expect(result.removed).toBe(true);
        expect(result.preservedPath).toBe(path.resolve(artifactDir));
        expect(result.logPath).toBe(path.join(path.resolve(artifactDir), 'logs', 'server.log'));
        expect(fs.existsSync(layout.rootDir)).toBe(false);
        expect(fs.readFileSync(path.join(artifactDir, 'workspace', 'kept.txt'), 'utf-8')).toBe('kept');
        expect(fs.readFileSync(path.join(artifactDir, 'logs', 'server.log'), 'utf-8')).toBe('server log\n');

        const preservedInPlace = createIsolatedLayout({ baseDir: base });
        const inPlace = cleanupIsolatedLayout(preservedInPlace, { preserve: true, keepEnvOverride: false });
        expect(inPlace.removed).toBe(false);
        expect(inPlace.preservedPath).toBe(preservedInPlace.rootDir);
        expect(fs.existsSync(preservedInPlace.rootDir)).toBe(true);
        fs.rmSync(preservedInPlace.rootDir, { recursive: true, force: true });

        const envPreserved = createIsolatedLayout({ baseDir: base });
        const previous = process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS;
        process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS = '1';
        try {
            const kept = cleanupIsolatedLayout(envPreserved);
            expect(kept.removed).toBe(false);
            expect(fs.existsSync(envPreserved.rootDir)).toBe(true);
        } finally {
            if (previous === undefined) {
                delete process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS;
            } else {
                process.env.NUKE_KEEP_NOTEBOOK_ARTIFACTS = previous;
            }
        }
        fs.rmSync(envPreserved.rootDir, { recursive: true, force: true });
    });

    it('formats URLs/args and isolates the backend environment from personal dirs', () => {
        expect(formatServerUrl(45678)).toBe('http://localhost:45678');
        expect(formatServerUrl(45678, '127.0.0.1')).toBe('http://127.0.0.1:45678');
        expect(() => formatServerUrl(45678, 'example.com')).toThrow(/Unsupported browser host/);
        for (const bad of [0, -1, 65536, 1.5, Number.NaN]) {
            expect(() => formatServerUrl(bad)).toThrow(/Invalid server port/);
            expect(() => validateServerPort(bad)).toThrow(/Invalid server port/);
        }

        const layout = createIsolatedLayout({ baseDir: makeTempDir() });
        try {
            const args = buildBackendArgs({
                workspace: layout.workspace,
                port: 45678,
                stagedPluginsDir: layout.stagedPluginsDir
            });
            expect(args).toEqual([
                path.resolve(layout.workspace),
                '--port=45678',
                '--hostname=127.0.0.1',
                '--plugins=local-dir:' + path.resolve(layout.stagedPluginsDir)
            ]);

            const baseEnv: NodeJS.ProcessEnv = {
                HOME: '/home/developer',
                USERPROFILE: '/home/developer',
                THEIA_PLUGINS: '/home/developer/personal-plugins',
                THEIA_CONFIG_DIR: '/home/developer/.theia',
                THEIA_DEFAULT_PLUGINS: 'local-dir:/home/developer/personal-plugins',
                NUKE_PLUGIN_PROFILE: 'legacy',
                NUKE_NOTEBOOK_TEST_PYTHON: '/home/developer/python',
                TMPDIR: '/home/developer/tmp',
                XDG_RUNTIME_DIR: '/home/developer/run',
                JUPYTER_RUNTIME_DIR: '/home/developer/jupyter/runtime',
                PATH: '/usr/bin'
            };
            const env = buildBackendEnv({ layout, profile: 'native', baseEnv, extraEnv: { EXTRA_FLAG: '1' } });
            expect(env.THEIA_CONFIG_DIR).toBe(layout.configDir);
            expect(env.THEIA_DEFAULT_PLUGINS).toBe(`local-dir:${layout.stagedPluginsDir}`);
            expect(env.NUKE_PLUGIN_PROFILE).toBe('native');
            expect(env.XDG_RUNTIME_DIR).toBe(layout.runtimeDir);
            expect(env.TMPDIR).toBe(layout.tmpDir);
            expect(env.JUPYTER_RUNTIME_DIR).toBe(layout.jupyterRuntimeDir);
            expect(env.JUPYTER_CONFIG_DIR).toBe(layout.jupyterConfigDir);
            expect(env.JUPYTER_DATA_DIR).toBe(layout.jupyterDataDir);
            expect(env.IPYTHONDIR).toBe(layout.ipythonDir);
            expect(env.HOME).toBe(layout.homeDir);
            expect(env.USERPROFILE).toBe(layout.homeDir);
            expect(env.EXTRA_FLAG).toBe('1');
            expect(env.PATH).toBe('/usr/bin');
            expect(env.THEIA_PLUGINS).toBeUndefined();
            expect(env.NUKE_NOTEBOOK_TEST_PYTHON).toBeUndefined();
            for (const key of [
                'THEIA_CONFIG_DIR',
                'XDG_RUNTIME_DIR',
                'TMPDIR',
                'JUPYTER_RUNTIME_DIR',
                'JUPYTER_CONFIG_DIR',
                'JUPYTER_DATA_DIR',
                'IPYTHONDIR',
                'XDG_CONFIG_HOME',
                'XDG_DATA_HOME',
                'XDG_CACHE_HOME',
                'HOME',
                'USERPROFILE'
            ]) {
                const value = env[key];
                expect(value, `${key} is set`).toBeTruthy();
                expect(isPathInside(layout.rootDir, value as string), `${key} stays in temp root`).toBe(true);
                expect(value).not.toContain('/home/developer');
            }
            const serialized = JSON.stringify(env);
            expect(serialized).not.toContain('/home/developer/personal-plugins');
            expect(serialized).not.toContain('/home/developer/.theia');
            expect(baseEnv.THEIA_PLUGINS).toBe('/home/developer/personal-plugins');
            expect(baseEnv.HOME).toBe('/home/developer');
        } finally {
            cleanupIsolatedLayout(layout, { keepEnvOverride: false });
        }
    });

    it('bounds captured logs and scans notebook-specific server errors', () => {
        const buffer = new BoundedLogBuffer(10);
        buffer.append('abcdef');
        expect(buffer.wasTruncated).toBe(false);
        expect(buffer.toString()).toBe('abcdef');
        buffer.append('ghijkl');
        expect(buffer.wasTruncated).toBe(true);
        expect(buffer.bufferedChars).toBe(10);
        expect(buffer.toString()).toContain('truncated');
        expect(buffer.toString()).toContain('cdefghijkl');
        expect(buffer.toString()).not.toContain('ab');
        expect(() => new BoundedLogBuffer(0)).toThrow(/positive integer/);

        expect(scanNotebookServerErrors('[NukeCore] Backend module initialized\n[NukeNotebook] Backend module initialized\n')).toEqual([]);
        const logs = [
            'Theia backend ready',
            '[NukeNotebook] Failed to start notebook session',
            'Failed to start the backend application: boom',
            'forbidden plugin "ms-python.python" is deployed',
            '[NukeNotebook] Sanitized 1 output item(s) for cell 1.',
            'warning: unrelated deprecation'
        ].join('\n');
        const hits = scanNotebookServerErrors(logs);
        expect(hits).toEqual([
            '[NukeNotebook] Failed to start notebook session',
            'Failed to start the backend application: boom',
            'forbidden plugin "ms-python.python" is deployed'
        ]);

        expect(isKnownBaselinePageError('l10n bundle missing')).toBe(true);
        expect(isKnownBaselinePageError('Failed to load localization bundles')).toBe(true);
        expect(
            isKnownBaselinePageError(
                '2026-12-22T12:27:20.763Z plugin-host ERROR (node:1) [DEP0205] DeprecationWarning: `module.register()` is deprecated.'
            )
        ).toBe(true);
        expect(isKnownBaselinePageError('plugin-host ERROR [DEP0205] something else')).toBe(false);
        expect(isKnownBaselinePageError('Uncaught TypeError: notebook crashed')).toBe(false);
        expect(filterPageErrors(['l10n warning', 'notebook exploded'])).toEqual(['notebook exploded']);
        expect(filterPageErrors(['l10n warning', 'notebook exploded'], { allowLocalizationBundleNoise: false })).toEqual([
            'l10n warning',
            'notebook exploded'
        ]);
    });
});

describe('two-target notebook harness helpers', () => {
    it('writes the two-target notebook fixture with stable IDs and saved passive output', () => {
        const layout = createIsolatedLayout({ baseDir: makeTempDir() });
        try {
            const filePath = writeNativeTwoTargetNotebook(layout.workspace);
            expect(filePath).toBe(path.join(layout.workspace, NATIVE_TWO_TARGET_NOTEBOOK));
            const doc = readNotebookFile(layout.workspace, NATIVE_TWO_TARGET_NOTEBOOK);
            expect(doc.cells.map((cell) => cell.id)).toEqual([
                NATIVE_TWO_TARGET_CELL_IDS.markdown,
                NATIVE_TWO_TARGET_CELL_IDS.setup,
                NATIVE_TWO_TARGET_CELL_IDS.dependent
            ]);
            expect(doc.cells[1].source).toContain('import nuke_target_marker');
            expect(doc.cells[1].source).toContain('print("target", nuke_target_marker.TARGET)');
            expect(doc.cells[1].metadata).toMatchObject({ tags: ['targets'], nukeTest: { preserve: 'two-target-setup-metadata' } });
            expect(doc.cells[1].execution_count).toBe(4);
            expect(doc.cells[2].source).toBe('print("value", value)');
            expect(notebookOutputText(doc.cells[1])).toContain('saved passive output before execution');
        } finally {
            cleanupIsolatedLayout(layout, { keepEnvOverride: false });
        }
    });

    it('merges workspace settings without dropping existing values', () => {
        const layout = createIsolatedLayout({ baseDir: makeTempDir() });
        try {
            const executable = writeFakeVenv(path.join(layout.rootDir, 'target-env'));
            writeWorkspaceSettings(layout.workspace, { 'files.autoSave': 'off', 'editor.fontSize': 15 });
            const settingsPath = writeWorkspacePythonSettings(layout.workspace, executable);
            expect(readJson(settingsPath)).toEqual({
                'files.autoSave': 'off',
                'editor.fontSize': 15,
                'nuke.pythonPath': executable
            });
            writeWorkspaceSettings(layout.workspace, { 'editor.fontSize': 16 });
            expect(readJson(settingsPath)).toEqual({
                'files.autoSave': 'off',
                'editor.fontSize': 16,
                'nuke.pythonPath': executable
            });
        } finally {
            cleanupIsolatedLayout(layout, { keepEnvOverride: false });
        }
    });

    it('inspects, copies, marks and cleans up managed Python targets safely', () => {
        const root = makeTempDir();
        const sourceEnv = path.join(root, 'source-venv');
        const sourceExecutable = writeFakeVenv(sourceEnv);
        if (process.platform !== 'win32') {
            fs.symlinkSync('lib', path.join(sourceEnv, 'lib64'));
        }
        const inspection = inspectNotebookPythonVenv(sourceExecutable);
        expect(inspection).toMatchObject({
            copyable: true,
            envRoot: sourceEnv,
            relativeExecutable: path.join('bin', 'python')
        });

        const systemEnv = path.join(root, 'system-python');
        const systemExecutable = writeFakeVenv(systemEnv, { pyvenv: false });
        const systemInspection = inspectNotebookPythonVenv(systemExecutable);
        expect(systemInspection.copyable).toBe(false);
        expect(systemInspection.reason).toMatch(/pyvenv\.cfg/);

        const unmanaged = path.join(root, 'not-managed');
        fs.mkdirSync(unmanaged, { recursive: true });
        fs.writeFileSync(path.join(unmanaged, 'keep.txt'), 'keep', 'utf-8');
        expect(() => cleanupManagedPythonTargetRoot(unmanaged)).toThrow(/unmanaged Python target directory/);
        expect(fs.readFileSync(path.join(unmanaged, 'keep.txt'), 'utf-8')).toBe('keep');
        expect(() => copyManagedNotebookPythonVenv(sourceEnv, unmanaged)).toThrow(/unmanaged Python target directory/);
        expect(fs.existsSync(path.join(unmanaged, 'pyvenv.cfg'))).toBe(false);

        const copyParent = makeTempDir();
        const destination = path.join(copyParent, 'nuke-notebook-target-copy');
        copyManagedNotebookPythonVenv(sourceEnv, destination);
        expect(fs.existsSync(path.join(destination, 'pyvenv.cfg'))).toBe(true);
        expect(fs.existsSync(path.join(destination, 'bin', 'python'))).toBe(true);
        if (process.platform !== 'win32') {
            expect(fs.lstatSync(path.join(destination, 'lib64')).isSymbolicLink()).toBe(true);
            expect(fs.readlinkSync(path.join(destination, 'lib64'))).toBe('lib');
        }
        const siteDir = resolveNotebookTargetSitePackages(destination);
        expect(siteDir).toBe(path.join(destination, 'lib', 'python3.11', 'site-packages'));
        const markerPath = writeNotebookTargetMarker(destination, 'alpha');
        expect(markerPath).toBe(path.join(siteDir, `${NOTEBOOK_TARGET_MARKER_MODULE}.py`));
        expect(fs.readFileSync(markerPath, 'utf-8')).toContain('TARGET = "alpha"');
        expect(fs.existsSync(path.join(sourceEnv, 'lib', 'python3.11', 'site-packages', `${NOTEBOOK_TARGET_MARKER_MODULE}.py`))).toBe(
            false
        );
        expect(() => writeNotebookTargetMarker(destination, 'alpha', { markerModule: 'not-valid!' })).toThrow(/Invalid marker module/);
        expect(() => writeNotebookTargetMarker(destination, '')).toThrow(/non-empty/);

        const missingSiteEnv = path.join(root, 'missing-site-env');
        writeFakeVenv(missingSiteEnv, { withSitePackages: false });
        expect(() => resolveNotebookTargetSitePackages(missingSiteEnv)).toThrow(NotebookHarnessPrerequisiteError);

        const workspace = makeTempDir();
        const linked = linkWorkspacePythonVenv(workspace, '.venv', sourceEnv);
        expect(linked).toBe(path.join(workspace, '.venv'));
        expect(fs.existsSync(path.join(linked, 'pyvenv.cfg'))).toBe(true);
        expect(() => linkWorkspacePythonVenv(workspace, '.venv', sourceEnv)).toThrow(/already exists/);
        expect(() => linkWorkspacePythonVenv(workspace, 'weird-name', sourceEnv)).toThrow(/Unsupported workspace venv/);
        expect(() => linkWorkspacePythonVenv(workspace, 'env', missingSiteEnv)).not.toThrow();

        const managedRoot = fs.mkdtempSync(path.join(makeTempDir(), 'nuke-notebook-target-'));
        fs.writeFileSync(path.join(managedRoot, 'marker.txt'), 'x', 'utf-8');
        cleanupManagedPythonTargetRoot(managedRoot);
        expect(fs.existsSync(managedRoot)).toBe(false);
    });

    it('creates two isolated marker targets from a provided venv without mutating it', async () => {
        if (process.platform === 'win32') {
            return;
        }
        const root = makeTempDir();
        const sourceEnv = path.join(root, 'source-venv');
        const sourceExecutable = writeFakeVenv(sourceEnv, { pythonScript: FAKE_NOTEBOOK_PYTHON_SCRIPT });
        fs.symlinkSync('lib', path.join(sourceEnv, 'lib64'));
        const baseDir = path.join(root, 'targets-base');
        const pair = await createTwoNotebookPythonTargets({ existingPython: sourceExecutable, tempBaseDir: baseDir });
        try {
            expect(pair.markerModule).toBe(NOTEBOOK_TARGET_MARKER_MODULE);
            expect(pair.alpha.marker).toBe('alpha');
            expect(pair.beta.marker).toBe('beta');
            expect(pair.alpha.envPath).not.toBe(pair.beta.envPath);
            expect(pair.alpha.executable).not.toBe(pair.beta.executable);
            expect(path.basename(pair.alpha.envPath).startsWith('nuke-notebook-target-')).toBe(true);
            expect(path.basename(pair.beta.envPath).startsWith('nuke-notebook-target-')).toBe(true);
            expect(pair.alpha.nameCandidates).toContain(path.basename(pair.alpha.envPath));
            expect(pair.beta.nameCandidates).toContain(path.basename(pair.beta.envPath));
            expect(pair.alpha.importCheckOutput).toContain('notebook-python-ready');
            const alphaMarker = fs.readFileSync(
                path.join(pair.alpha.envPath, 'lib', 'python3.11', 'site-packages', `${NOTEBOOK_TARGET_MARKER_MODULE}.py`),
                'utf-8'
            );
            const betaMarker = fs.readFileSync(
                path.join(pair.beta.envPath, 'lib', 'python3.11', 'site-packages', `${NOTEBOOK_TARGET_MARKER_MODULE}.py`),
                'utf-8'
            );
            expect(alphaMarker).toContain('TARGET = "alpha"');
            expect(betaMarker).toContain('TARGET = "beta"');
            expect(fs.existsSync(path.join(sourceEnv, 'lib', 'python3.11', 'site-packages', `${NOTEBOOK_TARGET_MARKER_MODULE}.py`))).toBe(
                false
            );
            expect(fs.existsSync(sourceExecutable)).toBe(true);
            expect(fs.readlinkSync(path.join(pair.alpha.envPath, 'lib64'))).toBe('lib');
            expect(fs.readlinkSync(path.join(pair.beta.envPath, 'lib64'))).toBe('lib');
            const alphaRoot = pair.alpha.envPath;
            const betaRoot = pair.beta.envPath;
            await pair.cleanup();
            expect(fs.existsSync(alphaRoot)).toBe(false);
            expect(fs.existsSync(betaRoot)).toBe(false);
            expect(fs.existsSync(sourceExecutable)).toBe(true);
        } finally {
            await pair.cleanup().catch(() => undefined);
        }

        const nonVenvRoot = path.join(root, 'non-venv');
        const nonVenvExecutable = writeFakeVenv(nonVenvRoot, {
            pyvenv: false,
            pythonScript: FAKE_NOTEBOOK_PYTHON_SCRIPT
        });
        let failure: unknown;
        try {
            await createTwoNotebookPythonTargets({ existingPython: nonVenvExecutable, tempBaseDir: path.join(root, 'unused-base') });
        } catch (error) {
            failure = error;
        }
        expect(failure).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((failure as NotebookHarnessPrerequisiteError).kind).toBe('python-venv-failed');
        expect((failure as Error).message).toMatch(/not a copyable virtual environment/);
    });
});

describe('bundle prerequisites and target matching', () => {
    it('detects missing bundles and bundles built without nuke-notebook', () => {
        const fakeRepo = makeTempDir('nuke-notebook-fake-repo-');
        const libDir = path.join(fakeRepo, 'applications', 'browser', 'lib');
        fs.mkdirSync(path.join(libDir, 'backend'), { recursive: true });
        fs.mkdirSync(path.join(libDir, 'frontend'), { recursive: true });
        const backendMain = path.join(libDir, 'backend', 'main.js');
        const frontendBundle = path.join(libDir, 'frontend', 'bundle.js');
        const frontendIndex = path.join(libDir, 'frontend', 'index.html');
        fs.writeFileSync(backendMain, '// backend\n', 'utf-8');
        fs.writeFileSync(frontendBundle, '// frontend\n', 'utf-8');
        fs.writeFileSync(frontendIndex, '<html></html>\n', 'utf-8');

        const extensionSet = path.join(libDir, 'extension-set.json');
        fs.writeFileSync(extensionSet, JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials'], excluded: [] }), 'utf-8');
        let error: unknown;
        try {
            assertNotebookBundleReady(fakeRepo);
        } catch (caught) {
            error = caught;
        }
        expect(error).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((error as NotebookHarnessPrerequisiteError).kind).toBe('missing-notebook-extension');
        expect((error as Error).message).toContain('yarn build:browser');
        expect((error as Error).message).toContain('nuke-notebook');

        // A genuinely pruned minimal bundle is allowed to omit the optional
        // notebook extension when the minimal profile is requested explicitly.
        expect(assertNotebookBundleReady(fakeRepo, { requireNotebookExtension: false }).backendMain).toBe(backendMain);
        let minimalPreflightError: unknown;
        try {
            preflightNotebookProfile({ repoRoot: fakeRepo, profile: 'minimal', pluginsSourceDir: path.join(fakeRepo, 'no-plugins') });
        } catch (caught) {
            minimalPreflightError = caught;
        }
        expect(minimalPreflightError).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((minimalPreflightError as NotebookHarnessPrerequisiteError).kind).toBe('missing-plugins');

        fs.writeFileSync(
            extensionSet,
            JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials', 'nuke-notebook'], excluded: [] }),
            'utf-8'
        );
        const ready = assertNotebookBundleReady(fakeRepo);
        expect(ready.backendMain).toBe(backendMain);
        expect(ready.frontendBundle).toBe(frontendBundle);

        fs.rmSync(backendMain);
        let missingError: unknown;
        try {
            assertNotebookBundleReady(fakeRepo);
        } catch (caught) {
            missingError = caught;
        }
        expect(missingError).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((missingError as NotebookHarnessPrerequisiteError).kind).toBe('missing-bundle');
        expect((missingError as Error).message).toContain('yarn build:browser');

        // Preflight validates the plugin source after bundle readiness.
        fs.writeFileSync(backendMain, '// backend\n', 'utf-8');
        let preflightError: unknown;
        try {
            preflightNotebookProfile({ repoRoot: fakeRepo, pluginsSourceDir: path.join(fakeRepo, 'no-plugins') });
        } catch (caught) {
            preflightError = caught;
        }
        expect(preflightError).toBeInstanceOf(NotebookHarnessPrerequisiteError);
        expect((preflightError as NotebookHarnessPrerequisiteError).kind).toBe('missing-plugins');
    });

    it('describes configured Python targets and matches picker rows by path first', () => {
        const root = makeTempDir();
        const venv = path.join(root, 'my-venv');
        fs.mkdirSync(path.join(venv, 'bin'), { recursive: true });
        const exe = path.join(venv, 'bin', 'python');
        fs.writeFileSync(exe, '#!/bin/sh\n', 'utf-8');
        fs.writeFileSync(path.join(venv, 'pyvenv.cfg'), 'home = /usr/bin\n', 'utf-8');
        const venvTarget = describePythonTarget(exe);
        expect(venvTarget.envPath).toBe(venv);
        expect(venvTarget.name).toBe('system');
        expect(venvTarget.nameCandidates).toEqual(expect.arrayContaining(['system', 'my-venv']));

        const conda = path.join(root, 'my-conda-env');
        fs.mkdirSync(path.join(conda, 'bin'), { recursive: true });
        fs.mkdirSync(path.join(conda, 'conda-meta'), { recursive: true });
        const condaExe = path.join(conda, 'bin', 'python');
        fs.writeFileSync(condaExe, '#!/bin/sh\n', 'utf-8');
        const condaTarget = describePythonTarget(condaExe);
        expect(condaTarget.name).toBe('my-conda-env');
        expect(condaTarget.nameCandidates).toContain('my-conda-env');

        const rootPrefix = path.join(root, 'miniconda');
        fs.mkdirSync(path.join(rootPrefix, 'bin'), { recursive: true });
        fs.mkdirSync(path.join(rootPrefix, 'conda-meta'), { recursive: true });
        fs.mkdirSync(path.join(rootPrefix, 'envs'), { recursive: true });
        const baseExe = path.join(rootPrefix, 'bin', 'python');
        fs.writeFileSync(baseExe, '#!/bin/sh\n', 'utf-8');
        expect(describePythonTarget(baseExe).name).toBe('base');

        const rows = [
            'system Python 3.12 · System Python · Notebook ready',
            `system Python 3.14 · System Python · ${venv} · Notebook ready`,
            'Other python'
        ];
        expect(selectTargetRowIndex(rows, venvTarget)).toBe(1);
        expect(selectTargetRowIndex(['my-conda-env Python 3.12 · Conda · Notebook ready'], condaTarget)).toBe(0);
        expect(selectTargetRowIndex(['system one', 'system two'], { ...venvTarget })).toBe(-1);
        expect(selectTargetRowIndex(['unrelated'], venvTarget)).toBe(-1);
        expect(selectTargetRowIndex([`custom ${exe}`], { ...venvTarget, envPath: '/not/shown', name: 'none' })).toBe(0);

        const workspaceBeta = path.join(root, 'workspace', '.venv', 'bin', 'python');
        fs.mkdirSync(path.dirname(workspaceBeta), { recursive: true });
        fs.writeFileSync(workspaceBeta, '#!/bin/sh\n', 'utf-8');
        const betaTarget = describePythonTarget(workspaceBeta);
        expect(betaTarget.nameCandidates).toEqual(expect.arrayContaining(['system', '.venv']));
        expect(
            selectTargetRowIndex(
                [
                    'system Python 3.14 · System Python · /one · Notebook ready',
                    'system Python 3.14 · System Python · /two · Notebook ready',
                    '.venv (workspace)Python 3.14 · venv · Notebook ready'
                ],
                betaTarget
            )
        ).toBe(2);
    });

    it('locates the repository root from nested directories', () => {
        expect(findRepoRoot(path.join(repoRoot, 'tests', 'ui'))).toBe(repoRoot);
        expect(() => findRepoRoot(makeTempDir())).toThrow(/Could not find the NukeIDE repository root/);
    });
});
