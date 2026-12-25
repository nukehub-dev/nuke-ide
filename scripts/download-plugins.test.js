// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    assertSafePluginDestination,
    buildDownloadPackage,
    downloadPlugins,
    parseArgs,
    pruneForbiddenPluginDirectories,
    resolveDownloadPlan,
    runDownload
} from './download-plugins.js';
import { REQUIRED_PLUGINS, loadCompatibilityPluginManifest } from './plugin-profiles.js';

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

const COMPATIBILITY_VERSIONS = Object.fromEntries(
    Object.entries(loadCompatibilityPluginManifest().plugins).map(([id, pin]) => [id, pin.version])
);

const BUILTIN_IDS = ['eclipse-theia.builtin-extension-pack', 'pkief.material-icon-theme'];
const MS_PYTHON_IDS = COMPATIBILITY_IDS.filter((id) => id.startsWith('ms-python.'));
const MS_TOOLSAI_IDS = COMPATIBILITY_IDS.filter((id) => id.startsWith('ms-toolsai.'));

function writePluginDir(pluginsDir, directoryName, identity, options = {}) {
    const pluginDir = path.join(pluginsDir, directoryName ?? identity);
    const [publisher, ...rest] = identity.split('.');
    const manifestPath = options.nested ? path.join(pluginDir, 'extension', 'package.json') : path.join(pluginDir, 'package.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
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

function writeProfilePlugin(pluginsDir, id, options = {}) {
    const { directoryName, ...rest } = options;
    return writePluginDir(pluginsDir, directoryName ?? id, id, {
        ...rest,
        nested: rest.nested ?? id === 'vscode.python',
        version: rest.version ?? COMPATIBILITY_VERSIONS[id] ?? '1.0.0'
    });
}

function makePlan(profileName, repoRoot) {
    return resolveDownloadPlan({
        ...(profileName === undefined ? {} : { profileName }),
        rootPackagePath: path.resolve(process.cwd(), 'package.json'),
        repoRoot
    });
}

function seedPluginTree(pluginsDir, entries = COMPATIBILITY_IDS) {
    fs.mkdirSync(pluginsDir, { recursive: true });
    for (const id of [...REQUIRED_PLUGINS, ...entries]) {
        writeProfilePlugin(pluginsDir, id);
    }
}

function createStubRepoRoot() {
    const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-orchestration-'));
    const theiaBin = path.join(repoRoot, 'node_modules', '@theia', 'cli', 'bin', 'theia.js');
    fs.mkdirSync(path.dirname(theiaBin), { recursive: true });
    fs.writeFileSync(theiaBin, '// stub\n');
    return repoRoot;
}

function fakeTheiaRunner(options = {}) {
    return (runOptions) => {
        const tempPackage = JSON.parse(fs.readFileSync(path.join(runOptions.cwd, 'package.json'), 'utf-8'));
        const workDir = tempPackage.theiaPluginsDir;
        for (const id of REQUIRED_PLUGINS) {
            if (!fs.existsSync(path.join(workDir, id))) {
                writeProfilePlugin(workDir, id);
            }
        }
        for (const id of Object.keys(tempPackage.theiaPlugins)) {
            if (fs.existsSync(path.join(workDir, id))) {
                continue;
            }
            writeProfilePlugin(workDir, id);
        }
        if (typeof options.populate === 'function') {
            options.populate({ workDir, tempPackage, runOptions });
        }
        return options.status ?? 0;
    };
}

function leftoverPluginWorkDirs(repoRoot) {
    return fs
        .readdirSync(repoRoot)
        .filter((name) => name.startsWith('.plugins-download-') || name.startsWith('.plugins-previous-'))
        .sort();
}

describe('download-plugins wrapper', () => {
    it('parses profile and plan arguments', () => {
        expect(parseArgs([])).toEqual({ plan: false, help: false });
        expect(parseArgs(['--profile', 'native'])).toEqual({ plan: false, help: false, profile: 'native' });
        expect(parseArgs(['--profile=bridge', '--plan'])).toEqual({ plan: true, help: false, profile: 'bridge' });
        expect(parseArgs(['--help'])).toEqual({ plan: false, help: true });
        expect(() => parseArgs(['--profile'])).toThrow(/Missing value/);
        expect(() => parseArgs(['--unknown'])).toThrow(/Unknown argument/);
    });

    it('builds a native default download package and keeps explicit legacy compatibility pins', () => {
        const rootPackagePath = path.resolve(process.cwd(), 'package.json');
        const defaultPlan = resolveDownloadPlan({ rootPackagePath });
        const legacy = resolveDownloadPlan({ profileName: 'legacy', rootPackagePath });
        const native = resolveDownloadPlan({ profileName: 'native', rootPackagePath });
        const minimal = resolveDownloadPlan({ profileName: 'minimal', rootPackagePath });
        const defaultPackage = buildDownloadPackage(defaultPlan);
        const legacyPackage = buildDownloadPackage(legacy);
        const nativePackage = buildDownloadPackage(native);

        expect(defaultPlan.profile).toBe('native');
        expect(defaultPlan.compatibilityPins).toEqual({});
        expect(defaultPlan.forbiddenIds).toEqual(['ms-python.python', 'ms-toolsai.jupyter']);
        expect(defaultPlan.forbiddenPrefixes).toEqual(['ms-python.', 'ms-toolsai.']);
        expect(defaultPlan.requiredIds).toEqual(expect.arrayContaining(REQUIRED_PLUGINS));
        expect(Object.keys(defaultPackage.theiaPlugins).sort()).toEqual([...BUILTIN_IDS].sort());
        expect(Object.keys(defaultPackage.theiaPlugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))).toBe(
            false
        );
        expect(path.isAbsolute(defaultPackage.theiaPluginsDir)).toBe(true);
        expect(path.isAbsolute(legacyPackage.theiaPluginsDir)).toBe(true);
        expect(Object.keys(legacyPackage.theiaPlugins)).toEqual(expect.arrayContaining(COMPATIBILITY_IDS));
        expect(Object.keys(legacy.compatibilityPins).sort()).toEqual([...COMPATIBILITY_IDS].sort());
        expect(Object.keys(nativePackage.theiaPlugins)).toEqual(expect.arrayContaining(BUILTIN_IDS));
        expect(Object.keys(nativePackage.theiaPlugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))).toBe(
            false
        );
        expect(Object.keys(minimal.plugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))).toBe(false);
        for (const id of COMPATIBILITY_IDS) {
            expect(defaultPackage.theiaPluginsExcludeIds).toContain(id);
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
            expect(Object.keys(observed.tempPackage.theiaPlugins).sort()).toEqual([...BUILTIN_IDS].sort());
            expect(
                Object.keys(observed.tempPackage.theiaPlugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))
            ).toBe(false);
            expect(observed.tempPackage.theiaPluginsExcludeIds).toEqual(expect.arrayContaining(COMPATIBILITY_IDS));
            expect(fs.existsSync(observed.tempDir)).toBe(false);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('prunes all obsolete Microsoft provider directories for the native default while preserving built-ins and unrelated plugins', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-prune-native-'));
        try {
            const plan = makePlan(undefined, repoRoot);
            seedPluginTree(plan.pluginsDir);
            writePluginDir(plan.pluginsDir, 'renamed-python-provider', 'ms-python.debugpy');
            writePluginDir(plan.pluginsDir, 'renamed-jupyter-provider', 'ms-toolsai.jupyter-renderers', { nested: true });
            writePluginDir(plan.pluginsDir, 'example.helper', 'example.helper');
            writePluginDir(plan.pluginsDir, 'ms-python.notes-manifest', 'ms-python.notes');
            fs.mkdirSync(path.join(plan.pluginsDir, 'ms-python.notes'));
            fs.mkdirSync(path.join(plan.pluginsDir, 'not-a-plugin'));
            fs.writeFileSync(path.join(plan.pluginsDir, 'keep.txt'), 'keep');

            const messages = [];
            const removed = pruneForbiddenPluginDirectories(plan, { log: (message) => messages.push(message) });
            expect(removed).toEqual([...COMPATIBILITY_IDS, 'renamed-jupyter-provider', 'renamed-python-provider'].sort());
            for (const id of COMPATIBILITY_IDS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(false);
            }
            for (const id of ['renamed-jupyter-provider', 'renamed-python-provider']) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(false);
            }
            for (const id of REQUIRED_PLUGINS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            for (const kept of ['example.helper', 'ms-python.notes', 'ms-python.notes-manifest', 'not-a-plugin', 'keep.txt']) {
                expect(fs.existsSync(path.join(plan.pluginsDir, kept)), kept).toBe(true);
            }
            expect(fs.readFileSync(path.join(plan.pluginsDir, 'keep.txt'), 'utf-8')).toBe('keep');
            expect(messages).toHaveLength(1);
            expect(messages[0]).toContain('profile "native"');
            expect(messages[0]).toContain('pruned');
            expect(messages[0]).toContain('ms-python.python');
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('prunes only confirmed pinned forbidden providers and preserves manifestless directories', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-prune-ownership-'));
        try {
            const plan = makePlan(undefined, repoRoot);
            seedPluginTree(plan.pluginsDir, []);
            fs.mkdirSync(path.join(plan.pluginsDir, 'ms-python.notes'));
            fs.mkdirSync(path.join(plan.pluginsDir, 'ms-toolsai.notes'));
            fs.mkdirSync(path.join(plan.pluginsDir, 'ms-python.python'));
            writePluginDir(plan.pluginsDir, 'ms-python.unrelated-manifest', 'example.notes');
            writePluginDir(plan.pluginsDir, 'ms-python.unrelated-dotted', 'host.notes');
            writeProfilePlugin(plan.pluginsDir, 'ms-python.debugpy');
            writeProfilePlugin(plan.pluginsDir, 'ms-toolsai.jupyter-renderers', { directoryName: 'renamed-provider', nested: true });

            const removed = pruneForbiddenPluginDirectories(plan, { log: () => undefined });
            expect(removed).toEqual(['ms-python.debugpy', 'renamed-provider']);
            for (const kept of [
                'ms-python.notes',
                'ms-toolsai.notes',
                'ms-python.python',
                'ms-python.unrelated-manifest',
                'ms-python.unrelated-dotted'
            ]) {
                expect(fs.existsSync(path.join(plan.pluginsDir, kept)), kept).toBe(true);
            }
            for (const id of REQUIRED_PLUGINS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('prunes only the forbidden provider suite for bridge and native-with-python and nothing for legacy', () => {
        for (const [profile, expectedRemoved, expectedKept] of [
            ['bridge', MS_PYTHON_IDS, MS_TOOLSAI_IDS],
            ['native-with-python', MS_TOOLSAI_IDS, MS_PYTHON_IDS],
            ['legacy', [], COMPATIBILITY_IDS]
        ]) {
            const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), `nuke-download-prune-${profile}-`));
            try {
                const plan = makePlan(profile, repoRoot);
                seedPluginTree(plan.pluginsDir);
                const removed = pruneForbiddenPluginDirectories(plan, { log: () => undefined });
                expect(removed, profile).toEqual([...expectedRemoved].sort());
                for (const id of expectedRemoved) {
                    expect(fs.existsSync(path.join(plan.pluginsDir, id)), `${profile} removed ${id}`).toBe(false);
                }
                for (const id of [...REQUIRED_PLUGINS, ...expectedKept]) {
                    expect(fs.existsSync(path.join(plan.pluginsDir, id)), `${profile} kept ${id}`).toBe(true);
                }
            } finally {
                fs.rmSync(repoRoot, { recursive: true, force: true });
            }
        }
    });

    it('never follows symlinks or removes required built-ins while pruning obsolete providers', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-prune-symlink-'));
        try {
            const plan = makePlan(undefined, repoRoot);
            seedPluginTree(plan.pluginsDir, []);
            const external = path.join(repoRoot, 'external-provider');
            writePluginDir(external, 'provider', 'ms-python.python');
            const externalPlugin = path.join(external, 'provider');
            if (process.platform !== 'win32') {
                fs.symlinkSync(externalPlugin, path.join(plan.pluginsDir, 'ms-python.python'), 'dir');
                fs.symlinkSync(externalPlugin, path.join(plan.pluginsDir, 'alias-provider'), 'dir');
                fs.symlinkSync(externalPlugin, path.join(plan.pluginsDir, 'ms-python.notes'), 'dir');
            }
            const removed = pruneForbiddenPluginDirectories(plan, { log: () => undefined });
            expect(removed, process.platform === 'win32' ? undefined : 'symlink matched by pinned forbidden name only').toEqual(
                process.platform === 'win32' ? [] : ['ms-python.python']
            );
            expect(fs.readFileSync(path.join(externalPlugin, 'package.json'), 'utf-8')).toContain('ms-python');
            if (process.platform !== 'win32') {
                expect(fs.lstatSync(path.join(plan.pluginsDir, 'alias-provider')).isSymbolicLink()).toBe(true);
                expect(fs.lstatSync(path.join(plan.pluginsDir, 'ms-python.notes')).isSymbolicLink()).toBe(true);
            }
            for (const id of REQUIRED_PLUGINS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }

            const protectedPlan = {
                ...plan,
                forbiddenIds: [...plan.forbiddenIds, ...REQUIRED_PLUGINS],
                forbiddenPrefixes: [...plan.forbiddenPrefixes, 'vscode.', 'pkief.']
            };
            seedPluginTree(plan.pluginsDir);
            const protectedRemoved = pruneForbiddenPluginDirectories(protectedPlan, { log: () => undefined });
            expect(protectedRemoved).toEqual([...COMPATIBILITY_IDS].sort());
            for (const id of REQUIRED_PLUGINS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), `protected ${id}`).toBe(true);
            }
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('refuses symlinked or non-directory plugin roots before downloading or pruning', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan(undefined, repoRoot);
            const external = path.join(repoRoot, 'external-plugins');
            seedPluginTree(external);
            fs.symlinkSync(external, plan.pluginsDir, 'dir');

            expect(() => assertSafePluginDestination(plan.pluginsDir)).toThrow(/Refusing .*symlinked plugin/);
            expect(() => pruneForbiddenPluginDirectories(plan, { log: () => undefined })).toThrow(/Refusing .*symlinked plugin/);
            let runnerCalled = false;
            expect(() =>
                downloadPlugins(plan, {
                    repoRoot,
                    log: () => undefined,
                    run: () => {
                        runnerCalled = true;
                        return 0;
                    }
                })
            ).toThrow(/Refusing .*symlinked plugin/);
            expect(runnerCalled).toBe(false);
            expect(() =>
                runDownload(plan, {
                    repoRoot,
                    run: () => {
                        runnerCalled = true;
                        return 0;
                    }
                })
            ).toThrow(/Refusing .*symlinked plugin/);
            expect(runnerCalled).toBe(false);
            for (const id of [...REQUIRED_PLUGINS, ...COMPATIBILITY_IDS]) {
                expect(fs.existsSync(path.join(external, id)), id).toBe(true);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);

            fs.unlinkSync(plan.pluginsDir);
            fs.writeFileSync(plan.pluginsDir, 'not a directory');
            expect(() => pruneForbiddenPluginDirectories(plan, { log: () => undefined })).toThrow(/Refusing .*non-directory plugin/);
            expect(() => downloadPlugins(plan, { repoRoot, log: () => undefined, run: () => 0 })).toThrow(/non-directory plugin/);
            expect(() => runDownload(plan, { repoRoot, run: () => 0 })).toThrow(/non-directory plugin/);
            expect(fs.readFileSync(plan.pluginsDir, 'utf-8')).toBe('not a directory');
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('returns no removals when the plugin directory is missing or has no forbidden sets', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-prune-missing-'));
        try {
            const nativePlan = makePlan(undefined, repoRoot);
            expect(pruneForbiddenPluginDirectories(nativePlan, { log: () => undefined })).toEqual([]);

            const legacyPlan = makePlan('legacy', repoRoot);
            expect(pruneForbiddenPluginDirectories(legacyPlan, { log: () => undefined })).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('downloads into an isolated verified tree and atomically replaces legacy providers for native', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan(undefined, repoRoot);
            seedPluginTree(plan.pluginsDir);
            writeProfilePlugin(plan.pluginsDir, 'eclipse-theia.builtin-extension-pack');
            fs.mkdirSync(path.join(plan.pluginsDir, 'ms-python.notes'));
            fs.writeFileSync(path.join(plan.pluginsDir, 'keep.txt'), 'keep');
            fs.writeFileSync(path.join(plan.pluginsDir, '.nuke-plugin-profile.json'), '{"schema":1}');

            const messages = [];
            let observedWorkDir;
            const result = downloadPlugins(plan, {
                repoRoot,
                log: (message) => messages.push(message),
                run: fakeTheiaRunner({
                    populate: ({ workDir, tempPackage }) => {
                        observedWorkDir = workDir;
                        expect(workDir).not.toBe(plan.pluginsDir);
                        expect(path.dirname(workDir)).toBe(repoRoot);
                        expect(path.basename(workDir)).toMatch(/^\.plugins-download-native-/);
                        expect(tempPackage.theiaPluginsDir).toBe(workDir);
                        expect(fs.existsSync(path.join(plan.pluginsDir, 'ms-python.python'))).toBe(true);
                    }
                })
            });
            expect(result.profile).toBe('native');
            expect(result.installedDir).toBe(plan.pluginsDir);
            expect(result.verifiedProviders).toEqual([]);
            for (const id of COMPATIBILITY_IDS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(false);
            }
            for (const id of REQUIRED_PLUGINS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            expect(fs.existsSync(path.join(plan.pluginsDir, 'eclipse-theia.builtin-extension-pack'))).toBe(true);
            expect(fs.existsSync(path.join(plan.pluginsDir, 'ms-python.notes'))).toBe(true);
            expect(fs.readFileSync(path.join(plan.pluginsDir, 'keep.txt'), 'utf-8')).toBe('keep');
            expect(fs.existsSync(path.join(plan.pluginsDir, '.nuke-plugin-profile.json'))).toBe(false);
            expect(fs.existsSync(observedWorkDir)).toBe(false);
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
            expect(messages.join('\n')).toContain('profile "native" verified no Microsoft compatibility providers required');
            expect(messages.join('\n')).toContain(`installed verified plugins into ${plan.pluginsDir}`);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('installs the complete pinned legacy provider tree explicitly', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan('legacy', repoRoot);
            const result = downloadPlugins(plan, { repoRoot, log: () => undefined, run: fakeTheiaRunner() });
            expect(result.profile).toBe('legacy');
            expect([...result.verifiedProviders].sort()).toEqual([...COMPATIBILITY_IDS].sort());
            for (const id of [...REQUIRED_PLUGINS, ...COMPATIBILITY_IDS]) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            for (const id of COMPATIBILITY_IDS) {
                const manifest = JSON.parse(fs.readFileSync(path.join(plan.pluginsDir, id, 'package.json'), 'utf-8'));
                expect(manifest.version, id).toBe(COMPATIBILITY_VERSIONS[id]);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('leaves the existing shared tree untouched when verification misses vscode.ipynb', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan(undefined, repoRoot);
            seedPluginTree(plan.pluginsDir);
            writeProfilePlugin(plan.pluginsDir, 'eclipse-theia.builtin-extension-pack');
            expect(() =>
                downloadPlugins(plan, {
                    repoRoot,
                    log: () => undefined,
                    run: fakeTheiaRunner({
                        populate: ({ workDir }) => fs.rmSync(path.join(workDir, 'vscode.ipynb'), { recursive: true, force: true })
                    })
                })
            ).toThrow(/Plugin download for profile "native" failed verification:[\s\S]*vscode\.ipynb/);
            for (const id of COMPATIBILITY_IDS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            for (const id of REQUIRED_PLUGINS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('leaves the existing shared tree untouched when a retained provider entrypoint is broken', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan('legacy', repoRoot);
            seedPluginTree(plan.pluginsDir);
            writeProfilePlugin(plan.pluginsDir, 'eclipse-theia.builtin-extension-pack');
            expect(() =>
                downloadPlugins(plan, {
                    repoRoot,
                    log: () => undefined,
                    run: fakeTheiaRunner({
                        populate: ({ workDir }) => {
                            const manifestPath = path.join(workDir, 'ms-toolsai.jupyter', 'package.json');
                            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
                            manifest.browser = './dist/extension.web.bundle.js';
                            fs.writeFileSync(manifestPath, JSON.stringify(manifest));
                        }
                    })
                })
            ).toThrow(
                /Plugin download for profile "legacy" failed verification:[\s\S]*ms-toolsai\.jupyter.*browser entrypoint "\.\/dist\/extension\.web\.bundle\.js" is missing/
            );
            for (const id of COMPATIBILITY_IDS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            for (const id of REQUIRED_PLUGINS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('fails with actionable guidance and removes the isolated directory on download error', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan('legacy', repoRoot);
            seedPluginTree(plan.pluginsDir);
            expect(() =>
                downloadPlugins(plan, {
                    repoRoot,
                    log: () => undefined,
                    run: fakeTheiaRunner({ status: 7 })
                })
            ).toThrow(
                /Theia plugin download failed with exit code 7 for profile "legacy"[\s\S]*NUKE_PLUGIN_PROFILE=legacy yarn download:plugins/
            );
            for (const id of COMPATIBILITY_IDS) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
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
