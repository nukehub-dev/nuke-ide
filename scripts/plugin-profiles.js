// @ts-check
/**
 * Open VSX plugin-profile planning and verification.
 *
 * Native Theia extension selection (scripts/with-extension-set.js) and plugin
 * selection are independent. This wrapper resolves a pinned plugin profile
 * (legacy, bridge, native, native-with-python, minimal), stages a build-owned
 * plugin directory from the downloaded plugin tree, and verifies deployed IDs,
 * declared dependency closure, platform artifacts, and mandatory notebook
 * assets before a launch. Defaults in package.json stay untouched until the
 * corresponding release evidence gates pass.
 */
const fs = require('fs');
const path = require('path');

const SUPPORTED_PROFILES = ['legacy', 'bridge', 'native', 'native-with-python', 'minimal'];

/**
 * @typedef {{
 *   description: string;
 *   excludeIds: string[];
 *   excludePrefixes: string[];
 *   requiredProviders: string[];
 *   notebookExecution: boolean;
 *   nativeExtensions?: string[];
 * }} PluginProfile
 */

/**
 * Microsoft provider plugins each profile explicitly promises to keep or
 * remove. A profile whose provider is missing from the plugin tree fails
 * closed instead of falling back to a half-configured compatibility surface.
 *
 * @type {Record<string, PluginProfile>}
 */
const PROFILES = {
    legacy: {
        description: 'Microsoft Python and Jupyter plugins; native notebook execution off',
        excludeIds: [],
        excludePrefixes: [],
        requiredProviders: ['ms-python.python', 'ms-toolsai.jupyter'],
        notebookExecution: false
    },
    bridge: {
        description: 'Jupyter plugin retained; Microsoft Python suite removed',
        excludeIds: ['ms-python.python'],
        excludePrefixes: ['ms-python.'],
        requiredProviders: ['ms-toolsai.jupyter'],
        notebookExecution: false
    },
    native: {
        description: 'No Microsoft Python or Jupyter plugin; native notebook execution on',
        excludeIds: ['ms-python.python', 'ms-toolsai.jupyter'],
        excludePrefixes: ['ms-python.', 'ms-toolsai.'],
        requiredProviders: [],
        notebookExecution: true
    },
    'native-with-python': {
        description: 'Microsoft Python plugin retained; Jupyter suite removed; native execution on',
        excludeIds: ['ms-toolsai.jupyter'],
        excludePrefixes: ['ms-toolsai.'],
        requiredProviders: ['ms-python.python'],
        notebookExecution: true
    },
    minimal: {
        description: 'No Microsoft Python/Jupyter plugins and no optional native tools',
        excludeIds: ['ms-python.python', 'ms-toolsai.jupyter'],
        excludePrefixes: ['ms-python.', 'ms-toolsai.'],
        requiredProviders: [],
        notebookExecution: false,
        nativeExtensions: []
    }
};

/** Required deployed plugin IDs kept independently of the Microsoft plugins. */
const REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'];

/**
 * @param {string} id
 * @returns {string}
 */
function normalizeId(id) {
    return String(id || '')
        .trim()
        .toLowerCase();
}

/**
 * Resolve one named profile against the root package's pinned plugin manifest.
 *
 * @param {string} profileName
 * @param {{ theiaPlugins?: Record<string, string>; theiaPluginsExcludeIds?: string[] }} rootPackage
 */
function resolvePluginProfile(profileName, rootPackage) {
    const profile = PROFILES[profileName];
    if (!profile) {
        throw new Error(`Unknown plugin profile "${profileName}". Known profiles: ${SUPPORTED_PROFILES.join(', ')}`);
    }
    const pinned = rootPackage.theiaPlugins || {};
    if (Object.keys(pinned).length === 0) {
        throw new Error('package.json has no pinned theiaPlugins manifest');
    }
    const forbiddenIds = new Set(profile.excludeIds.map(normalizeId));
    const forbiddenPrefixes = profile.excludePrefixes.map(normalizeId);
    const isForbidden = (/** @type {string} */ id) =>
        forbiddenIds.has(normalizeId(id)) || forbiddenPrefixes.some((prefix) => normalizeId(id).startsWith(prefix));
    const allowedPlugins = {};
    for (const [id, url] of Object.entries(pinned)) {
        if (isForbidden(id)) {
            continue;
        }
        if (typeof url !== 'string' || !url.trim()) {
            throw new Error(`Plugin "${id}" has no pinned download URL`);
        }
        allowedPlugins[id] = url;
    }
    for (const required of REQUIRED_PLUGINS) {
        if (isForbidden(required)) {
            throw new Error(`Profile "${profileName}" excludes required built-in plugin "${required}"`);
        }
    }
    const requiredProviders = [...(profile.requiredProviders || [])];
    for (const required of requiredProviders) {
        if (isForbidden(required)) {
            throw new Error(`Profile "${profileName}" excludes required provider plugin "${required}"`);
        }
        const pinnedMatch = Object.keys(pinned).find((id) => normalizeId(id) === normalizeId(required));
        if (!pinnedMatch) {
            throw new Error(
                `Profile "${profileName}" requires provider plugin "${required}" which is not pinned in package.json theiaPlugins`
            );
        }
    }
    const requiredIds = [...new Set([...REQUIRED_PLUGINS, ...requiredProviders])];
    return {
        name: profileName,
        description: profile.description,
        notebookExecution: profile.notebookExecution,
        nativeExtensions: profile.nativeExtensions,
        plugins: allowedPlugins,
        excludeIds: profile.excludeIds,
        forbiddenIds: [...forbiddenIds],
        forbiddenPrefixes,
        requiredIds,
        requiredProviderIds: requiredProviders,
        excludeIdsFromRoot: Array.isArray(rootPackage.theiaPluginsExcludeIds) ? rootPackage.theiaPluginsExcludeIds : []
    };
}

/**
 * @param {Record<string, unknown> | undefined} pjson
 * @returns {string | undefined}
 */
function packageId(pjson) {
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

/**
 * Support both flat plugin directories and unpacked VSIX layouts
 * (`<plugin>/extension/package.json`).
 *
 * @param {string} root
 */
function findManifest(root) {
    for (const candidate of [path.join(root, 'package.json'), path.join(root, 'extension', 'package.json')]) {
        if (fs.existsSync(candidate)) {
            return { manifestPath: candidate, manifestDir: path.dirname(candidate) };
        }
    }
    return undefined;
}

/**
 * @param {string} id
 * @param {{ forbiddenIds: Set<string>; forbiddenPrefixes: string[] }} plan
 * @returns {boolean}
 */
function isForbiddenPlugin(id, plan) {
    const normalized = normalizeId(id);
    return plan.forbiddenIds.has(normalized) || plan.forbiddenPrefixes.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Collect declared dependency references from extensionDependencies/extensionPack.
 *
 * @param {any} pjson
 * @returns {string[]}
 */
function declaredDependencies(pjson) {
    if (!pjson || typeof pjson !== 'object') {
        return [];
    }
    const refs = [];
    for (const field of ['extensionDependencies', 'extensionPack']) {
        const value = pjson[field];
        if (Array.isArray(value)) {
            for (const entry of value) {
                if (typeof entry === 'string' && entry.trim()) {
                    refs.push(entry.trim());
                }
            }
        }
    }
    return refs;
}

/**
 * Resolve an extension entrypoint exactly or with the usual JavaScript suffixes.
 *
 * @param {Set<string>} files
 * @param {string} entry
 */
function manifestEntrypointExists(files, entry) {
    const normalized = entry.replace(/^\.\//, '');
    return (
        files.has(normalized) ||
        files.has(`${normalized}.js`) ||
        files.has(`${normalized}.cjs`) ||
        files.has(`${normalized}.mjs`) ||
        files.has(`${normalized}/index.js`)
    );
}

/**
 * Validate one deployed plugin directory (pure data, no filesystem access).
 *
 * @param {string} profileName
 * @param {Array<{ id: string; version?: string; packageJson?: any; files?: Set<string> | string[] }>} plugins
 */
function validateDeployedPlugins(profileName, plugins) {
    const profile = PROFILES[profileName];
    if (!profile) {
        throw new Error(`Unknown plugin profile "${profileName}"`);
    }
    const doomed = {
        forbiddenIds: new Set(profile.excludeIds.map(normalizeId)),
        forbiddenPrefixes: profile.excludePrefixes.map(normalizeId)
    };
    const errors = [];
    const warnings = [];
    const seen = new Map();
    const installed = new Set();
    const pluginById = new Map();
    for (const plugin of plugins) {
        const id = normalizeId(plugin.id || packageId(plugin.packageJson));
        if (!id) {
            errors.push('plugin entry without an id');
            continue;
        }
        if (seen.has(id)) {
            errors.push(`duplicate plugin id "${id}" (${seen.get(id)} and ${plugin.version || 'unknown'})`);
        }
        seen.set(id, plugin.version || 'unknown');
        installed.add(id);
        pluginById.set(id, plugin);
        if (isForbiddenPlugin(id, doomed)) {
            errors.push(`forbidden Microsoft plugin "${id}" is deployed for profile "${profileName}"`);
        }
        const pjson = plugin.packageJson;
        if (pjson && typeof pjson === 'object') {
            const files = plugin.files ? new Set(plugin.files) : undefined;
            const renderers = pjson.contributes && pjson.contributes.notebookRenderer;
            if (Array.isArray(renderers)) {
                for (const renderer of renderers) {
                    const entry =
                        typeof renderer?.entrypoint === 'string'
                            ? renderer.entrypoint
                            : renderer?.entrypoint?.path || renderer?.entrypoint?.extends;
                    if (entry && files && !manifestEntrypointExists(files, entry)) {
                        errors.push(`plugin "${id}" renderer entrypoint "${entry}" is missing`);
                    }
                }
            }
            if (typeof pjson.main === 'string' && files && !manifestEntrypointExists(files, pjson.main)) {
                errors.push(`plugin "${id}" main entrypoint "${pjson.main}" is missing`);
            }
        }
    }
    for (const required of REQUIRED_PLUGINS) {
        if (!installed.has(normalizeId(required))) {
            errors.push(`required plugin "${required}" is missing for profile "${profileName}"`);
        }
    }
    for (const required of profile.requiredProviders || []) {
        if (!installed.has(normalizeId(required))) {
            errors.push(`required plugin "${required}" is missing for profile "${profileName}" (required provider)`);
        }
    }
    for (const [id, plugin] of pluginById) {
        for (const dependency of declaredDependencies(plugin.packageJson)) {
            const normalizedDependency = normalizeId(dependency);
            if (isForbiddenPlugin(normalizedDependency, doomed)) {
                errors.push(`plugin "${id}" references a forbidden Microsoft plugin: ${dependency}`);
            } else if (!installed.has(normalizedDependency)) {
                warnings.push(`plugin "${id}" declares missing dependency ${dependency}`);
            }
        }
    }
    return {
        valid: errors.length === 0,
        errors,
        warnings: [...new Set(warnings)],
        installedIds: [...installed].sort()
    };
}

/**
 * Read a staged plugin directory and validate it for the profile.
 *
 * @param {string} profileName
 * @param {string} dir
 */
function verifyPluginDirectory(profileName, dir) {
    if (!fs.existsSync(dir)) {
        throw new Error(`Plugin directory does not exist: ${dir}`);
    }
    /** @type {Array<{ id: string; version?: string; packageJson?: any; files?: Set<string> }>} */
    const plugins = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory()) {
            continue;
        }
        const root = path.join(dir, entry.name);
        const found = findManifest(root);
        if (!found) {
            continue;
        }
        /** @type {any} */
        let pjson;
        try {
            pjson = JSON.parse(fs.readFileSync(found.manifestPath, 'utf-8'));
        } catch (error) {
            throw new Error(`Invalid plugin manifest at ${found.manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
        }
        /** @type {Set<string>} */
        const files = new Set();
        const walk = (/** @type {string} */ current, /** @type {string} */ prefix) => {
            for (const child of fs.readdirSync(current, { withFileTypes: true })) {
                const rel = prefix ? `${prefix}/${child.name}` : child.name;
                const full = path.join(current, child.name);
                if (child.isDirectory()) {
                    walk(full, rel);
                } else if (child.isFile()) {
                    files.add(rel);
                }
            }
        };
        walk(found.manifestDir, '');
        plugins.push({
            id: packageId(pjson) || entry.name,
            version: typeof pjson.version === 'string' ? pjson.version : undefined,
            packageJson: pjson,
            files
        });
    }
    return validateDeployedPlugins(profileName, plugins);
}

/**
 * Stage a build-owned plugin directory for a profile from an already
 * downloaded plugin tree. Never mutates the source tree or user plugin dirs.
 *
 * @param {string} profileName
 * @param {string} rootPackagePath
 * @param {string} sourceDir
 * @param {string} outDir
 */
function stagePluginDirectory(profileName, rootPackagePath, sourceDir, outDir) {
    const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
    const resolved = resolvePluginProfile(profileName, rootPackage);
    if (!fs.existsSync(sourceDir)) {
        throw new Error(`Downloaded plugin directory does not exist: ${sourceDir}`);
    }
    const sourceReal = fs.realpathSync(sourceDir);
    const parsedOut = path.resolve(outDir);
    if (parsedOut === sourceReal || sourceReal.startsWith(`${parsedOut}${path.sep}`)) {
        throw new Error('Refusing to stage plugins over the source plugin directory');
    }
    if (parsedOut === path.dirname(rootPackagePath) || parsedOut === path.parse(parsedOut).root) {
        throw new Error(`Refusing unsafe staging directory: ${parsedOut}`);
    }
    const doomed = {
        forbiddenIds: new Set(resolved.forbiddenIds.map(normalizeId)),
        forbiddenPrefixes: resolved.forbiddenPrefixes.map(normalizeId)
    };
    fs.rmSync(parsedOut, { recursive: true, force: true });
    fs.mkdirSync(parsedOut, { recursive: true });
    try {
        const stagedIds = [];
        for (const entry of fs.readdirSync(sourceReal, { withFileTypes: true })) {
            if (!entry.isDirectory()) {
                continue;
            }
            const sourceRoot = path.join(sourceReal, entry.name);
            const found = findManifest(sourceRoot);
            if (!found) {
                continue;
            }
            /** @type {any} */
            const pjson = JSON.parse(fs.readFileSync(found.manifestPath, 'utf-8'));
            const id = normalizeId(packageId(pjson) || entry.name);
            if (isForbiddenPlugin(id, doomed)) {
                continue;
            }
            const forbiddenRefs = declaredDependencies(pjson).filter((dependency) => isForbiddenPlugin(dependency, doomed));
            if (forbiddenRefs.length > 0) {
                throw new Error(`Plugin "${id}" depends on a forbidden Microsoft plugin: ${forbiddenRefs.join(', ')}`);
            }
            fs.cpSync(sourceRoot, path.join(parsedOut, entry.name), { recursive: true });
            stagedIds.push(id);
        }
        const verification = verifyPluginDirectory(profileName, parsedOut);
        if (!verification.valid) {
            throw new Error(
                `Plugin profile "${profileName}" staging failed verification:\n${verification.errors.join('\n')}\n` +
                    'Run "yarn download:plugins" to refresh the pinned Open VSX plugin tree for this profile.'
            );
        }
        const manifest = {
            schema: 1,
            profile: profileName,
            description: resolved.description,
            notebookExecution: resolved.notebookExecution,
            nativeExtensions: resolved.nativeExtensions,
            forbiddenIds: resolved.forbiddenIds,
            forbiddenPrefixes: resolved.forbiddenPrefixes,
            requiredIds: resolved.requiredIds,
            warnings: verification.warnings,
            plugins: stagedIds.sort()
        };
        fs.writeFileSync(path.join(parsedOut, '.nuke-plugin-profile.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
        return manifest;
    } catch (error) {
        // Never leave a half-staged profile directory behind (and never a
        // success manifest) when staging or verification fails closed.
        fs.rmSync(parsedOut, { recursive: true, force: true });
        throw error;
    }
}

function main() {
    const args = process.argv.slice(2);
    const command = args[0];
    if (!command || command === '--help' || command === '-h') {
        console.log(
            'Usage: node scripts/plugin-profiles.js <list|plan|verify|stage> [profile] [--source <dir>] [--out <dir>] [--dir <dir>]'
        );
        return;
    }
    if (command === 'list') {
        for (const [name, profile] of Object.entries(PROFILES)) {
            console.log(`${name.padEnd(20)} ${profile.description}`);
        }
        return;
    }
    const profile = args[1];
    if (!profile || !PROFILES[profile]) {
        throw new Error(`Unknown plugin profile "${profile || ''}". Known profiles: ${SUPPORTED_PROFILES.join(', ')}`);
    }
    const rootPackagePath = path.resolve(__dirname, '..', 'package.json');
    if (command === 'plan') {
        const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
        console.log(JSON.stringify(resolvePluginProfile(profile, rootPackage), null, 2));
        return;
    }
    const flag = (/** @type {string} */ name) => {
        const index = args.indexOf(name);
        return index >= 0 ? args[index + 1] : undefined;
    };
    if (command === 'verify') {
        const dir = flag('--dir') || path.resolve(__dirname, '..', 'plugins');
        const result = verifyPluginDirectory(profile, dir);
        if (!result.valid) {
            console.error(result.errors.join('\n'));
            process.exitCode = 1;
            return;
        }
        for (const warning of result.warnings) {
            console.warn(`[plugin-profiles] warning: ${warning}`);
        }
        console.log(`[plugin-profiles] ${profile}: ${result.installedIds.length} plugins verified`);
        return;
    }
    if (command === 'stage') {
        const source = flag('--source') || path.resolve(__dirname, '..', 'plugins');
        const out = flag('--out') || path.resolve(__dirname, '..', `.plugins-${profile}`);
        const manifest = stagePluginDirectory(profile, rootPackagePath, source, out);
        for (const warning of manifest.warnings) {
            console.warn(`[plugin-profiles] warning: ${warning}`);
        }
        console.log(`[plugin-profiles] ${profile}: staged ${manifest.plugins.length} plugins into ${out}`);
        return;
    }
    throw new Error(`Unknown command "${command}"`);
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`[plugin-profiles] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = {
    PROFILES,
    SUPPORTED_PROFILES,
    REQUIRED_PLUGINS,
    resolvePluginProfile,
    validateDeployedPlugins,
    verifyPluginDirectory,
    stagePluginDirectory
};
