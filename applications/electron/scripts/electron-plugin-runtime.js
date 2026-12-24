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
            env.THEIA_DEFAULT_PLUGINS = `local-dir:${candidate}`;
            return { mode: 'dev-shared', pluginsDir: candidate };
        }
    }
    return { mode: 'none' };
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
