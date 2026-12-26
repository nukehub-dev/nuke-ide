// @ts-check
/**
 * Resolve the plugin directory and THEIA_DEFAULT_PLUGINS value for the
 * Electron main entry without importing Electron.
 *
 * Packaged apps carry a verified `.nuke-plugins.json` manifest beside
 * `resources/app/plugins`; that manifest is authoritative and must match the
 * packaged plugin tree. Development launches with an explicit `--plugins`
 * argument or THEIA_DEFAULT_PLUGINS delegate to that source, otherwise the
 * shared checkout plugins directory is verified and added as the default.
 */
const fs = require('fs');
const path = require('path');

function normalizePluginId(value) {
    return String(value ?? '')
        .trim()
        .toLowerCase();
}

let cachedPluginInventory;
function loadPluginInventory(resourcesPath) {
    if (cachedPluginInventory) {
        return cachedPluginInventory;
    }
    const candidates = [
        ...(resourcesPath ? [path.join(resourcesPath, 'app', 'scripts', 'plugin-inventory.js')] : []),
        path.join(__dirname, 'plugin-inventory.js'),
        path.resolve(__dirname, '..', '..', '..', 'scripts', 'plugin-inventory.js')
    ];
    for (const candidate of candidates) {
        try {
            cachedPluginInventory = require(candidate);
            return cachedPluginInventory;
        } catch (error) {
            if (!error || typeof error !== 'object' || error.code !== 'MODULE_NOT_FOUND') {
                throw error;
            }
        }
    }
    throw new Error('Packaged plugin inventory verifier is missing. Rebuild the package with the verified plugin inventory scripts.');
}

/**
 * @param {{ resourcesPath: string; existsSync?: typeof fs.existsSync }} options
 */
function resolvePackagedPluginRuntime(options) {
    const existsSync = options.existsSync ?? fs.existsSync;
    const pluginsDir = path.join(options.resourcesPath, 'app', 'plugins');
    const manifestPath = path.join(pluginsDir, '.nuke-plugins.json');
    if (!existsSync(manifestPath)) {
        throw new Error(
            `Packaged plugin inventory manifest is missing at ${manifestPath}. Rebuild the package with a verified plugin inventory.`
        );
    }
    const pluginInventory = loadPluginInventory(options.resourcesPath);
    let manifest;
    try {
        manifest = pluginInventory.readPluginInventoryManifest(pluginsDir);
    } catch (error) {
        throw new Error(
            `Packaged plugin inventory manifest is invalid at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    let verification;
    try {
        verification = pluginInventory.verifyPluginDirectory(pluginsDir, undefined, manifest.excludeIds);
    } catch (error) {
        throw new Error(`Packaged plugin inventory could not be verified: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!verification.valid) {
        throw new Error(`Packaged plugin inventory failed verification:\n${verification.errors.join('\n')}`);
    }
    const installed = [...verification.installedIds].map(normalizePluginId).sort();
    const listed = manifest.plugins.map(normalizePluginId).sort();
    if (JSON.stringify(listed) !== JSON.stringify(installed)) {
        throw new Error(
            `Packaged plugin inventory manifest plugin list does not match the packaged plugins in ${pluginsDir}: ` +
                `manifest [${listed.join(', ')}] vs packaged [${installed.join(', ')}].`
        );
    }
    return { mode: 'packaged', pluginsDir };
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
 * }} options
 */
function configureElectronPluginEnvironment(options) {
    const existsSync = options.existsSync ?? fs.existsSync;
    const env = options.env;
    const argv = options.argv ?? [];
    if (options.isPackaged) {
        const packaged = resolvePackagedPluginRuntime({
            resourcesPath: options.resourcesPath ?? process.resourcesPath,
            existsSync
        });
        env.THEIA_DEFAULT_PLUGINS = `local-dir:${packaged.pluginsDir}`;
        return { mode: 'packaged', pluginsDir: packaged.pluginsDir };
    }

    if (typeof env.THEIA_DEFAULT_PLUGINS === 'string' && env.THEIA_DEFAULT_PLUGINS.trim()) {
        return { mode: 'existing-default' };
    }
    if (argv.some((arg) => arg === '--plugins' || String(arg).startsWith('--plugins='))) {
        return { mode: 'cli-plugins' };
    }
    const pluginInventory = loadPluginInventory(options.resourcesPath);
    for (const candidate of [options.bundledPluginsDir, options.devPluginsDir]) {
        if (!candidate || !existsSync(candidate)) {
            continue;
        }
        const rootPackagePath = findSharedRootPackagePath(candidate);
        let verification;
        try {
            verification = pluginInventory.verifyPluginDirectory(candidate, rootPackagePath);
        } catch (error) {
            verification = { valid: false, errors: [error instanceof Error ? error.message : String(error)] };
        }
        if (!verification.valid) {
            throw new Error(
                `Shared electron development plugin directory ${candidate} does not contain a complete verified plugin inventory:\n` +
                    `${verification.errors.join('\n')}\n` +
                    'Run "yarn download:plugins" to populate the complete pinned plugin tree, or launch with an explicit staged ' +
                    'plugin directory (pass --plugins=local-dir:<dir> or set THEIA_DEFAULT_PLUGINS).'
            );
        }
        env.THEIA_DEFAULT_PLUGINS = `local-dir:${candidate}`;
        return { mode: 'dev-shared', pluginsDir: candidate };
    }
    return { mode: 'none' };
}

/**
 * Find the repository root package adjacent to a shared plugin directory when
 * one exists, so verification also rejects plugins outside the pinned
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
        // Not a usable repository root package: fall back to inventory-only verification.
    }
    return undefined;
}

module.exports = {
    resolvePackagedPluginRuntime,
    configureElectronPluginEnvironment
};
