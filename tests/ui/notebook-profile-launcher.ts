import { ChildProcess, spawn, spawnSync } from 'child_process';
import { createRequire } from 'module';
import * as fs from 'fs';
import * as http from 'http';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

/**
 * Profile-aware Playwright launcher for opt-in native notebook execution
 * evidence.
 *
 * Every launch owns a disposable plugin-profile staging directory, workspace,
 * Theia config directory, runtime/temp/Jupyter roots and log file. It never
 * reuses a developer server or personal plugin/config directories, never
 * downloads plugins, and kills only the exact process group it started.
 *
 * No app-side test hooks are required or added: the app is launched through
 * its normal browser backend entry point with a build-owned plugin directory
 * and `NUKE_PLUGIN_PROFILE`.
 */

export const NUKE_PLUGIN_PROFILES = ['legacy', 'bridge', 'native', 'native-with-python', 'minimal'] as const;
export type NotebookProfileName = (typeof NUKE_PLUGIN_PROFILES)[number];
export const DEFAULT_NOTEBOOK_PROFILE: NotebookProfileName = 'native';

export const NOTEBOOK_SERVER_HOST = '127.0.0.1';
export const NATIVE_SMOKE_NOTEBOOK = 'native-smoke.ipynb';
export const NATIVE_TWO_TARGET_NOTEBOOK = 'native-two-targets.ipynb';
export const NOTEBOOK_TARGET_MARKER_MODULE = 'nuke_target_marker';
export const NOTEBOOK_TARGET_MARKERS = { alpha: 'alpha', beta: 'beta' } as const;
export const NOTEBOOK_SETTINGS_RELATIVE_PATH = '.nuke-ide/settings.json';
export const NUKE_PLUGINS_DIR_ENV = 'NUKE_PLUGINS_DIR';
export const NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV = 'NUKE_KEEP_NOTEBOOK_ARTIFACTS';
export const NUKE_NOTEBOOK_TEST_PYTHON_ENV = 'NUKE_NOTEBOOK_TEST_PYTHON';

export const NATIVE_SMOKE_CELL_IDS = {
    markdown: 'smoke-md-001',
    setup: 'smoke-code-001',
    print: 'smoke-code-002'
} as const;

export const NATIVE_TWO_TARGET_CELL_IDS = {
    markdown: 'two-target-md-001',
    setup: 'two-target-code-001',
    dependent: 'two-target-code-002'
} as const;

const TEMP_ROOT_PREFIX = 'nuke-notebook-e2e-';
const PYTHON_TARGET_PREFIX = 'nuke-notebook-target-';
const DEFAULT_READY_TIMEOUT_MS = 120_000;
const DEFAULT_STOP_TIMEOUT_MS = 5_000;
const DEFAULT_LOG_LIMIT = 256 * 1024;
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nXQAAAAASUVORK5CYII=';

export type NotebookHarnessPrerequisiteKind =
    | 'missing-bundle'
    | 'missing-notebook-extension'
    | 'missing-plugins'
    | 'missing-python'
    | 'python-venv-failed'
    | 'python-packages-failed';

/** Expected-only setup failure: specs may skip on this, never on assertions. */
export class NotebookHarnessPrerequisiteError extends Error {
    constructor(
        readonly kind: NotebookHarnessPrerequisiteKind,
        message: string
    ) {
        super(message);
        this.name = 'NotebookHarnessPrerequisiteError';
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

export interface PluginProfilePlan {
    readonly name: string;
    readonly description: string;
    readonly notebookExecution: boolean;
    readonly nativeExtensions?: string[];
    readonly plugins: Record<string, string>;
    readonly excludeIds: string[];
    readonly forbiddenIds: string[];
    readonly forbiddenPrefixes?: string[];
    readonly requiredIds: string[];
    readonly excludeIdsFromRoot: string[];
}

export interface StagedPluginProfileManifest {
    readonly schema: number;
    readonly profile: string;
    readonly description: string;
    readonly notebookExecution: boolean;
    readonly nativeExtensions?: string[];
    readonly forbiddenIds: string[];
    readonly forbiddenPrefixes?: string[];
    readonly requiredIds: string[];
    readonly plugins: string[];
}

export interface PluginDirectoryVerification {
    readonly valid: boolean;
    readonly errors: string[];
    readonly installedIds: string[];
}

interface PluginProfilesModule {
    readonly SUPPORTED_PROFILES: string[];
    readonly REQUIRED_PLUGINS: string[];
    resolveProfileName(value: string | undefined, options?: { allowUnset?: boolean }): string;
    resolvePluginProfile(profileName: string, rootPackage: Record<string, unknown>): PluginProfilePlan;
    resolvePluginProfileFromRootPackage(profileName: string, rootPackagePath: string): PluginProfilePlan;
    verifyPluginDirectory(profileName: string, dir: string, rootPackagePath?: string): PluginDirectoryVerification;
    stagePluginDirectory(profileName: string, rootPackagePath: string, sourceDir: string, outDir: string): StagedPluginProfileManifest;
}

const pluginModules = new Map<string, PluginProfilesModule>();

/** Walk up from `startDir` until the NukeIDE repository root is found. */
export function findRepoRoot(startDir = process.cwd()): string {
    let current = path.resolve(startDir);
    for (;;) {
        if (
            fs.existsSync(path.join(current, 'scripts', 'plugin-profiles.js')) &&
            fs.existsSync(path.join(current, 'applications', 'browser')) &&
            fs.existsSync(path.join(current, 'package.json'))
        ) {
            return current;
        }
        const parent = path.dirname(current);
        if (parent === current) {
            throw new Error(`Could not find the NukeIDE repository root from ${startDir}`);
        }
        current = parent;
    }
}

/** Validate/normalize a profile name against the shared build-owned profile registry. */
export function assertNotebookProfileName(value: string | undefined, repoRoot = findRepoRoot()): NotebookProfileName {
    const pluginProfiles = loadPluginProfiles(repoRoot);
    return pluginProfiles.resolveProfileName(value, { allowUnset: false }) as NotebookProfileName;
}

function loadPluginProfiles(repoRoot: string): PluginProfilesModule {
    const cached = pluginModules.get(repoRoot);
    if (cached) {
        return cached;
    }
    const requireFromRoot = createRequire(path.join(repoRoot, 'package.json'));
    const loaded = requireFromRoot(path.join(repoRoot, 'scripts', 'plugin-profiles.js')) as PluginProfilesModule;
    if (!loaded || typeof loaded.stagePluginDirectory !== 'function' || typeof loaded.verifyPluginDirectory !== 'function') {
        throw new Error(`scripts/plugin-profiles.js at ${repoRoot} does not export the expected staging/verification API`);
    }
    pluginModules.set(repoRoot, loaded);
    return loaded;
}

function pluginPackageId(pjson: Record<string, unknown> | undefined): string | undefined {
    if (!pjson || typeof pjson !== 'object') {
        return undefined;
    }
    const publisher = typeof pjson.publisher === 'string' ? pjson.publisher : '';
    const name = typeof pjson.name === 'string' ? pjson.name : '';
    if (!name) {
        return undefined;
    }
    if (!publisher && name.includes('.')) {
        return name;
    }
    return publisher ? `${publisher}.${name}` : name;
}

function normalizePluginId(id: string): string {
    return String(id || '')
        .trim()
        .toLowerCase();
}

function pluginSourceGuidance(sourceDir: string, profile: string = DEFAULT_NOTEBOOK_PROFILE): string {
    const normalized = profile.trim().toLowerCase();
    const command =
        normalized && normalized !== DEFAULT_NOTEBOOK_PROFILE
            ? `NUKE_PLUGIN_PROFILE=${normalized} yarn download:plugins`
            : 'yarn download:plugins';
    return (
        `Open VSX plugins are not available at ${sourceDir}. ` +
        `Run "${command}" once (or set NUKE_PLUGINS_DIR to an already downloaded plugin directory), ` +
        'then rerun with NUKE_NOTEBOOK_E2E=1. Tests never download plugins.'
    );
}

/** Fail with actionable guidance when the downloaded plugin tree is absent or empty. */
export function assertPluginSourceDirectory(sourceDir: string, profile: string = DEFAULT_NOTEBOOK_PROFILE): void {
    const resolved = path.resolve(sourceDir);
    let stats: fs.Stats;
    try {
        stats = fs.statSync(resolved);
    } catch {
        throw new NotebookHarnessPrerequisiteError('missing-plugins', pluginSourceGuidance(resolved, profile));
    }
    if (!stats.isDirectory()) {
        throw new NotebookHarnessPrerequisiteError('missing-plugins', pluginSourceGuidance(resolved, profile));
    }
    const hasPlugin = fs
        .readdirSync(resolved, { withFileTypes: true })
        .some((entry) => entry.isDirectory() && findPluginPackageJson(path.join(resolved, entry.name)) !== undefined);
    if (!hasPlugin) {
        throw new NotebookHarnessPrerequisiteError('missing-plugins', pluginSourceGuidance(resolved, profile));
    }
}

export function readStagedProfileManifest(stagedDir: string): StagedPluginProfileManifest {
    const manifestPath = path.join(stagedDir, '.nuke-plugin-profile.json');
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`Staged plugin directory ${stagedDir} has no .nuke-plugin-profile.json manifest`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch (error) {
        throw new Error(`Invalid staged profile manifest at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Staged profile manifest at ${manifestPath} must be a JSON object`);
    }
    return parsed as StagedPluginProfileManifest;
}

function findPluginPackageJson(pluginRoot: string): string | undefined {
    for (const candidate of [path.join(pluginRoot, 'package.json'), path.join(pluginRoot, 'extension', 'package.json')]) {
        if (fs.existsSync(candidate)) {
            return candidate;
        }
    }
    return undefined;
}

/** List normalized plugin IDs present in a staged plugin directory. */
export function inspectPluginIdentities(stagedDir: string): string[] {
    const resolved = path.resolve(stagedDir);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
        throw new Error(`Staged plugin directory does not exist: ${resolved}`);
    }
    const ids: string[] = [];
    for (const entry of fs.readdirSync(resolved, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
            continue;
        }
        const manifestPath = findPluginPackageJson(path.join(resolved, entry.name));
        if (!manifestPath) {
            continue;
        }
        let pjson: Record<string, unknown>;
        try {
            pjson = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
        } catch (error) {
            throw new Error(`Invalid plugin manifest at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
        }
        const id = normalizePluginId(pluginPackageId(pjson) || entry.name);
        if (id) {
            ids.push(id);
        }
    }
    return ids.sort();
}

/**
 * Verify a staged plugin directory and its profile manifest, returning the
 * sorted installed plugin IDs. Logs are never treated as the source of truth.
 */
export function assertProfilePlugins(stagedDir: string, profile: string, repoRoot = findRepoRoot()): string[] {
    const profileName = assertNotebookProfileName(profile);
    const resolved = path.resolve(stagedDir);
    const pluginProfiles = loadPluginProfiles(repoRoot);
    const rootPackagePath = path.join(repoRoot, 'package.json');
    const verification = pluginProfiles.verifyPluginDirectory(profileName, resolved, rootPackagePath);
    const errors = [...verification.errors];
    const manifest = readStagedProfileManifest(resolved);
    if (manifest.schema !== 1) {
        errors.push(`unexpected staged manifest schema ${String(manifest.schema)} (expected 1)`);
    }
    if (normalizePluginId(manifest.profile) !== profileName) {
        errors.push(`staged manifest profile "${String(manifest.profile)}" does not match requested "${profileName}"`);
    }
    const installed = [...verification.installedIds].map(normalizePluginId).sort();
    const listed = Array.isArray(manifest.plugins) ? manifest.plugins.map(normalizePluginId).sort() : [];
    if (JSON.stringify(listed) !== JSON.stringify(installed)) {
        errors.push(`staged manifest plugin list [${listed.join(', ')}] does not match staged directory [${installed.join(', ')}]`);
    }
    const plan = pluginProfiles.resolvePluginProfileFromRootPackage(profileName, rootPackagePath);
    const forbidden = new Set(plan.forbiddenIds.map(normalizePluginId));
    const forbiddenPrefixes = Array.isArray(plan.forbiddenPrefixes) ? plan.forbiddenPrefixes.map(normalizePluginId) : [];
    for (const id of installed) {
        if (forbidden.has(id) || forbiddenPrefixes.some((prefix) => id.startsWith(prefix))) {
            errors.push(`forbidden plugin "${id}" is staged for profile "${profileName}"`);
        }
    }
    for (const required of plan.requiredIds) {
        if (!installed.includes(normalizePluginId(required))) {
            errors.push(`required plugin "${required}" is missing from staged profile "${profileName}"`);
        }
    }
    const manifestForbidden = Array.isArray(manifest.forbiddenIds) ? manifest.forbiddenIds.map(normalizePluginId).sort() : [];
    if (JSON.stringify(manifestForbidden) !== JSON.stringify([...plan.forbiddenIds].map(normalizePluginId).sort())) {
        errors.push(`staged manifest forbiddenIds do not match profile "${profileName}"`);
    }
    if (plan.forbiddenPrefixes && Array.isArray(manifest.forbiddenPrefixes)) {
        const manifestPrefixes = manifest.forbiddenPrefixes.map(normalizePluginId).sort();
        if (JSON.stringify(manifestPrefixes) !== JSON.stringify([...forbiddenPrefixes].sort())) {
            errors.push(`staged manifest forbiddenPrefixes do not match profile "${profileName}"`);
        }
    }
    if (errors.length > 0) {
        throw new Error(`Staged plugin directory ${resolved} is not a valid "${profileName}" profile:\n- ${errors.join('\n- ')}`);
    }
    return installed;
}

export interface StageProfilePluginsOptions {
    readonly profile?: NotebookProfileName;
    readonly sourceDir: string;
    readonly outDir: string;
    readonly repoRoot?: string;
}

/**
 * Stage a build-owned plugin profile from an already downloaded plugin tree
 * using scripts/plugin-profiles.js. Never downloads anything and never
 * mutates the source tree.
 */
export function stageProfilePlugins(options: StageProfilePluginsOptions): StagedPluginProfileManifest {
    const repoRoot = options.repoRoot ?? findRepoRoot();
    const profile = assertNotebookProfileName(options.profile ?? DEFAULT_NOTEBOOK_PROFILE);
    const sourceDir = path.resolve(options.sourceDir);
    const outDir = path.resolve(options.outDir);
    assertPluginSourceDirectory(sourceDir, profile);
    const pluginProfiles = loadPluginProfiles(repoRoot);
    let manifest: StagedPluginProfileManifest;
    try {
        manifest = pluginProfiles.stagePluginDirectory(profile, path.join(repoRoot, 'package.json'), sourceDir, outDir);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/required plugin .* is missing/i.test(message) || /plugin directory does not exist/i.test(message)) {
            throw new NotebookHarnessPrerequisiteError('missing-plugins', `${message}\n${pluginSourceGuidance(sourceDir, profile)}`);
        }
        throw error;
    }
    assertProfilePlugins(outDir, profile, repoRoot);
    return manifest;
}

export interface IsolatedLayoutOptions {
    readonly baseDir?: string;
    readonly workspace?: string;
}

export interface IsolatedLayout {
    readonly rootDir: string;
    readonly workspace: string;
    readonly ownsWorkspace: boolean;
    readonly configDir: string;
    readonly runtimeDir: string;
    readonly tmpDir: string;
    readonly homeDir: string;
    readonly jupyterRuntimeDir: string;
    readonly jupyterConfigDir: string;
    readonly jupyterDataDir: string;
    readonly ipythonDir: string;
    readonly xdgConfigHome: string;
    readonly xdgDataHome: string;
    readonly xdgCacheHome: string;
    readonly stagedPluginsDir: string;
    readonly logsDir: string;
    readonly logPath: string;
}

/** True only when `candidate` is strictly inside `parent` after resolution. */
export function isPathInside(parent: string, candidate: string): boolean {
    const parentResolved = path.resolve(parent);
    const childResolved = path.resolve(candidate);
    const relative = path.relative(parentResolved, childResolved);
    return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/**
 * Create a disposable, isolated directory layout under a unique mkdtemp root.
 * Configuration, runtime, temp, Jupyter and plugin staging paths all live
 * inside that root and never point at the developer's home/config folders.
 */
export function createIsolatedLayout(options: IsolatedLayoutOptions = {}): IsolatedLayout {
    const baseDir = path.resolve(options.baseDir ?? os.tmpdir());
    fs.mkdirSync(baseDir, { recursive: true });
    const rootDir = fs.mkdtempSync(path.join(baseDir, TEMP_ROOT_PREFIX));
    const makeDir = (relativePath: string, mode?: number): string => {
        const dir = path.join(rootDir, relativePath);
        fs.mkdirSync(dir, { recursive: true, mode });
        if (mode !== undefined) {
            fs.chmodSync(dir, mode);
        }
        return dir;
    };
    const workspace = options.workspace ? path.resolve(options.workspace) : path.join(rootDir, 'workspace');
    fs.mkdirSync(workspace, { recursive: true });
    const ownsWorkspace = isPathInside(rootDir, workspace);
    const configDir = makeDir('config');
    const runtimeDir = makeDir('runtime', 0o700);
    const tmpDir = makeDir('tmp');
    const homeDir = makeDir('home');
    const jupyterRuntimeDir = makeDir('jupyter/runtime', 0o700);
    const jupyterConfigDir = makeDir('jupyter/config');
    const jupyterDataDir = makeDir('jupyter/data');
    const ipythonDir = makeDir('ipython');
    const xdgConfigHome = makeDir('xdg/config');
    const xdgDataHome = makeDir('xdg/data');
    const xdgCacheHome = makeDir('xdg/cache');
    const stagedPluginsDir = makeDir('plugins');
    const logsDir = makeDir('logs');
    return {
        rootDir,
        workspace,
        ownsWorkspace,
        configDir,
        runtimeDir,
        tmpDir,
        homeDir,
        jupyterRuntimeDir,
        jupyterConfigDir,
        jupyterDataDir,
        ipythonDir,
        xdgConfigHome,
        xdgDataHome,
        xdgCacheHome,
        stagedPluginsDir,
        logsDir,
        logPath: path.join(logsDir, 'server.log')
    };
}

function assertSafeManagedTempRoot(rootDir: string): void {
    const resolved = path.resolve(rootDir);
    if (!path.basename(resolved).startsWith(TEMP_ROOT_PREFIX)) {
        throw new Error(`Refusing to remove unmanaged temp directory ${resolved}`);
    }
}

export interface CleanupLayoutOptions {
    /** Preserve artifacts on failure or when explicitly requested. */
    readonly preserve?: boolean;
    /** Copy preserved artifacts here (e.g. testInfo.outputPath()) before removing the temp root. */
    readonly artifactDir?: string;
    /** Set false in contract tests to ignore/override the ambient keep env var. */
    readonly keepEnvOverride?: boolean;
}

export interface CleanupLayoutResult {
    readonly removed: boolean;
    readonly preservedPath?: string;
    readonly logPath: string;
}

/**
 * Remove a disposable layout, or preserve it for debugging when requested,
 * when `NUKE_KEEP_NOTEBOOK_ARTIFACTS=1`, or on failure (`preserve: true`).
 * Only directories with the managed `nuke-notebook-e2e-` prefix may be removed.
 */
export function cleanupIsolatedLayout(layout: IsolatedLayout, options: CleanupLayoutOptions = {}): CleanupLayoutResult {
    const rootDir = path.resolve(layout.rootDir);
    assertSafeManagedTempRoot(rootDir);
    const keepFromEnv = options.keepEnvOverride === false ? false : process.env[NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV] === '1';
    const preserve = options.preserve === true || keepFromEnv;
    if (!fs.existsSync(rootDir)) {
        return { removed: true, logPath: layout.logPath };
    }
    if (preserve) {
        if (!options.artifactDir) {
            return { removed: false, preservedPath: rootDir, logPath: layout.logPath };
        }
        const artifactDir = path.resolve(options.artifactDir);
        fs.mkdirSync(path.dirname(artifactDir), { recursive: true });
        fs.rmSync(artifactDir, { recursive: true, force: true });
        fs.cpSync(rootDir, artifactDir, { recursive: true });
        fs.rmSync(rootDir, { recursive: true, force: true });
        const relativeLog = path.relative(rootDir, layout.logPath);
        return {
            removed: true,
            preservedPath: artifactDir,
            logPath: relativeLog ? path.join(artifactDir, relativeLog) : artifactDir
        };
    }
    fs.rmSync(rootDir, { recursive: true, force: true });
    return { removed: true, logPath: layout.logPath };
}

export function validateServerPort(port: number): number {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid server port ${String(port)}; expected an integer 1..65535`);
    }
    return port;
}

/**
 * Format the browser URL. The backend binds the explicit loopback IPv4 address
 * but the page uses `localhost` because Theia's output webviews only allow the
 * `localhost` host pattern in this browser (raw IP hosts load about:blank#blocked).
 */
export function formatServerUrl(port: number, pageHost = 'localhost'): string {
    if (pageHost !== 'localhost' && pageHost !== NOTEBOOK_SERVER_HOST) {
        throw new Error(`Unsupported browser host "${pageHost}"; expected localhost or ${NOTEBOOK_SERVER_HOST}`);
    }
    return `http://${pageHost}:${validateServerPort(port)}`;
}

/** Backend arguments for a dedicated, freshly spawned browser server. */
export function buildBackendArgs(options: { workspace: string; port: number; stagedPluginsDir: string }): string[] {
    const port = validateServerPort(options.port);
    return [
        path.resolve(options.workspace),
        `--port=${port}`,
        `--hostname=${NOTEBOOK_SERVER_HOST}`,
        `--plugins=local-dir:${path.resolve(options.stagedPluginsDir)}`
    ];
}

export interface BackendEnvironmentOptions {
    readonly layout: IsolatedLayout;
    readonly profile: NotebookProfileName | string;
    readonly baseEnv?: NodeJS.ProcessEnv;
    readonly extraEnv?: NodeJS.ProcessEnv;
}

/**
 * Build the isolated backend environment: profile plugin directory, temp
 * Theia config, runtime/TMP/Jupyter roots and home all stay inside the layout.
 */
export function buildBackendEnv(options: BackendEnvironmentOptions): NodeJS.ProcessEnv {
    const profile = assertNotebookProfileName(options.profile);
    const { layout } = options;
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(options.baseEnv ?? process.env)) {
        if (typeof value === 'string') {
            env[key] = value;
        }
    }
    delete env.THEIA_PLUGINS;
    delete env.THEIA_DEFAULT_PLUGINS;
    delete env.THEIA_CONFIG_DIR;
    delete env.NUKE_PLUGIN_PROFILE;
    delete env.NUKE_NOTEBOOK_TEST_PYTHON;
    env.THEIA_CONFIG_DIR = layout.configDir;
    env.THEIA_DEFAULT_PLUGINS = `local-dir:${layout.stagedPluginsDir}`;
    env.NUKE_PLUGIN_PROFILE = profile;
    env.XDG_RUNTIME_DIR = layout.runtimeDir;
    env.TMPDIR = layout.tmpDir;
    env.TMP = layout.tmpDir;
    env.TEMP = layout.tmpDir;
    env.JUPYTER_RUNTIME_DIR = layout.jupyterRuntimeDir;
    env.JUPYTER_CONFIG_DIR = layout.jupyterConfigDir;
    env.JUPYTER_DATA_DIR = layout.jupyterDataDir;
    env.IPYTHONDIR = layout.ipythonDir;
    env.XDG_CONFIG_HOME = layout.xdgConfigHome;
    env.XDG_DATA_HOME = layout.xdgDataHome;
    env.XDG_CACHE_HOME = layout.xdgCacheHome;
    env.MPLCONFIGDIR = path.join(layout.xdgConfigHome, 'matplotlib');
    env.HOME = layout.homeDir;
    env.USERPROFILE = layout.homeDir;
    if (options.extraEnv) {
        for (const [key, value] of Object.entries(options.extraEnv)) {
            if (typeof value === 'string') {
                env[key] = value;
            }
        }
    }
    return env;
}

export interface NotebookBundlePrerequisites {
    readonly backendMain: string;
    readonly frontendBundle: string;
    readonly frontendIndex: string;
    readonly extensionSetPath: string;
}

/**
 * Assert the browser bundle is built and (by default) includes nuke-notebook.
 * Throws `NotebookHarnessPrerequisiteError` with skip/rebuild guidance.
 */
export function assertNotebookBundleReady(
    repoRoot = findRepoRoot(),
    options: { requireNotebookExtension?: boolean } = {}
): NotebookBundlePrerequisites {
    const appDir = path.join(repoRoot, 'applications', 'browser');
    const backendMain = path.join(appDir, 'lib', 'backend', 'main.js');
    const frontendBundle = path.join(appDir, 'lib', 'frontend', 'bundle.js');
    const frontendIndex = path.join(appDir, 'lib', 'frontend', 'index.html');
    const extensionSetPath = path.join(appDir, 'lib', 'extension-set.json');
    if (!fs.existsSync(backendMain) || !fs.existsSync(frontendBundle) || !fs.existsSync(frontendIndex)) {
        throw new NotebookHarnessPrerequisiteError(
            'missing-bundle',
            `Built browser bundle is missing under ${appDir}/lib (expected backend/main.js and frontend/bundle.js + index.html). ` +
                'Run "yarn build:browser" before NUKE_NOTEBOOK_E2E=1.'
        );
    }
    if (options.requireNotebookExtension ?? true) {
        if (fs.existsSync(extensionSetPath)) {
            let included: string[] | undefined;
            try {
                const parsed = JSON.parse(fs.readFileSync(extensionSetPath, 'utf-8')) as { included?: unknown };
                if (Array.isArray(parsed.included)) {
                    included = parsed.included.filter((entry): entry is string => typeof entry === 'string');
                }
            } catch (error) {
                throw new NotebookHarnessPrerequisiteError(
                    'missing-bundle',
                    `Could not parse ${extensionSetPath}: ${error instanceof Error ? error.message : String(error)}. Run "yarn build:browser" again.`
                );
            }
            if (included && !included.includes('nuke-notebook')) {
                throw new NotebookHarnessPrerequisiteError(
                    'missing-notebook-extension',
                    `Browser bundle at ${appDir} was built without nuke-notebook (extension-set.json included: ${included.join(', ') || '(none)'}). ` +
                        'Rebuild with "yarn build:browser" (NUKE_EXTENSIONS unset or including nuke-notebook) before NUKE_NOTEBOOK_E2E=1.'
                );
            }
        }
    }
    return { backendMain, frontendBundle, frontendIndex, extensionSetPath };
}

export interface NotebookProfilePreflight {
    readonly repoRoot: string;
    readonly profile: NotebookProfileName;
    readonly pluginsSourceDir: string;
    readonly bundle: NotebookBundlePrerequisites;
}

/** Resolve repo root, validate profile, bundle and downloaded plugin source. */
export function preflightNotebookProfile(
    options: {
        profile?: NotebookProfileName;
        pluginsSourceDir?: string;
        repoRoot?: string;
        requireNotebookExtension?: boolean;
    } = {}
): NotebookProfilePreflight {
    const repoRoot = options.repoRoot ?? findRepoRoot();
    const profile = assertNotebookProfileName(options.profile ?? DEFAULT_NOTEBOOK_PROFILE);
    const pluginsSourceDir = path.resolve(options.pluginsSourceDir ?? process.env[NUKE_PLUGINS_DIR_ENV] ?? path.join(repoRoot, 'plugins'));
    // The minimal profile is a deliberately pruned bundle and must launch
    // without requiring optional notebook/Python native extensions.
    const requireNotebookExtension = options.requireNotebookExtension ?? profile !== 'minimal';
    const bundle = assertNotebookBundleReady(repoRoot, { requireNotebookExtension });
    assertPluginSourceDirectory(pluginsSourceDir, profile);
    return { repoRoot, profile, pluginsSourceDir, bundle };
}

/** Bounded in-memory tail of server stdout/stderr. */
export class BoundedLogBuffer {
    private value = '';
    private truncated = false;

    constructor(readonly maxChars = DEFAULT_LOG_LIMIT) {
        if (!Number.isInteger(maxChars) || maxChars < 1) {
            throw new Error('BoundedLogBuffer maxChars must be a positive integer');
        }
    }

    append(chunk: string): void {
        if (!chunk) {
            return;
        }
        const next = this.value + chunk;
        if (next.length > this.maxChars) {
            this.value = next.slice(-this.maxChars);
            this.truncated = true;
        } else {
            this.value = next;
        }
    }

    get bufferedChars(): number {
        return this.value.length;
    }

    get wasTruncated(): boolean {
        return this.truncated;
    }

    clear(): void {
        this.value = '';
        this.truncated = false;
    }

    toString(): string {
        if (!this.truncated) {
            return this.value;
        }
        return `[server log truncated to last ${this.maxChars} chars]\n${this.value}`;
    }
}

/** Find a currently free loopback port without reusing any existing server. */
export function findFreePort(host = NOTEBOOK_SERVER_HOST): Promise<number> {
    return new Promise((resolve, reject) => {
        const server = net.createServer();
        server.unref();
        server.once('error', reject);
        server.listen(0, host, () => {
            const address = server.address();
            const port = address && typeof address === 'object' ? address.port : undefined;
            server.close((error) => {
                if (error) {
                    reject(error);
                } else if (!port) {
                    reject(new Error(`Could not allocate a free port on ${host}`));
                } else {
                    resolve(port);
                }
            });
        });
    });
}

export function resolveContainedPath(root: string, relativePath: string): string {
    if (!relativePath || path.isAbsolute(relativePath)) {
        throw new Error(`Expected a relative path inside ${root}, got "${relativePath}"`);
    }
    const rootResolved = path.resolve(root);
    const resolved = path.resolve(rootResolved, relativePath);
    if (!isPathInside(rootResolved, resolved)) {
        throw new Error(`Path "${relativePath}" escapes ${rootResolved}`);
    }
    return resolved;
}

export type NotebookCellFixtureType = 'code' | 'markdown' | 'raw';

export interface NotebookCellFixtureInput {
    readonly cellType: NotebookCellFixtureType;
    readonly id?: string;
    readonly source: string | readonly string[];
    readonly metadata?: Record<string, unknown>;
    readonly outputs?: readonly unknown[];
    readonly execution_count?: number | null;
    readonly attachments?: Record<string, Record<string, string>>;
}

export interface NotebookOutput {
    readonly output_type: string;
    readonly name?: string;
    readonly text?: string | string[];
    readonly ename?: string;
    readonly evalue?: string;
    readonly traceback?: string[];
    readonly data?: Record<string, unknown>;
    readonly metadata?: Record<string, unknown>;
    readonly execution_count?: number | null;
    readonly [key: string]: unknown;
}

export interface NotebookCell {
    readonly id: string;
    readonly cell_type: NotebookCellFixtureType;
    readonly source: string;
    readonly metadata: Record<string, unknown>;
    readonly outputs?: NotebookOutput[];
    readonly execution_count?: number | null;
    readonly attachments?: Record<string, Record<string, string>>;
    readonly [key: string]: unknown;
}

export interface NotebookDocument {
    readonly nbformat: 4;
    readonly nbformat_minor: number;
    readonly metadata: Record<string, unknown>;
    readonly cells: NotebookCell[];
    readonly raw: Record<string, unknown>;
}

function splitSourceLines(source: string | readonly string[]): string[] {
    const text = Array.isArray(source) ? source.join('') : String(source);
    if (text.length === 0) {
        return [];
    }
    return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

function defaultCellId(cellType: NotebookCellFixtureType, index: number): string {
    return `cell-${cellType}-${String(index + 1).padStart(2, '0')}`;
}

function buildNotebookCell(input: NotebookCellFixtureInput, index: number): Record<string, unknown> {
    const id = input.id?.trim() || defaultCellId(input.cellType, index);
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
        throw new Error(`Invalid nbformat 4.5 cell id "${id}"`);
    }
    const sourceLines = splitSourceLines(input.source);
    const metadata = { ...(input.metadata ?? {}) };
    if (input.cellType === 'code') {
        return {
            cell_type: 'code',
            id,
            metadata,
            source: sourceLines,
            outputs: [...(input.outputs ?? [])],
            execution_count: input.execution_count ?? null
        };
    }
    const cell: Record<string, unknown> = {
        cell_type: input.cellType,
        id,
        metadata,
        source: sourceLines
    };
    if (input.attachments) {
        cell.attachments = input.attachments;
    }
    return cell;
}

function defaultNotebookMetadata(): Record<string, unknown> {
    return {
        kernelspec: {
            display_name: 'Python 3',
            language: 'python',
            name: 'python3'
        },
        language_info: {
            name: 'python',
            version: '3'
        },
        nukeTest: {
            preserve: 'notebook-metadata'
        }
    };
}

/**
 * Write a standard nbformat 4.5 notebook JSON file into the workspace and
 * return its absolute path. Cell IDs are stable (explicit or derived from
 * index/type) so save/edit round trips can assert ID preservation.
 */
export function writeNotebook(
    workspace: string,
    relativePath: string,
    cells: readonly NotebookCellFixtureInput[],
    options: { metadata?: Record<string, unknown>; nbformat_minor?: number } = {}
): string {
    if (!relativePath.toLowerCase().endsWith('.ipynb')) {
        throw new Error(`Notebook path must end with .ipynb: ${relativePath}`);
    }
    const filePath = resolveContainedPath(workspace, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    const notebook = {
        nbformat: 4,
        nbformat_minor: options.nbformat_minor ?? 5,
        metadata: { ...defaultNotebookMetadata(), ...(options.metadata ?? {}) },
        cells: cells.map((cell, index) => buildNotebookCell(cell, index))
    };
    fs.writeFileSync(filePath, JSON.stringify(notebook, null, 2) + '\n', 'utf-8');
    return filePath;
}

/**
 * Write the canonical two-code-cell native smoke notebook with a Markdown
 * cell, saved passive output, unknown metadata and a Markdown attachment.
 */
export function writeNativeSmokeNotebook(workspace: string, relativePath = NATIVE_SMOKE_NOTEBOOK): string {
    return writeNotebook(workspace, relativePath, [
        {
            cellType: 'markdown',
            id: NATIVE_SMOKE_CELL_IDS.markdown,
            source: ['# Native notebook smoke\n', '\n', 'Saved passive output renders before execution.'],
            metadata: { nukeTest: { preserve: 'markdown-metadata' } },
            attachments: {
                'pixel.png': { 'image/png': TINY_PNG_BASE64 }
            }
        },
        {
            cellType: 'code',
            id: NATIVE_SMOKE_CELL_IDS.setup,
            source: 'import sys\nvalue = 41\nvalue += 1',
            metadata: { tags: ['smoke'], nukeTest: { preserve: 'setup-metadata' } },
            outputs: [],
            execution_count: null
        },
        {
            cellType: 'code',
            id: NATIVE_SMOKE_CELL_IDS.print,
            source: 'import sys\nprint("first", 6 * 7, sys.executable)\nprint("value", value)',
            metadata: { tags: ['smoke'], nukeTest: { preserve: 'output-metadata' } },
            outputs: [
                {
                    output_type: 'stream',
                    name: 'stdout',
                    text: ['saved passive output before execution\n']
                }
            ],
            execution_count: 7
        }
    ]);
}

/**
 * Write the canonical two-code-cell target-switching notebook: a Markdown cell,
 * a setup cell that prints the target marker and interpreter path while setting
 * `value`, and a dependent cell that reads `value`. Saved passive output is
 * present before execution.
 */
export function writeNativeTwoTargetNotebook(workspace: string, relativePath = NATIVE_TWO_TARGET_NOTEBOOK): string {
    return writeNotebook(workspace, relativePath, [
        {
            cellType: 'markdown',
            id: NATIVE_TWO_TARGET_CELL_IDS.markdown,
            source: ['# Native notebook target switching\n', '\n', 'Saved passive output renders before execution.'],
            metadata: { nukeTest: { preserve: 'two-target-markdown-metadata' } }
        },
        {
            cellType: 'code',
            id: NATIVE_TWO_TARGET_CELL_IDS.setup,
            source:
                'import sys\nimport nuke_target_marker\nvalue = "from-" + nuke_target_marker.TARGET\n' +
                'print("target", nuke_target_marker.TARGET)\nprint("executable", sys.executable)',
            metadata: { tags: ['targets'], nukeTest: { preserve: 'two-target-setup-metadata' } },
            outputs: [
                {
                    output_type: 'stream',
                    name: 'stdout',
                    text: ['saved passive output before execution\n']
                }
            ],
            execution_count: 4
        },
        {
            cellType: 'code',
            id: NATIVE_TWO_TARGET_CELL_IDS.dependent,
            source: 'print("value", value)',
            metadata: { tags: ['targets'], nukeTest: { preserve: 'two-target-dependent-metadata' } },
            outputs: [],
            execution_count: null
        }
    ]);
}

function outputText(output: NotebookOutput): string {
    if (typeof output.text === 'string') {
        return output.text;
    }
    if (Array.isArray(output.text)) {
        return output.text.join('');
    }
    return '';
}

/** Join a cell's source lines back into a string. */
export function notebookCellSource(cell: Pick<NotebookCell, 'source'>): string {
    return cell.source;
}

function validateNotebookObject(raw: unknown): string[] {
    const errors: string[] = [];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return ['notebook root must be a JSON object'];
    }
    const root = raw as Record<string, unknown>;
    if (root.nbformat !== 4) {
        errors.push(`expected nbformat 4, got ${String(root.nbformat)}`);
    }
    if (!Number.isInteger(root.nbformat_minor) || (root.nbformat_minor as number) < 0) {
        errors.push(`expected a non-negative integer nbformat_minor, got ${String(root.nbformat_minor)}`);
    }
    if (!root.metadata || typeof root.metadata !== 'object' || Array.isArray(root.metadata)) {
        errors.push('metadata must be an object');
    }
    if (!Array.isArray(root.cells)) {
        errors.push('cells must be an array');
        return errors;
    }
    const seenIds = new Set<string>();
    root.cells.forEach((cell, index) => {
        const label = `cells[${index}]`;
        if (!cell || typeof cell !== 'object' || Array.isArray(cell)) {
            errors.push(`${label} must be an object`);
            return;
        }
        const entry = cell as Record<string, unknown>;
        const id = typeof entry.id === 'string' ? entry.id : '';
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
            errors.push(`${label}.id is missing or invalid`);
        } else if (seenIds.has(id)) {
            errors.push(`${label}.id duplicates "${id}"`);
        } else {
            seenIds.add(id);
        }
        if (entry.cell_type !== 'code' && entry.cell_type !== 'markdown' && entry.cell_type !== 'raw') {
            errors.push(`${label}.cell_type must be code, markdown or raw`);
        }
        if (entry.cell_type === 'code') {
            if (!Array.isArray(entry.outputs)) {
                errors.push(`${label}.outputs must be an array for code cells`);
            }
            if (!(entry.execution_count === null || Number.isInteger(entry.execution_count))) {
                errors.push(`${label}.execution_count must be an integer or null for code cells`);
            }
        }
        if (!entry.metadata || typeof entry.metadata !== 'object' || Array.isArray(entry.metadata)) {
            errors.push(`${label}.metadata must be an object`);
        }
        if (
            entry.attachments !== undefined &&
            (!entry.attachments || typeof entry.attachments !== 'object' || Array.isArray(entry.attachments))
        ) {
            errors.push(`${label}.attachments must be an object when present`);
        }
    });
    return errors;
}

/**
 * Read and validate a saved .ipynb file from the workspace. Code cell source
 * is normalized to a string; all other fields stay available on `raw` and the
 * typed cell objects.
 */
export function readNotebookFile(workspace: string, relativePath = NATIVE_SMOKE_NOTEBOOK): NotebookDocument {
    const filePath = resolveContainedPath(workspace, relativePath);
    let raw: unknown;
    try {
        raw = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch (error) {
        throw new Error(`Could not parse notebook ${filePath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const errors = validateNotebookObject(raw);
    if (errors.length > 0) {
        throw new Error(`Invalid notebook ${filePath}:\n- ${errors.join('\n- ')}`);
    }
    const root = raw as Record<string, unknown>;
    const cells: NotebookCell[] = (root.cells as Record<string, unknown>[]).map((entry) => {
        const rawSource = entry.source;
        const source = Array.isArray(rawSource) ? rawSource.map(String).join('') : typeof rawSource === 'string' ? rawSource : '';
        const cell: NotebookCell = {
            ...entry,
            id: String(entry.id),
            cell_type: entry.cell_type as NotebookCellFixtureType,
            source,
            metadata: { ...(entry.metadata as Record<string, unknown>) }
        };
        if (entry.attachments && typeof entry.attachments === 'object') {
            (cell as { attachments?: unknown }).attachments = entry.attachments;
        }
        if (entry.cell_type === 'code') {
            (cell as { outputs?: unknown }).outputs = entry.outputs;
            (cell as { execution_count?: unknown }).execution_count = entry.execution_count;
        }
        return cell;
    });
    return {
        nbformat: 4,
        nbformat_minor: root.nbformat_minor as number,
        metadata: { ...(root.metadata as Record<string, unknown>) },
        cells,
        raw: root
    };
}

/** Concatenate plain/stream/error text from a saved cell's outputs. */
export function notebookOutputText(cell: Pick<NotebookCell, 'outputs'>): string {
    const parts: string[] = [];
    for (const output of cell.outputs ?? []) {
        if (typeof output.text === 'string' || Array.isArray(output.text)) {
            parts.push(outputText(output));
        }
        if (typeof output.ename === 'string' || typeof output.evalue === 'string') {
            parts.push(`${output.ename ?? ''}: ${output.evalue ?? ''}`);
        }
        if (output.data && typeof output.data === 'object') {
            for (const value of Object.values(output.data as Record<string, unknown>)) {
                if (typeof value === 'string') {
                    parts.push(value);
                } else if (Array.isArray(value)) {
                    parts.push(value.map(String).join(''));
                } else if (value && typeof value === 'object') {
                    parts.push(JSON.stringify(value));
                }
            }
        }
    }
    return parts.filter((part) => part.length > 0).join('\n');
}

/** Merge settings into the workspace `.nuke-ide/settings.json` and return its path. */
export function writeWorkspaceSettings(workspace: string, updates: Record<string, unknown>): string {
    const settingsPath = resolveContainedPath(workspace, NOTEBOOK_SETTINGS_RELATIVE_PATH);
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    let settings: Record<string, unknown> = {};
    if (fs.existsSync(settingsPath)) {
        try {
            const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                settings = parsed as Record<string, unknown>;
            }
        } catch {
            settings = {};
        }
    }
    Object.assign(settings, updates);
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf-8');
    return settingsPath;
}

/** Write `.nuke-ide/settings.json` with the workspace's `nuke.pythonPath`. */
export function writeWorkspacePythonSettings(workspace: string, pythonPath: string): string {
    const resolvedPython = path.resolve(pythonPath);
    if (!path.isAbsolute(pythonPath)) {
        throw new Error(`nuke.pythonPath must be absolute, got "${pythonPath}"`);
    }
    let stats: fs.Stats;
    try {
        stats = fs.statSync(resolvedPython);
    } catch {
        throw new Error(`Configured Python target does not exist: ${resolvedPython}`);
    }
    if (!stats.isFile()) {
        throw new Error(`Configured Python target is not a file: ${resolvedPython}`);
    }
    return writeWorkspaceSettings(workspace, { 'nuke.pythonPath': resolvedPython });
}

export interface PythonTargetIdentity {
    readonly executable: string;
    readonly envPath: string;
    readonly name: string;
    readonly nameCandidates: string[];
}

function inferPythonEnvironmentRoot(executable: string): string {
    const resolved = path.resolve(executable);
    const parent = path.dirname(resolved);
    const parentName = path.basename(parent).toLowerCase();
    if (parentName === 'bin' || parentName === 'scripts') {
        return path.dirname(parent);
    }
    return parent;
}

/**
 * Compute the Core-visible target identity for a configured Python path.
 * `nuke.pythonPath` is reported by EnvironmentService as the system-named
 * configured target (or a conda env when conda-meta exists), while fallback
 * environment creation may use the environment directory basename; both
 * labels are returned as candidates for UI row matching.
 */
export function describePythonTarget(executable: string): PythonTargetIdentity {
    const resolved = path.resolve(executable);
    const envPath = inferPythonEnvironmentRoot(resolved);
    const base = path.basename(envPath);
    const names: string[] = [];
    let isConda = false;
    try {
        isConda = fs.existsSync(path.join(envPath, 'conda-meta'));
    } catch {
        isConda = false;
    }
    if (isConda) {
        let isRootPrefix = false;
        try {
            isRootPrefix = fs.statSync(path.join(envPath, 'envs')).isDirectory();
        } catch {
            isRootPrefix = false;
        }
        names.push(isRootPrefix ? 'base' : base || 'base');
        if (base && !names.includes(base)) {
            names.push(base);
        }
    } else {
        names.push('system');
        if (base && !names.includes(base)) {
            names.push(base);
        }
    }
    return {
        executable: resolved,
        envPath,
        name: names[0],
        nameCandidates: names
    };
}

function pickerRowNormalize(value: string): string {
    return value.replace(/\s+/g, ' ').trim();
}

/**
 * Pick the unique picker row best matching a target: explicit environment path
 * wins, then executable path, then a unique display-name candidate. Returns -1
 * when the target is absent or ambiguous.
 */
export function selectTargetRowIndex(
    rowTexts: readonly string[],
    target: Pick<PythonTargetIdentity, 'executable' | 'envPath' | 'name' | 'nameCandidates'>
): number {
    const normalized = rowTexts.map((text) => pickerRowNormalize(text));
    const byPath = normalized.findIndex((text) => text.includes(path.resolve(target.envPath)));
    if (byPath >= 0) {
        return byPath;
    }
    const byExecutable = normalized.findIndex((text) => text.includes(path.resolve(target.executable)));
    if (byExecutable >= 0) {
        return byExecutable;
    }
    const candidates = target.nameCandidates.length > 0 ? target.nameCandidates : [target.name];
    for (const candidate of candidates) {
        if (!candidate) {
            continue;
        }
        const matches = normalized.map((text, index) => (text.includes(candidate) ? index : -1)).filter((index) => index >= 0);
        if (matches.length === 1) {
            return matches[0];
        }
    }
    return -1;
}

export interface NotebookPythonTarget extends PythonTargetIdentity {
    readonly created: boolean;
    readonly importCheckOutput: string;
    cleanup(options?: { preserve?: boolean }): Promise<void>;
}

export interface NotebookPythonTargetOptions {
    /** Explicit Python executable; defaults to NUKE_NOTEBOOK_TEST_PYTHON. */
    readonly existingPython?: string;
    /** Parent directory for a created disposable venv (defaults to os.tmpdir()). */
    readonly tempBaseDir?: string;
    /** Skip removing a created venv (useful for debugging). */
    readonly preserve?: boolean;
    readonly verifyTimeoutMs?: number;
    readonly venvTimeoutMs?: number;
    readonly pipTimeoutMs?: number;
}

const NOTEBOOK_IMPORT_CHECK_SCRIPT = [
    'import sys',
    'try:',
    '    import jupyter_client, ipykernel, nbformat',
    'except Exception as exc:',
    '    print(f"notebook imports failed: {exc}", file=sys.stderr)',
    '    sys.exit(3)',
    'print("notebook-python-ready " + ".".join(map(str, sys.version_info[:3])))'
].join('\n');

function createPythonCheckEnv(): { env: NodeJS.ProcessEnv; cleanup(): void } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-notebook-pycheck-'));
    const runtime = path.join(root, 'runtime');
    const config = path.join(root, 'config');
    const ipython = path.join(root, 'ipython');
    const home = path.join(root, 'home');
    for (const dir of [runtime, config, ipython, home]) {
        fs.mkdirSync(dir, { recursive: true });
    }
    const env: NodeJS.ProcessEnv = { ...process.env };
    env.PYTHONDONTWRITEBYTECODE = '1';
    env.JUPYTER_RUNTIME_DIR = runtime;
    env.JUPYTER_CONFIG_DIR = config;
    env.IPYTHONDIR = ipython;
    env.HOME = home;
    env.USERPROFILE = home;
    return {
        env,
        cleanup: () => fs.rmSync(root, { recursive: true, force: true })
    };
}

/** Verify a Python executable can import the notebook runtime packages. */
export function verifyNotebookPythonExecutable(
    executable: string,
    options: { timeoutMs?: number } = {}
): { ok: boolean; output: string; error?: string } {
    const isolated = createPythonCheckEnv();
    try {
        const result = spawnSync(executable, ['-c', NOTEBOOK_IMPORT_CHECK_SCRIPT], {
            shell: false,
            encoding: 'utf-8',
            timeout: options.timeoutMs ?? 30_000,
            env: isolated.env
        });
        const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
        if (result.error) {
            return { ok: false, output, error: result.error.message };
        }
        if (result.status !== 0) {
            return { ok: false, output, error: `python exited with status ${String(result.status)}` };
        }
        if (!output.includes('notebook-python-ready')) {
            return { ok: false, output, error: 'import check produced no readiness marker' };
        }
        return { ok: true, output };
    } finally {
        isolated.cleanup();
    }
}

function boundedProcessOutput(value: string, maxLength = 600): string {
    const normalized = value.replace(/\s+/g, ' ').trim();
    return normalized.length <= maxLength ? normalized : `...${normalized.slice(-(maxLength - 3))}`;
}

function missingPythonGuidance(detail: string): string {
    return (
        `${detail} Set NUKE_NOTEBOOK_TEST_PYTHON to an existing Python executable that can import ` +
        'jupyter_client, ipykernel and nbformat (for example: pip install "ipykernel>=6.29,<8" "jupyter-client>=8,<9" "nbformat>=5.9,<6"), ' +
        'or allow the harness to create a disposable venv with network/PyPI access.'
    );
}

/**
 * Prepare a disposable (or explicitly provided, never mutated) Python target
 * with the notebook runtime imports. Created venvs live under a unique temp
 * directory and are removed by `cleanup()` unless preserved.
 */
export async function ensureNotebookPythonTarget(options: NotebookPythonTargetOptions = {}): Promise<NotebookPythonTarget> {
    const provided = (options.existingPython ?? process.env[NUKE_NOTEBOOK_TEST_PYTHON_ENV] ?? '').trim();
    if (provided) {
        const executable = path.resolve(provided);
        let stats: fs.Stats;
        try {
            stats = fs.statSync(executable);
        } catch {
            throw new NotebookHarnessPrerequisiteError(
                'missing-python',
                missingPythonGuidance(`NUKE_NOTEBOOK_TEST_PYTHON does not point to an existing file: ${provided}.`)
            );
        }
        if (!stats.isFile()) {
            throw new NotebookHarnessPrerequisiteError(
                'missing-python',
                missingPythonGuidance(`NUKE_NOTEBOOK_TEST_PYTHON is not a file: ${provided}.`)
            );
        }
        const check = verifyNotebookPythonExecutable(executable, { timeoutMs: options.verifyTimeoutMs });
        if (!check.ok) {
            throw new NotebookHarnessPrerequisiteError(
                'python-packages-failed',
                missingPythonGuidance(
                    `Python ${executable} failed the notebook import check (${check.error ?? 'unknown error'}): ${boundedProcessOutput(check.output) || '(no output)'}.`
                )
            );
        }
        const identity = describePythonTarget(executable);
        return {
            ...identity,
            created: false,
            importCheckOutput: check.output,
            cleanup: async () => undefined
        };
    }

    const baseDir = path.resolve(options.tempBaseDir ?? os.tmpdir());
    fs.mkdirSync(baseDir, { recursive: true });
    const venvDir = fs.mkdtempSync(path.join(baseDir, PYTHON_TARGET_PREFIX));
    let cleaned = false;
    const removeVenv = () => {
        if (!cleaned) {
            cleaned = true;
            fs.rmSync(venvDir, { recursive: true, force: true });
        }
    };
    const bootstrap = process.env.NUKE_NOTEBOOK_BOOTSTRAP_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
    const venvResult = spawnSync(bootstrap, ['-m', 'venv', venvDir], {
        shell: false,
        encoding: 'utf-8',
        timeout: options.venvTimeoutMs ?? 60_000
    });
    if (venvResult.error || venvResult.status !== 0) {
        removeVenv();
        const output = boundedProcessOutput(`${venvResult.stdout ?? ''}${venvResult.stderr ?? ''}`);
        throw new NotebookHarnessPrerequisiteError(
            'python-venv-failed',
            `Could not create a disposable virtualenv with "${bootstrap} -m venv" (${venvResult.error?.message ?? `status ${String(venvResult.status)}`})` +
                `${output ? `: ${output}` : ''}. Install Python 3 venv support or set NUKE_NOTEBOOK_TEST_PYTHON to an existing Python with jupyter_client, ipykernel and nbformat.`
        );
    }
    const executable = process.platform === 'win32' ? path.join(venvDir, 'Scripts', 'python.exe') : path.join(venvDir, 'bin', 'python');
    try {
        fs.accessSync(executable, fs.constants.X_OK);
    } catch {
        removeVenv();
        throw new NotebookHarnessPrerequisiteError(
            'python-venv-failed',
            `Virtualenv creation reported success but ${executable} is missing or not executable. Set NUKE_NOTEBOOK_TEST_PYTHON instead.`
        );
    }
    const pipResult = spawnSync(
        executable,
        [
            '-m',
            'pip',
            'install',
            '--disable-pip-version-check',
            '--no-input',
            'ipykernel>=6.29,<8',
            'jupyter-client>=8,<9',
            'nbformat>=5.9,<6'
        ],
        {
            shell: false,
            encoding: 'utf-8',
            timeout: options.pipTimeoutMs ?? 180_000,
            env: { ...process.env, PIP_DISABLE_PIP_VERSION_CHECK: '1' }
        }
    );
    if (pipResult.error || pipResult.status !== 0) {
        removeVenv();
        const output = boundedProcessOutput(`${pipResult.stdout ?? ''}${pipResult.stderr ?? ''}`);
        throw new NotebookHarnessPrerequisiteError(
            'python-packages-failed',
            `Could not install notebook runtime packages into the disposable venv (${pipResult.error?.message ?? `pip status ${String(pipResult.status)}`})` +
                `${output ? `: ${output}` : ''}. ` +
                'Ensure pip can reach the configured index, or set NUKE_NOTEBOOK_TEST_PYTHON to an existing Python with jupyter_client, ipykernel and nbformat.'
        );
    }
    const check = verifyNotebookPythonExecutable(executable, { timeoutMs: options.verifyTimeoutMs });
    if (!check.ok) {
        removeVenv();
        throw new NotebookHarnessPrerequisiteError(
            'python-packages-failed',
            missingPythonGuidance(
                `Disposable venv Python failed the notebook import check (${check.error ?? 'unknown error'}): ${boundedProcessOutput(check.output) || '(no output)'}.`
            )
        );
    }
    const identity = describePythonTarget(executable);
    return {
        ...identity,
        created: true,
        importCheckOutput: check.output,
        cleanup: async (cleanupOptions?: { preserve?: boolean }) => {
            if (cleanupOptions?.preserve || options.preserve) {
                return;
            }
            removeVenv();
        }
    };
}

export interface NotebookPythonVenvInspection {
    readonly executable: string;
    readonly envRoot: string;
    readonly relativeExecutable: string;
    readonly copyable: boolean;
    readonly reason?: string;
}

/** Inspect whether a Python executable belongs to a copyable virtual environment. */
export function inspectNotebookPythonVenv(executable: string): NotebookPythonVenvInspection {
    const resolved = path.resolve(executable);
    const envRoot = inferPythonEnvironmentRoot(resolved);
    const relativeExecutable = path.relative(envRoot, resolved);
    const notCopyable = (reason: string): NotebookPythonVenvInspection => ({
        executable: resolved,
        envRoot,
        relativeExecutable,
        copyable: false,
        reason
    });
    try {
        if (!fs.statSync(resolved).isFile()) {
            return notCopyable(`Python executable is not a file: ${resolved}`);
        }
    } catch {
        return notCopyable(`Python executable does not exist: ${resolved}`);
    }
    const parentName = path.basename(path.dirname(resolved)).toLowerCase();
    if (parentName !== 'bin' && parentName !== 'scripts') {
        return notCopyable(`Python executable is not inside a venv bin or Scripts directory: ${resolved}`);
    }
    if (!relativeExecutable || relativeExecutable.startsWith('..') || path.isAbsolute(relativeExecutable)) {
        return notCopyable(`Python executable escapes its environment root: ${resolved}`);
    }
    const cfgPath = path.join(envRoot, 'pyvenv.cfg');
    try {
        if (!fs.statSync(cfgPath).isFile()) {
            return notCopyable(`pyvenv.cfg is not a file in ${envRoot}`);
        }
    } catch {
        return notCopyable(`No pyvenv.cfg in ${envRoot}; only virtual environments can be copied into disposable targets`);
    }
    return { executable: resolved, envRoot, relativeExecutable, copyable: true };
}

function assertSafeManagedPythonTargetRoot(rootDir: string): void {
    const resolved = path.resolve(rootDir);
    const base = path.basename(resolved);
    if (!base.startsWith(PYTHON_TARGET_PREFIX) && !base.startsWith(TEMP_ROOT_PREFIX)) {
        throw new Error(`Refusing to manage unmanaged Python target directory ${resolved}`);
    }
}

/** Copy a virtual environment into an empty managed target directory without mutating the source. */
export function copyManagedNotebookPythonVenv(sourceEnvRoot: string, destinationRoot: string): void {
    const source = path.resolve(sourceEnvRoot);
    const destination = path.resolve(destinationRoot);
    let stats: fs.Stats;
    try {
        stats = fs.statSync(source);
    } catch {
        throw new Error(`Source Python environment does not exist: ${source}`);
    }
    if (!stats.isDirectory()) {
        throw new Error(`Source Python environment is not a directory: ${source}`);
    }
    assertSafeManagedPythonTargetRoot(destination);
    if (source === destination || isPathInside(source, destination)) {
        throw new Error(`Refusing to copy Python environment into itself: ${destination}`);
    }
    fs.mkdirSync(destination, { recursive: true });
    // Preserve relative symlinks (e.g. lib64 -> lib, bin/python3 -> python3.x)
    // inside the copy instead of resolving them to the source environment.
    fs.cpSync(source, destination, { recursive: true, dereference: false, verbatimSymlinks: true });
}

/** Remove a managed temporary Python target root after checking its prefix. */
export function cleanupManagedPythonTargetRoot(rootDir: string): void {
    const resolved = path.resolve(rootDir);
    assertSafeManagedPythonTargetRoot(resolved);
    fs.rmSync(resolved, { recursive: true, force: true });
}

export interface ResolveSitePackagesOptions {
    readonly executable?: string;
    readonly timeoutMs?: number;
}

/**
 * Locate site-packages inside a copied Python environment. Prefers the target
 * interpreter's own `site.getsitepackages()[0]`, then falls back to the
 * standard POSIX/Windows virtualenv layout.
 */
export function resolveNotebookTargetSitePackages(envRoot: string, options: ResolveSitePackagesOptions = {}): string {
    const root = path.resolve(envRoot);
    const candidates: string[] = [];
    if (options.executable) {
        const isolated = createPythonCheckEnv();
        try {
            const result = spawnSync(options.executable, ['-c', 'import site; print(site.getsitepackages()[0])'], {
                shell: false,
                encoding: 'utf-8',
                timeout: options.timeoutMs ?? 30_000,
                env: isolated.env
            });
            if (!result.error && result.status === 0) {
                const reported = (result.stdout ?? '')
                    .split(/\r?\n/)
                    .map((line) => line.trim())
                    .find((line) => line.length > 0);
                if (reported) {
                    candidates.push(reported);
                }
            }
        } finally {
            isolated.cleanup();
        }
    }
    candidates.push(path.join(root, 'Lib', 'site-packages'));
    const libDir = path.join(root, 'lib');
    try {
        for (const entry of fs.readdirSync(libDir, { withFileTypes: true })) {
            if (entry.isDirectory() && /^python\d+(\.\d+)?$/.test(entry.name)) {
                candidates.push(path.join(libDir, entry.name, 'site-packages'));
            }
        }
    } catch {
        // Missing lib/ falls through to the prerequisite error below.
    }
    for (const candidate of candidates) {
        const resolved = path.resolve(candidate);
        if (!isPathInside(root, resolved)) {
            continue;
        }
        try {
            if (fs.statSync(resolved).isDirectory()) {
                return resolved;
            }
        } catch {
            // Try the next candidate layout.
        }
    }
    throw new NotebookHarnessPrerequisiteError('python-venv-failed', `Could not locate site-packages inside Python environment ${root}.`);
}

export interface WriteNotebookTargetMarkerOptions extends ResolveSitePackagesOptions {
    readonly markerModule?: string;
}

/** Write `<markerModule>.py` with `TARGET = "<marker>"` into a target's site-packages. */
export function writeNotebookTargetMarker(envRoot: string, marker: string, options: WriteNotebookTargetMarkerOptions = {}): string {
    const moduleName = options.markerModule ?? NOTEBOOK_TARGET_MARKER_MODULE;
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(moduleName)) {
        throw new Error(`Invalid marker module name "${moduleName}"`);
    }
    if (typeof marker !== 'string' || marker.length === 0) {
        throw new Error('Target marker must be a non-empty string');
    }
    const root = path.resolve(envRoot);
    const siteDir = resolveNotebookTargetSitePackages(root, {
        ...(options.executable ? { executable: options.executable } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {})
    });
    const markerPath = path.resolve(siteDir, `${moduleName}.py`);
    if (!isPathInside(root, markerPath)) {
        throw new Error(`Marker path escapes Python environment ${root}: ${markerPath}`);
    }
    fs.writeFileSync(markerPath, `# Generated by the notebook profile E2E harness.\nTARGET = ${JSON.stringify(marker)}\n`, 'utf-8');
    return markerPath;
}

const WORKSPACE_VENV_DIRECTORY_NAMES = new Set(['venv', '.venv', 'env', '.env', 'virtualenv']);

/**
 * Link a disposable environment into a workspace under a directory name that
 * Core's workspace venv provider discovers. Only the managed link is created;
 * the target environment content stays in its managed temp root.
 */
export function linkWorkspacePythonVenv(workspace: string, directoryName: string, targetEnvRoot: string): string {
    if (!WORKSPACE_VENV_DIRECTORY_NAMES.has(directoryName)) {
        throw new Error(`Unsupported workspace venv directory name "${directoryName}"`);
    }
    const target = path.resolve(targetEnvRoot);
    if (!fs.existsSync(path.join(target, 'pyvenv.cfg'))) {
        throw new Error(`Workspace Python venv target is not a virtual environment: ${target}`);
    }
    const linkPath = resolveContainedPath(workspace, directoryName);
    fs.mkdirSync(path.dirname(linkPath), { recursive: true });
    if (fs.existsSync(linkPath)) {
        throw new Error(`Workspace venv link already exists: ${linkPath}`);
    }
    fs.symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
    return linkPath;
}

export interface NotebookMarkedPythonTarget extends NotebookPythonTarget {
    readonly marker: string;
}

export interface NotebookPythonTargetPairOptions {
    readonly existingPython?: string;
    readonly tempBaseDir?: string;
    readonly verifyTimeoutMs?: number;
    readonly venvTimeoutMs?: number;
    readonly pipTimeoutMs?: number;
    readonly preserve?: boolean;
}

export interface NotebookPythonTargetPair {
    readonly alpha: NotebookMarkedPythonTarget;
    readonly beta: NotebookMarkedPythonTarget;
    readonly markerModule: string;
    cleanup(options?: { preserve?: boolean }): Promise<void>;
}

/**
 * Produce two disposable notebook Python targets with distinct marker modules.
 *
 * When an existing interpreter is provided it is only read and copied into
 * fresh managed temp roots; both copies keep the same base binary/symlink
 * identity but have distinct environment prefixes and `nuke_target_marker`
 * modules. If no interpreter is provided, one disposable venv is created with
 * the existing pip bootstrap path, copied twice, and the staging venv removed.
 */
export async function createTwoNotebookPythonTargets(options: NotebookPythonTargetPairOptions = {}): Promise<NotebookPythonTargetPair> {
    const provided = (options.existingPython ?? process.env[NUKE_NOTEBOOK_TEST_PYTHON_ENV] ?? '').trim();
    let sourceInspection: NotebookPythonVenvInspection;
    let baseTarget: NotebookPythonTarget | undefined;
    if (provided) {
        const executable = path.resolve(provided);
        let stats: fs.Stats;
        try {
            stats = fs.statSync(executable);
        } catch {
            throw new NotebookHarnessPrerequisiteError(
                'missing-python',
                missingPythonGuidance(`NUKE_NOTEBOOK_TEST_PYTHON does not point to an existing file: ${provided}.`)
            );
        }
        if (!stats.isFile()) {
            throw new NotebookHarnessPrerequisiteError(
                'missing-python',
                missingPythonGuidance(`NUKE_NOTEBOOK_TEST_PYTHON is not a file: ${provided}.`)
            );
        }
        const check = verifyNotebookPythonExecutable(executable, { timeoutMs: options.verifyTimeoutMs });
        if (!check.ok) {
            throw new NotebookHarnessPrerequisiteError(
                'python-packages-failed',
                missingPythonGuidance(
                    `Python ${executable} failed the notebook import check (${check.error ?? 'unknown error'}): ${boundedProcessOutput(check.output) || '(no output)'}.`
                )
            );
        }
        sourceInspection = inspectNotebookPythonVenv(executable);
        if (!sourceInspection.copyable) {
            throw new NotebookHarnessPrerequisiteError(
                'python-venv-failed',
                `NUKE_NOTEBOOK_TEST_PYTHON=${executable} is not a copyable virtual environment (${sourceInspection.reason ?? 'no pyvenv.cfg'}). ` +
                    'Set it to a Python inside a virtual environment with jupyter_client, ipykernel and nbformat, or unset it so the harness creates disposable targets.'
            );
        }
    } else {
        try {
            baseTarget = await ensureNotebookPythonTarget({
                existingPython: '',
                ...(options.tempBaseDir !== undefined ? { tempBaseDir: options.tempBaseDir } : {}),
                ...(options.verifyTimeoutMs !== undefined ? { verifyTimeoutMs: options.verifyTimeoutMs } : {}),
                ...(options.venvTimeoutMs !== undefined ? { venvTimeoutMs: options.venvTimeoutMs } : {}),
                ...(options.pipTimeoutMs !== undefined ? { pipTimeoutMs: options.pipTimeoutMs } : {})
            });
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                throw new NotebookHarnessPrerequisiteError(
                    error.kind,
                    `Could not create a disposable notebook Python target for the two-target harness: ${error.message}`
                );
            }
            throw error;
        }
        sourceInspection = inspectNotebookPythonVenv(baseTarget.executable);
        if (!sourceInspection.copyable) {
            await baseTarget.cleanup({ preserve: false });
            throw new NotebookHarnessPrerequisiteError(
                'python-venv-failed',
                `Disposable notebook Python target ${baseTarget.executable} is not a copyable virtual environment (${sourceInspection.reason ?? 'no pyvenv.cfg'}).`
            );
        }
    }

    const baseDir = path.resolve(options.tempBaseDir ?? os.tmpdir());
    fs.mkdirSync(baseDir, { recursive: true });
    const buildTarget = (marker: string): NotebookMarkedPythonTarget => {
        const root = fs.mkdtempSync(path.join(baseDir, PYTHON_TARGET_PREFIX));
        try {
            copyManagedNotebookPythonVenv(sourceInspection.envRoot, root);
            const executable = path.join(root, sourceInspection.relativeExecutable);
            try {
                fs.accessSync(executable, fs.constants.X_OK);
            } catch {
                throw new NotebookHarnessPrerequisiteError(
                    'python-venv-failed',
                    `Copied Python target ${executable} is missing or not executable.`
                );
            }
            const check = verifyNotebookPythonExecutable(executable, { timeoutMs: options.verifyTimeoutMs });
            if (!check.ok) {
                throw new NotebookHarnessPrerequisiteError(
                    'python-packages-failed',
                    missingPythonGuidance(
                        `Copied Python target ${executable} failed the notebook import check (${check.error ?? 'unknown error'}): ${boundedProcessOutput(check.output) || '(no output)'}.`
                    )
                );
            }
            writeNotebookTargetMarker(root, marker, { executable });
            const identity = describePythonTarget(executable);
            let cleaned = false;
            return {
                ...identity,
                marker,
                created: true,
                importCheckOutput: check.output,
                cleanup: async (cleanupOptions?: { preserve?: boolean }) => {
                    if (cleanupOptions?.preserve || options.preserve || cleaned) {
                        return;
                    }
                    cleaned = true;
                    cleanupManagedPythonTargetRoot(root);
                }
            };
        } catch (error) {
            cleanupManagedPythonTargetRoot(root);
            throw error;
        }
    };

    let alpha: NotebookMarkedPythonTarget | undefined;
    let beta: NotebookMarkedPythonTarget | undefined;
    try {
        alpha = buildTarget(NOTEBOOK_TARGET_MARKERS.alpha);
        beta = buildTarget(NOTEBOOK_TARGET_MARKERS.beta);
    } catch (error) {
        if (alpha) {
            cleanupManagedPythonTargetRoot(alpha.envPath);
        }
        if (beta) {
            cleanupManagedPythonTargetRoot(beta.envPath);
        }
        throw error;
    } finally {
        if (baseTarget) {
            await baseTarget.cleanup({ preserve: false });
        }
    }
    if (!alpha || !beta) {
        throw new NotebookHarnessPrerequisiteError('python-venv-failed', 'Could not create both disposable notebook Python targets.');
    }
    const alphaTarget = alpha;
    const betaTarget = beta;
    return {
        alpha: alphaTarget,
        beta: betaTarget,
        markerModule: NOTEBOOK_TARGET_MARKER_MODULE,
        cleanup: async (cleanupOptions?: { preserve?: boolean }) => {
            await alphaTarget.cleanup(cleanupOptions);
            await betaTarget.cleanup(cleanupOptions);
        }
    };
}

function httpProbe(url: string, timeoutMs = 2_000): Promise<number | undefined> {
    return new Promise((resolve) => {
        let settled = false;
        const finish = (status?: number) => {
            if (!settled) {
                settled = true;
                resolve(status);
            }
        };
        const request = http.get(url, { timeout: timeoutMs }, (response) => {
            response.resume();
            finish(response.statusCode);
        });
        request.on('timeout', () => {
            request.destroy();
            finish(undefined);
        });
        request.on('error', () => finish(undefined));
    });
}

async function waitForServerReady(url: string, child: ChildProcess, getLogs: () => string, timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let exitInfo: string | undefined;
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        exitInfo = `backend exited early (code=${String(code)}, signal=${String(signal)})`;
    };
    const onError = (error: Error) => {
        exitInfo = `backend spawn failed: ${error.message}`;
    };
    child.once('exit', onExit);
    child.once('error', onError);
    try {
        while (Date.now() < deadline) {
            if (exitInfo) {
                throw new Error(`${exitInfo}\n${boundedLogTail(getLogs())}`);
            }
            const status = await httpProbe(url);
            if (status !== undefined && status >= 200 && status < 400) {
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, 250));
        }
        throw new Error(`Backend did not become ready at ${url} within ${timeoutMs} ms\n${boundedLogTail(getLogs())}`);
    } finally {
        child.removeListener('exit', onExit);
        child.removeListener('error', onError);
    }
}

function boundedLogTail(logs: string, maxChars = 6_000): string {
    return logs.length <= maxChars ? logs : `...${logs.slice(-maxChars)}`;
}

function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
    if (child.exitCode !== null || child.signalCode !== null) {
        return Promise.resolve(true);
    }
    return new Promise((resolve) => {
        let settled = false;
        const finish = (exited: boolean) => {
            if (!settled) {
                settled = true;
                clearTimeout(timer);
                child.removeListener('exit', onExit);
                resolve(exited);
            }
        };
        const onExit = () => finish(true);
        const timer = setTimeout(() => finish(false), timeoutMs);
        timer.unref?.();
        child.once('exit', onExit);
    });
}

export interface NotebookProfileLauncher {
    readonly url: string;
    readonly workspace: string;
    readonly configDir: string;
    readonly stagedPluginsDir: string;
    readonly port: number;
    readonly profile: NotebookProfileName;
    readonly rootDir: string;
    readonly logPath: string;
    readonly pluginIds: string[];
    logs(): string;
    stop(): Promise<void>;
    cleanup(options?: { preserve?: boolean }): Promise<CleanupLayoutResult>;
}

export interface NotebookProfileLaunchOptions {
    readonly app?: 'browser';
    readonly profile?: NotebookProfileName;
    readonly pluginsSourceDir?: string;
    /** Use an existing workspace directory instead of the disposable default. */
    readonly workspace?: string;
    /** Optional workspace setup callback run before the backend starts. */
    readonly prepareWorkspace?: (workspace: string) => void | Promise<void>;
    /** When provided, writes `.nuke-ide/settings.json` with nuke.pythonPath. */
    readonly pythonTargetPath?: string;
    /**
     * Backend working directory. "workspace" exposes workspace-local venv
     * links to Core's workspace venv provider (which scans process.cwd());
     * defaults to the browser app directory as before.
     */
    readonly backendCwd?: 'app' | 'workspace';
    readonly port?: number;
    readonly extraEnv?: NodeJS.ProcessEnv;
    readonly repoRoot?: string;
    readonly tempBaseDir?: string;
    /** Copy preserved failure artifacts under this test output directory. */
    readonly testOutputDir?: string;
    readonly readinessTimeoutMs?: number;
    readonly stopTimeoutMs?: number;
}

/**
 * Launch an isolated real browser backend for one plugin profile. The caller
 * must call `cleanup()` in a finally block; `cleanup()` also stops the server.
 */
export async function launchNotebookProfile(options: NotebookProfileLaunchOptions = {}): Promise<NotebookProfileLauncher> {
    const app = options.app ?? 'browser';
    if (app !== 'browser') {
        throw new Error(`Unsupported app "${String(app)}"; only "browser" is supported by the notebook profile harness`);
    }
    const requestedProfile = options.profile ?? DEFAULT_NOTEBOOK_PROFILE;
    const preflight = preflightNotebookProfile({
        profile: requestedProfile,
        pluginsSourceDir: options.pluginsSourceDir,
        repoRoot: options.repoRoot
    });
    const { repoRoot, profile, pluginsSourceDir, bundle } = preflight;
    const layout = createIsolatedLayout({
        baseDir: options.tempBaseDir,
        workspace: options.workspace
    });
    const logBuffer = new BoundedLogBuffer();
    let child: ChildProcess | undefined;
    let logFd: number | undefined;
    let stopped = false;
    let cleanupResult: CleanupLayoutResult | undefined;
    let pluginIds: string[] = [];
    let port = 0;

    const appendLog = (chunk: Buffer | string) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
        logBuffer.append(text);
        if (logFd !== undefined) {
            try {
                fs.writeSync(logFd, text);
            } catch {
                // Logging must never crash the harness.
            }
        }
    };

    const stop = async (): Promise<void> => {
        if (stopped) {
            return;
        }
        stopped = true;
        if (child) {
            const childRef = child;
            const timeoutMs = options.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS;
            const signalTree = (signal: NodeJS.Signals) => {
                if (!childRef.pid) {
                    return;
                }
                try {
                    if (process.platform !== 'win32') {
                        process.kill(-childRef.pid, signal);
                    } else {
                        childRef.kill(signal);
                    }
                } catch {
                    // Already gone.
                }
            };
            if (childRef.exitCode === null && childRef.signalCode === null) {
                signalTree('SIGTERM');
                const exited = await waitForChildExit(childRef, timeoutMs);
                if (!exited) {
                    signalTree('SIGKILL');
                    await waitForChildExit(childRef, 2_000);
                }
            }
            childRef.stdout?.removeAllListeners('data');
            childRef.stderr?.removeAllListeners('data');
            childRef.stdout?.destroy();
            childRef.stderr?.destroy();
            childRef.removeAllListeners();
            child = undefined;
        }
        if (logFd !== undefined) {
            const fd = logFd;
            logFd = undefined;
            try {
                fs.closeSync(fd);
            } catch {
                // Ignore double-close races.
            }
        }
    };

    const cleanup = async (cleanupOptions: { preserve?: boolean } = {}): Promise<CleanupLayoutResult> => {
        if (cleanupResult) {
            return cleanupResult;
        }
        await stop();
        const preserveRequested = cleanupOptions.preserve === true;
        const artifactDir = options.testOutputDir
            ? path.join(path.resolve(options.testOutputDir), 'notebook-profile-artifacts')
            : undefined;
        cleanupResult = cleanupIsolatedLayout(layout, {
            preserve: preserveRequested,
            ...(artifactDir ? { artifactDir } : {})
        });
        return cleanupResult;
    };

    try {
        // Stage plugins into the disposable layout before spawning anything.
        try {
            stageProfilePlugins({
                profile,
                sourceDir: pluginsSourceDir,
                outDir: layout.stagedPluginsDir,
                repoRoot
            });
        } catch (error) {
            if (error instanceof NotebookHarnessPrerequisiteError) {
                await cleanup({ preserve: false });
            }
            throw error;
        }
        pluginIds = assertProfilePlugins(layout.stagedPluginsDir, profile, repoRoot);
        if (options.prepareWorkspace) {
            await options.prepareWorkspace(layout.workspace);
        }
        if (options.pythonTargetPath) {
            writeWorkspacePythonSettings(layout.workspace, options.pythonTargetPath);
        }
        port = options.port === undefined ? await findFreePort() : validateServerPort(options.port);
        const url = formatServerUrl(port);
        const args = buildBackendArgs({
            workspace: layout.workspace,
            port,
            stagedPluginsDir: layout.stagedPluginsDir
        });
        const env = buildBackendEnv({
            layout,
            profile,
            extraEnv: options.extraEnv
        });
        logFd = fs.openSync(layout.logPath, 'a');
        const appDir = path.join(repoRoot, 'applications', 'browser');
        const backendCwd = options.backendCwd === 'workspace' ? layout.workspace : appDir;
        const spawned = spawn(process.execPath, [bundle.backendMain, ...args], {
            cwd: backendCwd,
            env,
            detached: process.platform !== 'win32',
            stdio: ['ignore', 'pipe', 'pipe']
        });
        child = spawned;
        spawned.stdout?.on('data', appendLog);
        spawned.stderr?.on('data', appendLog);
        spawned.on('error', (error) => appendLog(`[launcher] backend spawn error: ${error.message}\n`));
        await waitForServerReady(url, spawned, () => logBuffer.toString(), options.readinessTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS);
        const launcher: NotebookProfileLauncher = {
            url,
            workspace: layout.workspace,
            configDir: layout.configDir,
            stagedPluginsDir: layout.stagedPluginsDir,
            port,
            profile,
            rootDir: layout.rootDir,
            logPath: layout.logPath,
            pluginIds,
            logs: () => logBuffer.toString(),
            stop,
            cleanup
        };
        return launcher;
    } catch (error) {
        const preserve = process.env[NUKE_KEEP_NOTEBOOK_ARTIFACTS_ENV] === '1';
        await cleanup({ preserve });
        throw error;
    }
}

export interface NotebookPageErrorFilter {
    readonly allowLocalizationBundleNoise?: boolean;
}

/**
 * Filter only known baseline Theia/plugin-host console noise: localization
 * bundle warnings and the plugin-host Node DEP0205 `module.register()`
 * deprecation emitted at startup by the bundled Theia version.
 */
export function isKnownBaselinePageError(message: string): boolean {
    return (
        message.includes('l10n') ||
        message.includes('localization bundles') ||
        (message.includes('plugin-host ERROR') &&
            message.includes('[DEP0205] DeprecationWarning') &&
            message.includes('module.register()') &&
            message.includes('is deprecated'))
    );
}

/** Return page errors that are not exact known-baseline benign entries. */
export function filterPageErrors(messages: readonly string[], options: NotebookPageErrorFilter = {}): string[] {
    if (options.allowLocalizationBundleNoise === false) {
        return [...messages];
    }
    return messages.filter((message) => !isKnownBaselinePageError(message));
}

/** Scan captured server logs for notebook/backend failures worth failing a test over. */
export function scanNotebookServerErrors(logs: string): string[] {
    const patterns: RegExp[] = [
        /\[NukeNotebook\][^\n]*(error|fail|exception|unavailable|denied|stale)/i,
        /nuke-notebook[^\n]*(error|fail|exception)/i,
        /Failed to start the backend application/i,
        /Unhandled (Promise )?Rejection/i,
        /Uncaught (Error|Exception)/i,
        /forbidden plugin/i,
        /plugin profile[^\n]*(failed|invalid|missing)/i,
        /EADDRINUSE/i
    ];
    const hits: string[] = [];
    for (const line of logs.split(/\r?\n/)) {
        if (line.trim().length === 0) {
            continue;
        }
        if (patterns.some((pattern) => pattern.test(line))) {
            hits.push(line);
        }
    }
    return hits;
}
