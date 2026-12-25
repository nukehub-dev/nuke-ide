// @ts-check
import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
    NUKE_PLUGIN_PROFILES as CORE_PROFILES,
    isNativeNotebookExecutionProfile,
    isNukePythonActionOwnerProfile,
    normalizePluginProfile
} from '../extensions/nuke-core/src/common/nuke-plugin-profile.ts';
import { NUKE_PLUGIN_PROFILES as HARNESS_PROFILES } from '../tests/ui/notebook-profile-launcher.ts';
import {
    DEFAULT_DOWNLOAD_PROFILE,
    DEFAULT_PROFILE,
    PROFILES,
    SUPPORTED_PROFILES,
    loadCompatibilityPluginManifest,
    resolveDownloadPlan,
    resolveProfileName
} from './plugin-profiles.js';
import { PLUGIN_PROFILES, OPTIONAL, computeExclusion } from './with-extension-set.js';
import { resolveStartPlan } from './start-with-plugin-profile.js';
import { configureElectronPluginEnvironment } from '../applications/electron/scripts/electron-plugin-runtime.js';
import { checkProfileExtensionCompatibility } from './stage-electron-plugins.js';

const VARIANTS = (profile) => [profile, profile.toUpperCase(), ` ${profile} `, ` ${profile.toUpperCase()} `];

function makeTempRepo() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-profile-parity-'));
    for (const app of ['browser', 'electron']) {
        const dir = path.join(root, 'applications', app);
        fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'package.json'), '{}');
    }
    fs.mkdirSync(path.join(root, 'plugins'), { recursive: true });
    const repoPkg = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf-8'));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ theiaPlugins: repoPkg.theiaPlugins }));
    return root;
}

function writeAppManifest(root, profile) {
    const included =
        profile === 'minimal' ? ['nuke-core', 'nuke-essentials'] : ['nuke-core', 'nuke-essentials', 'nuke-notebook', 'nuke-python'];
    for (const app of ['browser', 'electron']) {
        fs.writeFileSync(
            path.join(root, 'applications', app, 'lib', 'extension-set.json'),
            JSON.stringify({ version: 1, included, excluded: [] })
        );
    }
}

describe('plugin profile contract parity', () => {
    it('keeps every registry aligned on all five profiles', () => {
        expect([...SUPPORTED_PROFILES]).toEqual([...CORE_PROFILES]);
        expect(Object.keys(PROFILES)).toEqual([...CORE_PROFILES]);
        expect(Object.keys(PLUGIN_PROFILES)).toEqual([...CORE_PROFILES]);
        expect([...HARNESS_PROFILES]).toEqual([...CORE_PROFILES]);
        for (const profile of CORE_PROFILES) {
            expect(PLUGIN_PROFILES[profile]).toEqual({
                requiredExtensions: [...PROFILES[profile].requiredExtensions],
                minimal: PROFILES[profile].minimal === true
            });
            expect(isNativeNotebookExecutionProfile(profile)).toBe(PROFILES[profile].notebookExecution);
        }
    });

    it('accepts every profile and case/whitespace variant across Core and script validators', () => {
        for (const profile of CORE_PROFILES) {
            for (const variant of VARIANTS(profile)) {
                expect(normalizePluginProfile(variant), `Core ${variant}`).toBe(profile);
                expect(resolveProfileName(variant), `resolveProfileName ${variant}`).toBe(profile);
                expect(
                    computeExclusion(Object.keys(OPTIONAL), { NUKE_PLUGIN_PROFILE: variant }).excluded,
                    `with-extension-set ${variant}`
                ).toEqual(expect.any(Array));
            }
        }
    });

    it('rejects unknown profiles with the same actionable error in Core and scripts', () => {
        const expected =
            'Unknown plugin profile "mystery". Known profiles: legacy, bridge, native, native-with-python, minimal. ' +
            'Set NUKE_PLUGIN_PROFILE to one of these values, or leave it unset to use native.';
        expect(() => normalizePluginProfile('mystery')).toThrow(expected);
        expect(() => resolveProfileName('mystery')).toThrow(expected);
        expect(() => computeExclusion(Object.keys(OPTIONAL), { NUKE_PLUGIN_PROFILE: 'mystery' })).toThrow(expected);
        const env = { NUKE_PLUGIN_PROFILE: 'mystery' };
        expect(() => configureElectronPluginEnvironment({ isPackaged: false, env, argv: [] })).toThrow(expected);
        expect(() => isNativeNotebookExecutionProfile('mystery')).toThrow(expected);
        expect(() => isNukePythonActionOwnerProfile('mystery')).toThrow(expected);
    });

    it('defaults unset/empty/whitespace runtime and download profiles to native while explicit legacy keeps pinned providers', () => {
        expect(DEFAULT_PROFILE).toBe('native');
        expect(DEFAULT_DOWNLOAD_PROFILE).toBe('native');
        const rootPackagePath = path.resolve(process.cwd(), 'package.json');
        for (const value of [undefined, '', '   ']) {
            expect(normalizePluginProfile(value)).toBe('native');
            expect(resolveProfileName(value)).toBe('native');
        }
        for (const options of [{}, { profileName: undefined }, { profileName: '' }, { profileName: '   ' }, { envProfile: undefined }]) {
            const downloadPlan = resolveDownloadPlan({ ...options, rootPackagePath });
            expect(downloadPlan.profile, JSON.stringify(options)).toBe('native');
            expect(Object.keys(downloadPlan.plugins).some((id) => id.startsWith('ms-python.') || id.startsWith('ms-toolsai.'))).toBe(false);
            expect(downloadPlan.compatibilityPins).toEqual({});
        }
        const legacyPlan = resolveDownloadPlan({ profileName: 'legacy', rootPackagePath });
        const compatibilityIds = Object.keys(loadCompatibilityPluginManifest().plugins);
        expect(legacyPlan.profile).toBe('legacy');
        expect(Object.keys(legacyPlan.plugins)).toEqual(expect.arrayContaining(compatibilityIds));
        expect(Object.keys(legacyPlan.compatibilityPins).sort()).toEqual([...compatibilityIds].sort());
        expect(computeExclusion(Object.keys(OPTIONAL), {}).excluded).toEqual(['nukelab-integration']);
        const sharedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-profile-shared-'));
        try {
            const sharedEnv = {};
            expect(() =>
                configureElectronPluginEnvironment({
                    isPackaged: false,
                    env: sharedEnv,
                    argv: [],
                    devPluginsDir: sharedDir
                })
            ).toThrow(/complete verified "native" plugin profile[\s\S]*required plugin "vscode\.ipynb" is missing/);
            expect(sharedEnv).toEqual({});
        } finally {
            fs.rmSync(sharedDir, { recursive: true, force: true });
        }
    });

    it('validates launch and Electron packaging extension sets identically for all profiles and variants', () => {
        const root = makeTempRepo();
        try {
            for (const profile of CORE_PROFILES) {
                writeAppManifest(root, profile);
                for (const variant of VARIANTS(profile)) {
                    const browser = resolveStartPlan({
                        repoRoot: root,
                        appDirName: 'browser',
                        env: { NUKE_PLUGIN_PROFILE: variant }
                    });
                    expect(browser.profile, `start browser ${variant}`).toBe(profile);
                    expect(browser.effectiveProfile, `start effective ${variant}`).toBe(profile);
                    expect(() => checkProfileExtensionCompatibility(variant, path.join(root, 'applications', 'electron'))).not.toThrow();
                }
            }
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});
