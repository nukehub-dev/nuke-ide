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

    it('verifies the shared tree for the unset default and stages explicit profiles per launch', () => {
        const { root } = createFakeRepo();
        try {
            const defaultPlan = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} });
            expect(defaultPlan.profile).toBeUndefined();
            const defaultStaged = stageLaunchPlugins(defaultPlan, root);
            expect(defaultStaged.staged).toBe(false);
            expect(defaultStaged.pluginsDir).toBe(defaultPlan.sharedPluginsDir);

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
            const broken = resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} });
            expect(() => stageLaunchPlugins(broken, root)).toThrow(/failed legacy profile verification/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });

    it('validates the generated extension set for the selected profile before launch', () => {
        const { root } = createFakeRepo();
        try {
            const browserSet = path.join(root, 'applications', 'browser', 'lib', 'extension-set.json');
            expect(resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} }).effectiveProfile).toBe('legacy');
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
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).not.toThrow();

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
            fs.writeFileSync(browserSet, '{ bad json');
            expect(() => resolveStartPlan({ repoRoot: root, appDirName: 'browser', env: {} })).toThrow(/Invalid extension-set manifest/);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
