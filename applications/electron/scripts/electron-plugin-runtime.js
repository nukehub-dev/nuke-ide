// @ts-check
/**
 * Resolve the plugin directory, profile and THEIA_DEFAULT_PLUGINS value for
 * the Electron main entry without importing Electron.
 *
 * Packaged apps carry a verified `.nuke-plugin-profile.json` beside
 * `resources/app/plugins`; that manifest is authoritative and must match any
 * explicit NUKE_PLUGIN_PROFILE override. Development launches with an explicit
 * profile delegate to the staged `--plugins` tree and never add the shared
 * checkout plugins directory.
 */
const fs = require('fs');
const path = require('path');

function normalizePluginId(value) {
    return String(value ?? '')
        .trim()
        .toLowerCase();
}

let cachedPluginProfiles;
function loadPluginProfiles(resourcesPath) {
    if (cachedPluginProfiles) {
        return cachedPluginProfiles;
    }
    const candidates = [
        path.join(__dirname, 'plugin-profiles.js'),
        ...(resourcesPath ? [path.join(resourcesPath, 'app', 'scripts', 'plugin-profiles.js')] : []),
        path.resolve(__dirname, '..', '..', '..', 'scripts', 'plugin-profiles.js')
    ];
    for (const candidate of candidates) {
        try {
            cachedPluginProfiles = require(candidate);
            return cachedPluginProfiles;
        } catch (error) {
            if (!error || typeof error !== 'object' || error.code !== 'MODULE_NOT_FOUND') {
                throw error;
            }
        }
    }
    throw new Error('Packaged plugin profile verifier is missing. Rebuild the package with the verified plugin profile scripts.');
}

/**
 * @param {{ resourcesPath: string; envProfile?: string; existsSync?: typeof fs.existsSync; readFileSync?: typeof fs.readFileSync }} options
 */
function resolvePackagedPluginRuntime(options) {
    const existsSync = options.existsSync ?? fs.existsSync;
    const readFileSync = options.readFileSync ?? fs.readFileSync;
    const pluginsDir = path.join(options.resourcesPath, 'app', 'plugins');
    const manifestPath = path.join(pluginsDir, '.nuke-plugin-profile.json');
    if (!existsSync(manifestPath)) {
        throw new Error(
            `Packaged plugin profile manifest is missing at ${manifestPath}. Rebuild the package with a verified plugin profile.`
        );
    }
    let manifest;
    try {
        manifest = JSON.parse(readFileSync(manifestPath, 'utf-8'));
    } catch (error) {
        throw new Error(
            `Packaged plugin profile manifest is invalid at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    const pluginProfiles = loadPluginProfiles(options.resourcesPath);
    let profile;
    try {
        profile = pluginProfiles.resolveProfileName(manifest && manifest.profile, { allowUnset: false });
    } catch (error) {
        throw new Error(
            `Packaged plugin profile "${String(manifest && manifest.profile)}" is not supported: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    if (pluginProfiles.normalizeProfileName(options.envProfile)) {
        const explicit = pluginProfiles.resolveProfileName(options.envProfile, { allowUnset: false });
        if (explicit !== profile) {
            throw new Error(
                `Explicit NUKE_PLUGIN_PROFILE="${String(options.envProfile)}" does not match the packaged plugin profile "${profile}". ` +
                    'Use a package built for that profile or unset NUKE_PLUGIN_PROFILE.'
            );
        }
    }
    if (manifest.schema !== 1) {
        throw new Error(`Packaged plugin profile manifest is invalid at ${manifestPath}: schema must be 1.`);
    }
    if (!Array.isArray(manifest.plugins) || manifest.plugins.some((/** @type {unknown} */ entry) => typeof entry !== 'string')) {
        throw new Error(`Packaged plugin profile manifest is invalid at ${manifestPath}: plugins must be an array of plugin ids.`);
    }
    let verification;
    try {
        verification = pluginProfiles.verifyPluginDirectory(profile, pluginsDir);
    } catch (error) {
        throw new Error(
            `Packaged plugin profile "${profile}" could not be verified: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    if (!verification.valid) {
        throw new Error(`Packaged plugin profile "${profile}" failed verification:\n${verification.errors.join('\n')}`);
    }
    const installed = [...verification.installedIds].map(normalizePluginId).sort();
    const listed = manifest.plugins.map(normalizePluginId).sort();
    if (JSON.stringify(listed) !== JSON.stringify(installed)) {
        throw new Error(
            `Packaged plugin profile manifest plugin list does not match the packaged plugins in ${pluginsDir}: ` +
                `manifest [${listed.join(', ')}] vs packaged [${installed.join(', ')}].`
        );
    }
    return {
        pluginsDir,
        profile,
        defaultPlugins: `local-dir:${pluginsDir}`,
        manifest
    };
}

/**
 * Configure process.env for Electron main. Returns a small description used
 * by tests and diagnostics.
 *
 * @param {{
 *   isPackaged: boolean;
 *   resourcesPath?: string;
 *   env: NodeJS.ProcessEnv;
 *   argv?: string[];
 *   bundledPluginsDir?: string;
 *   devPluginsDir?: string;
 *   existsSync?: typeof fs.existsSync;
 *   readFileSync?: typeof fs.readFileSync;
 * }} options
 */
function configureElectronPluginEnvironment(options) {
    const existsSync = options.existsSync ?? fs.existsSync;
    const readFileSync = options.readFileSync ?? fs.readFileSync;
    const env = options.env;
    const argv = options.argv ?? [];
    if (options.isPackaged) {
        const packaged = resolvePackagedPluginRuntime({
            resourcesPath: options.resourcesPath ?? process.resourcesPath,
            envProfile: env.NUKE_PLUGIN_PROFILE,
            existsSync,
            readFileSync
        });
        env.NUKE_PLUGIN_PROFILE = packaged.profile;
        env.THEIA_DEFAULT_PLUGINS = packaged.defaultPlugins;
        return { mode: 'packaged', pluginsDir: packaged.pluginsDir, profile: packaged.profile };
    }

    const pluginProfiles = loadPluginProfiles(options.resourcesPath);
    const normalizeProfileName = (/** @type {string | undefined} */ value) => pluginProfiles.normalizeProfileName(value);
    if (typeof env.THEIA_DEFAULT_PLUGINS === 'string' && env.THEIA_DEFAULT_PLUGINS.trim()) {
        if (normalizeProfileName(env.NUKE_PLUGIN_PROFILE)) {
            env.NUKE_PLUGIN_PROFILE = pluginProfiles.resolveProfileName(env.NUKE_PLUGIN_PROFILE, { allowUnset: false });
        }
        return { mode: 'existing-default', profile: normalizeProfileName(env.NUKE_PLUGIN_PROFILE) || undefined };
    }
    if (argv.some((arg) => arg === '--plugins' || String(arg).startsWith('--plugins='))) {
        if (normalizeProfileName(env.NUKE_PLUGIN_PROFILE)) {
            env.NUKE_PLUGIN_PROFILE = pluginProfiles.resolveProfileName(env.NUKE_PLUGIN_PROFILE, { allowUnset: false });
        }
        return { mode: 'cli-plugins', profile: normalizeProfileName(env.NUKE_PLUGIN_PROFILE) || undefined };
    }
    const rawProfile = env.NUKE_PLUGIN_PROFILE;
    if (normalizeProfileName(rawProfile)) {
        const profile = pluginProfiles.resolveProfileName(rawProfile, { allowUnset: false });
        env.NUKE_PLUGIN_PROFILE = profile;
        return { mode: 'dev-staged', profile };
    }
    for (const candidate of [options.bundledPluginsDir, options.devPluginsDir]) {
        if (candidate && existsSync(candidate)) {
            const sharedProfile = detectSharedProfile(candidate, pluginProfiles);
            env.NUKE_PLUGIN_PROFILE = sharedProfile;
            env.THEIA_DEFAULT_PLUGINS = `local-dir:${candidate}`;
            return { mode: 'dev-shared', pluginsDir: candidate, profile: sharedProfile };
        }
    }
    return { mode: 'none' };
}

/**
 * Read the actual extension identity from a plugin directory's manifest,
 * supporting both flat (`package.json`) and unpacked VSIX
 * (`extension/package.json`) layouts.
 *
 * @param {string} pluginDir
 * @returns {string | undefined}
 */
function readPluginManifestId(pluginDir) {
    for (const manifestPath of [path.join(pluginDir, 'package.json'), path.join(pluginDir, 'extension', 'package.json')]) {
        if (!fs.existsSync(manifestPath)) {
            continue;
        }
        /** @type {any} */
        let manifest;
        try {
            manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        } catch {
            return undefined;
        }
        if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
            return undefined;
        }
        const publisher = typeof manifest.publisher === 'string' ? manifest.publisher : '';
        const name = typeof manifest.name === 'string' ? manifest.name : '';
        if (!name) {
            return undefined;
        }
        if (!publisher && name.includes('.')) {
            return normalizePluginId(name);
        }
        return normalizePluginId(publisher ? `${publisher}.${name}` : name);
    }
    return undefined;
}

/**
 * Find the repository root package adjacent to a shared plugin directory when
 * one exists, so profile verification also rejects plugins outside the pinned
 * inventory.
 *
 * @param {string} dir
 * @returns {string | undefined}
 */
function findSharedRootPackagePath(dir) {
    const candidate = path.resolve(dir, '..', 'package.json');
    if (!fs.existsSync(candidate)) {
        return undefined;
    }
    try {
        const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8'));
        if (
            parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            parsed.theiaPlugins &&
            typeof parsed.theiaPlugins === 'object' &&
            !Array.isArray(parsed.theiaPlugins) &&
            Object.keys(parsed.theiaPlugins).length > 0
        ) {
            return candidate;
        }
    } catch {
        // Not a usable repository root package: fall back to profile-only verification.
    }
    return undefined;
}

/**
 * Match the backend profile to the Microsoft providers actually present in a
 * shared development plugin directory and verify the complete pinned profile
 * inventory before selecting it.
 *
 * @param {string} dir
 * @param {{
 *   resolveProfileName: (value: string | undefined, options?: { allowUnset?: boolean }) => string,
 *   downloadPluginsCommand?: (profileName: string) => string,
 *   verifyPluginDirectory: (profileName: string, dir: string, rootPackagePath?: string) => { valid: boolean; errors: string[] }
 * }} pluginProfiles
 */
function detectSharedProfile(dir, pluginProfiles) {
    let entries;
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
        throw new Error(
            `Could not read shared Electron development plugin directory ${dir}: ${error instanceof Error ? error.message : String(error)}. ` +
                'Run "yarn download:plugins" to populate a complete pinned plugin tree, or use an explicit staged profile.'
        );
    }
    let hasPython = false;
    let hasJupyter = false;
    for (const entry of entries) {
        if (!entry.isDirectory()) {
            continue;
        }
        const id = readPluginManifestId(path.join(dir, entry.name));
        if (!id) {
            continue;
        }
        if (id.startsWith('ms-python.')) {
            hasPython = true;
        } else if (id.startsWith('ms-toolsai.')) {
            hasJupyter = true;
        }
    }
    const candidate = hasPython && hasJupyter ? 'legacy' : hasJupyter ? 'bridge' : hasPython ? 'native-with-python' : 'native';
    const rootPackagePath = findSharedRootPackagePath(dir);
    let verification;
    try {
        verification = pluginProfiles.verifyPluginDirectory(candidate, dir, rootPackagePath);
    } catch (error) {
        verification = { valid: false, errors: [error instanceof Error ? error.message : String(error)] };
    }
    if (!verification.valid) {
        const downloadCommand =
            typeof pluginProfiles.downloadPluginsCommand === 'function'
                ? pluginProfiles.downloadPluginsCommand(candidate)
                : 'yarn download:plugins';
        throw new Error(
            `Shared Electron development plugin directory ${dir} does not contain a complete verified "${candidate}" plugin profile:\n` +
                `${verification.errors.join('\n')}\n` +
                `Run "${downloadCommand}" to populate the complete pinned plugin tree, or use an explicit staged profile ` +
                '(set NUKE_PLUGIN_PROFILE and launch through the profile-aware start wrapper).'
        );
    }
    return candidate;
}

module.exports = {
    normalizeProfileName: (/** @type {string | undefined} */ value) => loadPluginProfiles().normalizeProfileName(value),
    resolvePackagedPluginRuntime,
    configureElectronPluginEnvironment
};
Object.defineProperty(module.exports, 'SUPPORTED_PROFILES', {
    enumerable: true,
    get() {
        return loadPluginProfiles().SUPPORTED_PROFILES;
    }
});
