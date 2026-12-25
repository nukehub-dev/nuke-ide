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
    resolveDownloadPlan,
    runDownload
} from './download-plugins.js';
import { FORBIDDEN_PLUGIN_IDS, REQUIRED_PLUGINS } from './plugin-inventory.js';

const BUILTIN_IDS = ['eclipse-theia.builtin-extension-pack', 'pkief.material-icon-theme'];
const EXPECTED_EXCLUDE_IDS = [
    ...JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8')).theiaPluginsExcludeIds,
    ...FORBIDDEN_PLUGIN_IDS
];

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
    if (Array.isArray(options.extensionDependencies)) {
        manifest.extensionDependencies = options.extensionDependencies;
    }
    if (Array.isArray(options.extensionPack)) {
        manifest.extensionPack = options.extensionPack;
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

function writeRequiredPlugin(pluginsDir, id) {
    if (id === 'vscode.ipynb') {
        return writePluginDir(pluginsDir, id, id, {
            main: './extension.js',
            browser: './extension.web.js',
            files: ['extension.js', 'extension.web.js']
        });
    }
    if (id === 'vscode.python') {
        return writePluginDir(pluginsDir, id, id, {
            nested: true,
            main: './extension.js',
            files: ['extension.js']
        });
    }
    if (id === 'vscode.builtin-notebook-renderers') {
        return writePluginDir(pluginsDir, id, id, {
            contributes: { notebookRenderer: [{ id: 'builtin', entrypoint: './renderer.js' }] },
            files: ['renderer.js']
        });
    }
    return writePluginDir(pluginsDir, id, id);
}

function writePlanPlugin(pluginsDir, id) {
    if (REQUIRED_PLUGINS.includes(id)) {
        if (!fs.existsSync(path.join(pluginsDir, id))) {
            writeRequiredPlugin(pluginsDir, id);
        }
        return;
    }
    if (!fs.existsSync(path.join(pluginsDir, id))) {
        writePluginDir(pluginsDir, id, id);
    }
}

function makePlan(repoRoot) {
    return resolveDownloadPlan({
        rootPackagePath: path.resolve(process.cwd(), 'package.json'),
        repoRoot
    });
}

function seedPluginTree(pluginsDir, extraIds = []) {
    fs.mkdirSync(pluginsDir, { recursive: true });
    for (const id of REQUIRED_PLUGINS) {
        writeRequiredPlugin(pluginsDir, id);
    }
    for (const id of BUILTIN_IDS) {
        writePlanPlugin(pluginsDir, id);
    }
    for (const id of extraIds) {
        writePluginDir(pluginsDir, id, id);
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
                writeRequiredPlugin(workDir, id);
            }
        }
        for (const id of Object.keys(tempPackage.theiaPlugins)) {
            if (fs.existsSync(path.join(workDir, id))) {
                continue;
            }
            writePlanPlugin(workDir, id);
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
    it('parses plan and help arguments and rejects unknown arguments', () => {
        expect(parseArgs([])).toEqual({ plan: false, help: false });
        expect(parseArgs(['--plan'])).toEqual({ plan: true, help: false });
        expect(parseArgs(['--help'])).toEqual({ plan: false, help: true });
        expect(() => parseArgs(['--unknown'])).toThrow(/Unknown argument/);
        expect(() => parseArgs(['native'])).toThrow(/Unknown argument/);
    });

    it('builds a built-in-only download plan and package', () => {
        const rootPackagePath = path.resolve(process.cwd(), 'package.json');
        const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
        const plan = resolveDownloadPlan({ rootPackagePath });
        expect(Object.keys(plan).sort()).toEqual([
            'excludeIds',
            'plugins',
            'pluginsDir',
            'requiredIds',
            'rootPackagePath',
            'theiaPluginsDir'
        ]);
        expect(Object.keys(plan.plugins).sort()).toEqual([...BUILTIN_IDS].sort());
        expect(plan.requiredIds).toEqual(REQUIRED_PLUGINS);
        expect(plan.excludeIds).toEqual(EXPECTED_EXCLUDE_IDS);
        expect(plan.excludeIds).toEqual(expect.arrayContaining(['vscode.prompt', 'vscode.terminal-suggest', ...FORBIDDEN_PLUGIN_IDS]));

        const downloadPackage = buildDownloadPackage(plan);
        expect(downloadPackage).toEqual({
            private: true,
            theiaPluginsDir: plan.pluginsDir,
            theiaPlugins: plan.plugins,
            theiaPluginsExcludeIds: plan.excludeIds
        });
        expect(path.isAbsolute(downloadPackage.theiaPluginsDir)).toBe(true);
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
            expect(observed.tempPackage.theiaPluginsDir).toBe(plan.pluginsDir);
            expect(Object.keys(observed.tempPackage.theiaPlugins).sort()).toEqual([...BUILTIN_IDS].sort());
            expect(observed.tempPackage.theiaPluginsExcludeIds).toEqual(plan.excludeIds);
            expect(fs.existsSync(observed.tempDir)).toBe(false);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('downloads into an isolated verified tree, omits retired Microsoft providers and preserves unrelated projects', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan(repoRoot);
            seedPluginTree(plan.pluginsDir);
            writePluginDir(plan.pluginsDir, 'ms-python.python', 'ms-python.python');
            writePluginDir(plan.pluginsDir, 'renamed-stale', 'ms-toolsai.jupyter', { nested: true });
            const privateProject = path.join(plan.pluginsDir, 'private-notes');
            fs.mkdirSync(privateProject, { recursive: true });
            fs.writeFileSync(
                path.join(privateProject, 'package.json'),
                JSON.stringify({ name: 'private-notes', private: true, version: '1.0.0', scripts: { test: 'echo notes' } })
            );
            fs.writeFileSync(path.join(privateProject, 'notes.md'), 'keep these private notes\n');
            const notesProject = path.join(plan.pluginsDir, 'lab-notes');
            fs.mkdirSync(notesProject, { recursive: true });
            fs.writeFileSync(path.join(notesProject, 'package.json'), JSON.stringify({ name: 'lab-notes', version: '1.0.0' }));
            fs.writeFileSync(path.join(notesProject, 'todo.txt'), 'keep lab notes\n');
            fs.mkdirSync(path.join(plan.pluginsDir, 'example.notes'));
            fs.mkdirSync(path.join(plan.pluginsDir, 'not-a-plugin'));
            fs.writeFileSync(path.join(plan.pluginsDir, 'keep.txt'), 'keep');
            fs.writeFileSync(path.join(plan.pluginsDir, '.nuke-plugins.json'), '{"schema":1,"plugins":[]}');
            fs.writeFileSync(path.join(plan.pluginsDir, '.nuke-plugin-profile.json'), '{"schema":1,"profile":"legacy"}');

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
                        expect(path.basename(workDir)).toMatch(/^\.plugins-download-/);
                        expect(tempPackage.theiaPluginsDir).toBe(workDir);
                        expect(Object.keys(tempPackage.theiaPlugins).sort()).toEqual([...BUILTIN_IDS].sort());
                        expect(tempPackage.theiaPluginsExcludeIds).toEqual(plan.excludeIds);
                        expect(fs.existsSync(path.join(plan.pluginsDir, 'ms-python.python'))).toBe(true);
                        expect(fs.existsSync(path.join(workDir, 'ms-python.python'))).toBe(false);
                        expect(fs.existsSync(path.join(workDir, 'renamed-stale'))).toBe(false);
                        expect(fs.existsSync(path.join(workDir, 'private-notes'))).toBe(true);
                        expect(fs.readFileSync(path.join(workDir, 'private-notes', 'notes.md'), 'utf-8')).toBe(
                            'keep these private notes\n'
                        );
                        expect(fs.existsSync(path.join(workDir, 'lab-notes', 'todo.txt'))).toBe(true);
                        expect(fs.existsSync(path.join(workDir, 'example.notes'))).toBe(true);
                        expect(fs.existsSync(path.join(workDir, 'not-a-plugin'))).toBe(true);
                        expect(fs.readFileSync(path.join(workDir, 'keep.txt'), 'utf-8')).toBe('keep');
                        expect(fs.existsSync(path.join(workDir, '.nuke-plugins.json'))).toBe(false);
                        expect(fs.existsSync(path.join(workDir, '.nuke-plugin-profile.json'))).toBe(false);
                    }
                })
            });
            expect(Object.keys(result).sort()).toEqual(['installedDir', 'installedIds', 'warnings']);
            expect(result.installedDir).toBe(plan.pluginsDir);
            expect(result.installedIds).toEqual(expect.arrayContaining([...REQUIRED_PLUGINS, ...BUILTIN_IDS]));
            expect(result.installedIds).not.toContain('private-notes');
            expect(result.installedIds).not.toContain('lab-notes');
            for (const stale of ['ms-python.python', 'renamed-stale']) {
                expect(fs.existsSync(path.join(plan.pluginsDir, stale)), stale).toBe(false);
            }
            for (const id of [...REQUIRED_PLUGINS, ...BUILTIN_IDS]) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            for (const kept of ['private-notes', 'lab-notes', 'example.notes', 'not-a-plugin']) {
                expect(fs.existsSync(path.join(plan.pluginsDir, kept)), kept).toBe(true);
            }
            expect(fs.readFileSync(path.join(plan.pluginsDir, 'private-notes', 'notes.md'), 'utf-8')).toBe('keep these private notes\n');
            expect(fs.readFileSync(path.join(plan.pluginsDir, 'lab-notes', 'todo.txt'), 'utf-8')).toBe('keep lab notes\n');
            expect(fs.readFileSync(path.join(plan.pluginsDir, 'keep.txt'), 'utf-8')).toBe('keep');
            expect(fs.existsSync(path.join(plan.pluginsDir, '.nuke-plugins.json'))).toBe(false);
            expect(fs.existsSync(path.join(plan.pluginsDir, '.nuke-plugin-profile.json'))).toBe(false);
            expect(fs.existsSync(observedWorkDir)).toBe(false);
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
            const output = messages.join('\n');
            expect(output).toContain('omitted 2 retired Microsoft provider directories');
            expect(output).toContain('ms-python.python');
            expect(output).toContain('renamed-stale');
            expect(output).toContain('verified');
            expect(output).toContain(`installed verified plugins into ${plan.pluginsDir}`);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('fails verification for an unpinned plugin without deleting the existing shared tree', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan(repoRoot);
            seedPluginTree(plan.pluginsDir);
            writePluginDir(plan.pluginsDir, 'example.unpinned', 'example.unpinned');
            expect(() =>
                downloadPlugins(plan, {
                    repoRoot,
                    log: () => undefined,
                    run: fakeTheiaRunner()
                })
            ).toThrow(
                /Plugin download failed verification:[\s\S]*plugin "example\.unpinned" is deployed outside the pinned plugin inventory/
            );
            expect(fs.existsSync(path.join(plan.pluginsDir, 'example.unpinned'))).toBe(true);
            for (const id of [...REQUIRED_PLUGINS, ...BUILTIN_IDS]) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('leaves the existing shared tree untouched when verification misses vscode.ipynb', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan(repoRoot);
            seedPluginTree(plan.pluginsDir, ['example.stale']);
            expect(() =>
                downloadPlugins(plan, {
                    repoRoot,
                    log: () => undefined,
                    run: fakeTheiaRunner({
                        populate: ({ workDir }) => fs.rmSync(path.join(workDir, 'vscode.ipynb'), { recursive: true, force: true })
                    })
                })
            ).toThrow(/Plugin download failed verification:[\s\S]*required plugin "vscode\.ipynb" is missing/);
            expect(fs.existsSync(path.join(plan.pluginsDir, 'example.stale'))).toBe(true);
            for (const id of [...REQUIRED_PLUGINS, ...BUILTIN_IDS]) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('leaves the existing shared tree untouched when a browser entrypoint is broken', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan(repoRoot);
            seedPluginTree(plan.pluginsDir);
            expect(() =>
                downloadPlugins(plan, {
                    repoRoot,
                    log: () => undefined,
                    run: fakeTheiaRunner({
                        populate: ({ workDir }) => {
                            writePluginDir(workDir, 'vscode.ipynb', 'vscode.ipynb', {
                                main: './extension.js',
                                browser: './dist/missing.js',
                                files: ['extension.js']
                            });
                        }
                    })
                })
            ).toThrow(
                /Plugin download failed verification:[\s\S]*plugin "vscode\.ipynb" browser entrypoint "\.\/dist\/missing\.js" is missing/
            );
            for (const id of [...REQUIRED_PLUGINS, ...BUILTIN_IDS]) {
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
            const plan = makePlan(repoRoot);
            seedPluginTree(plan.pluginsDir);
            expect(() =>
                downloadPlugins(plan, {
                    repoRoot,
                    log: () => undefined,
                    run: fakeTheiaRunner({ status: 7 })
                })
            ).toThrow(/Theia plugin download failed with exit code 7[\s\S]*yarn download:plugins/);
            for (const id of [...REQUIRED_PLUGINS, ...BUILTIN_IDS]) {
                expect(fs.existsSync(path.join(plan.pluginsDir, id)), id).toBe(true);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('refuses symlinked or non-directory plugin roots before downloading', () => {
        const repoRoot = createStubRepoRoot();
        try {
            const plan = makePlan(repoRoot);
            const external = path.join(repoRoot, 'external-plugins');
            seedPluginTree(external);
            fs.symlinkSync(external, plan.pluginsDir, 'dir');

            expect(() => assertSafePluginDestination(plan.pluginsDir)).toThrow(/Refusing .*symlinked plugin/);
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
            for (const id of [...REQUIRED_PLUGINS, ...BUILTIN_IDS]) {
                expect(fs.existsSync(path.join(external, id)), id).toBe(true);
            }
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);

            fs.unlinkSync(plan.pluginsDir);
            fs.writeFileSync(plan.pluginsDir, 'not a directory');
            expect(() => assertSafePluginDestination(plan.pluginsDir)).toThrow(/Refusing .*non-directory plugin/);
            expect(() => downloadPlugins(plan, { repoRoot, log: () => undefined, run: () => 0 })).toThrow(/non-directory plugin/);
            expect(() => runDownload(plan, { repoRoot, run: () => 0 })).toThrow(/non-directory plugin/);
            expect(fs.readFileSync(plan.pluginsDir, 'utf-8')).toBe('not a directory');
            expect(leftoverPluginWorkDirs(repoRoot)).toEqual([]);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });

    it('fails with actionable guidance when Theia CLI is missing', () => {
        const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-missing-cli-'));
        try {
            const plan = resolveDownloadPlan({
                rootPackagePath: path.resolve(process.cwd(), 'package.json'),
                repoRoot
            });
            expect(() => runDownload(plan, { repoRoot })).toThrow(/Theia CLI is missing/);
        } finally {
            fs.rmSync(repoRoot, { recursive: true, force: true });
        }
    });
});
