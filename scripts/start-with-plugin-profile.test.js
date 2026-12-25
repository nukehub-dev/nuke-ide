// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { resolveStartPlan, stageLaunchPlugins } from './start-with-plugin-profile.js';
import { loadCompatibilityPluginManifest } from './plugin-profiles.js';

const REQUIRED = [
    'vscode.ipynb',
    'vscode.python',
    'vscode.builtin-notebook-renderers',
    'pkief.material-icon-theme',
    ...Object.keys(loadCompatibilityPluginManifest().plugins)
];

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
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ theiaPlugins: repoPkg.theiaPlugins }));
    const plugins = path.join(root, 'plugins');
    fs.mkdirSync(plugins, { recursive: true });
    const compatibility = loadCompatibilityPluginManifest().plugins;
    for (const id of REQUIRED) {
        const dir = path.join(plugins, id);
        fs.mkdirSync(dir, { recursive: true });
        const [publisher, ...rest] = id.split('.');
        const version = compatibility[id]?.version ?? '1.0.0';
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ publisher, name: rest.join('.'), version }));
    }
    return { root, plugins };
}

describe('start-with-plugin-profile', () => {
    it('validates application names, normalized profiles and conflicting plugin sources', () => {
        const { root } = createFakeRepo();
        try {
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: '' })).toThrow(/Usage/);
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'unknown' })).toThrow(/Unknown application/);
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { NUKE_PLUGIN_PROFILE: 'bogus' } })).toThrow(
                /Unknown plugin profile/
            );
            expect(resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { NUKE_PLUGIN_PROFILE: '  Native ' } }).profile).toBe(
                'native'
            );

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
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('stages the native default from a compatibility download and reuses a shared tree only when it verifies', () => {
        const { root } = createFakeRepo();
        try {
            const defaultPlan = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} });
            expect(defaultPlan.profile).toBe('native');
            expect(defaultPlan.explicitProfile).toBeUndefined();
            const defaultStaged = stageLaunchPlugins(defaultPlan, root);
            try {
                expect(defaultStaged.staged).toBe(true);
                expect(defaultStaged.pluginsDir).not.toBe(defaultPlan.sharedPluginsDir);
                expect(fs.existsSync(path.join(defaultStaged.pluginsDir, 'ms-python.python'))).toBe(false);
                const manifest = JSON.parse(fs.readFileSync(path.join(defaultStaged.pluginsDir, '.nuke-plugin-profile.json'), 'utf-8'));
                expect(manifest.profile).toBe('native');
            } finally {
                if (defaultStaged.staged) {
                    fs.rmSync(defaultStaged.pluginsDir, { recursive: true, force: true });
                }
            }

            const legacyPlan = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { NUKE_PLUGIN_PROFILE: ' Legacy ' } });
            const legacyStaged = stageLaunchPlugins(legacyPlan, root);
            expect(legacyStaged.staged).toBe(false);
            expect(legacyStaged.pluginsDir).toBe(legacyPlan.sharedPluginsDir);

            const nativePlan = resolveStartPlan({ repoRoot: root, appDirName: 'electron', env: { NUKE_PLUGIN_PROFILE: ' Native ' } });
            const first = stageLaunchPlugins(nativePlan, root);
            const second = stageLaunchPlugins(nativePlan, root);
            try {
                expect(first.staged).toBe(true);
                expect(second.staged).toBe(true);
                expect(first.pluginsDir).not.toBe(second.pluginsDir);
                expect(fs.existsSync(path.join(first.pluginsDir, '.nuke-plugin-profile.json'))).toBe(true);
                expect(fs.existsSync(path.join(first.pluginsDir, 'ms-python.python'))).toBe(false);
                expect(fs.existsSync(path.join(second.pluginsDir, '.nuke-plugin-profile.json'))).toBe(true);
                for (const staged of [first, second]) {
                    const manifest = JSON.parse(fs.readFileSync(path.join(staged.pluginsDir, '.nuke-plugin-profile.json'), 'utf-8'));
                    expect(manifest.profile).toBe('native');
                }
            } finally {
                fs.rmSync(first.pluginsDir, { recursive: true, force: true });
                fs.rmSync(second.pluginsDir, { recursive: true, force: true });
            }

            const shared = path.join(root, 'plugins');
            fs.rmSync(path.join(shared, 'ms-python.python'), { recursive: true, force: true });
            const brokenLegacy = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { NUKE_PLUGIN_PROFILE: 'legacy' } });
            expect(() => stageLaunchPlugins(brokenLegacy, root)).toThrow(/required plugin "ms-python\.python" is missing/);
            fs.rmSync(path.join(shared, 'vscode.ipynb'), { recursive: true, force: true });
            const brokenDefault = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} });
            expect(() => stageLaunchPlugins(brokenDefault, root)).toThrow(/required plugin "vscode\.ipynb" is missing/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('fails closed when the shared plugin tree contains a symlinked provider directory', () => {
        const { root, plugins } = createFakeRepo();
        try {
            for (const entry of fs.readdirSync(plugins)) {
                if (entry.startsWith('ms-python.') || entry.startsWith('ms-toolsai.')) {
                    fs.rmSync(path.join(plugins, entry), { recursive: true, force: true });
                }
            }
            const external = path.join(root, 'external-ms-python');
            fs.mkdirSync(external, { recursive: true });
            fs.writeFileSync(
                path.join(external, 'package.json'),
                JSON.stringify({ publisher: 'ms-python', name: 'python', version: '2026.2.0' })
            );
            fs.symlinkSync(external, path.join(plugins, 'ms-python.python'), 'dir');

            const plan = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} });
            expect(plan.profile).toBe('native');
            expect(() => stageLaunchPlugins(plan, root)).toThrow(/Refusing to verify symlinked plugin directory/);
            expect(fs.readdirSync(root).filter((name) => name.startsWith('.plugins-run-'))).toEqual([]);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('validates the generated extension set for the selected profile before launch', () => {
        const { root } = createFakeRepo();
        try {
            const browserSet = path.join(root, 'applications', 'browser', 'lib', 'extension-set.json');
            expect(resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} }).effectiveProfile).toBe('native');
            expect(resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { NUKE_PLUGIN_PROFILE: ' NATIVE ' } }).profile).toBe(
                'native'
            );

            // A stale extension set missing a required native extension fails closed.
            fs.writeFileSync(
                browserSet,
                JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials', 'nuke-python'], excluded: [] })
            );
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { NUKE_PLUGIN_PROFILE: 'native' } })).toThrow(
                /requires nuke-notebook/
            );
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(/requires nuke-notebook/);
            expect(resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { NUKE_PLUGIN_PROFILE: 'legacy' } }).profile).toBe(
                'legacy'
            );

            // Missing or malformed manifests fail closed for legacy too.
            fs.writeFileSync(
                browserSet,
                JSON.stringify({ version: 1, included: ['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'] })
            );
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'electron', env: { NUKE_PLUGIN_PROFILE: 'minimal' } })).toThrow(
                /requires a pruned extension set/
            );
            fs.rmSync(browserSet);
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(/Extension-set manifest is missing/);
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: { NUKE_PLUGIN_PROFILE: 'legacy' } })).toThrow(
                /Extension-set manifest is missing/
            );
            fs.writeFileSync(browserSet, '{ bad json');
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(/Invalid extension-set manifest/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
