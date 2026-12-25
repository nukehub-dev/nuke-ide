// @ts-check
/**
 * Open VSX plugin-profile planning and verification.
 *
 * Native Theia extension selection (scripts/with-extension-set.js) and plugin
 * selection are independent. This wrapper resolves a pinned plugin profile
 * (legacy, bridge, native, native-with-python, minimal), stages a build-owned
 * plugin directory from the downloaded plugin tree, and verifies deployed IDs,
 * declared dependency closure, platform artifacts, and mandatory notebook
 * assets before a launch. The runtime default is `native`, and standard
 * downloads default to the same built-in-only profile; explicit `legacy`,
 * `bridge` and `native-with-python` downloads use the pinned compatibility
 * manifest for compatibility/rollback builds.
 */
const fs = require('fs');
const path = require('path');
const { REQUIRED: REQUIRED_EXTENSIONS, OPTIONAL: OPTIONAL_EXTENSIONS } = require('./extension-catalog.js');

const SUPPORTED_PROFILES = ['legacy', 'bridge', 'native', 'native-with-python', 'minimal'];
const DEFAULT_PROFILE = 'native';
// Standard downloads use the native default: built-in Theia pack and icon
// theme only, including the .ipynb serializer, notebook renderers and Python
// grammar. Explicit legacy/bridge/native-with-python downloads use the pinned
// compatibility manifest for compatibility/rollback builds.
const DEFAULT_DOWNLOAD_PROFILE = 'native';
const COMPATIBILITY_PLUGIN_MANIFEST = path.join(__dirname, 'compatibility-plugins.json');

/**
 * @typedef {{
 *   description: string;
 *   excludeIds: string[];
 *   excludePrefixes: string[];
 *   requiredProviders: string[];
 *   requiredExtensions?: string[];
 *   minimal?: boolean;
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
        requiredExtensions: [],
        minimal: false,
        notebookExecution: false
    },
    bridge: {
        description: 'Jupyter plugin retained; Microsoft Python suite removed',
        excludeIds: ['ms-python.python'],
        excludePrefixes: ['ms-python.'],
        requiredProviders: ['ms-toolsai.jupyter'],
        requiredExtensions: ['nuke-python'],
        minimal: false,
        notebookExecution: false
    },
    native: {
        description: 'No Microsoft Python or Jupyter plugin; native notebook execution on',
        excludeIds: ['ms-python.python', 'ms-toolsai.jupyter'],
        excludePrefixes: ['ms-python.', 'ms-toolsai.'],
        requiredProviders: [],
        requiredExtensions: ['nuke-notebook', 'nuke-python'],
        minimal: false,
        notebookExecution: true
    },
    'native-with-python': {
        description: 'Microsoft Python plugin retained; Jupyter suite removed; native execution on',
        excludeIds: ['ms-toolsai.jupyter'],
        excludePrefixes: ['ms-toolsai.'],
        requiredProviders: ['ms-python.python'],
        requiredExtensions: ['nuke-notebook', 'nuke-python'],
        minimal: false,
        notebookExecution: true
    },
    minimal: {
        description: 'No Microsoft Python/Jupyter plugins and no optional native tools',
        excludeIds: ['ms-python.python', 'ms-toolsai.jupyter'],
        excludePrefixes: ['ms-python.', 'ms-toolsai.'],
        requiredProviders: [],
        requiredExtensions: [],
        minimal: true,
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
 * Normalize a profile name consistently with Core's `normalizePluginProfile`.
 *
 * @param {string | undefined} profileName
 * @returns {string}
 */
function normalizeProfileName(profileName) {
    return String(profileName ?? '')
        .trim()
        .toLowerCase();
}

/**
 * @param {unknown} raw
 * @returns {string}
 */
function unknownProfileMessage(raw) {
    return (
        `Unknown plugin profile "${String(raw ?? '')}". Known profiles: ${SUPPORTED_PROFILES.join(', ')}. ` +
        'Set NUKE_PLUGIN_PROFILE to one of these values, or leave it unset to use native.'
    );
}

/**
 * Validate and normalize a profile name consistently across Core, scripts,
 * Electron, Docker and the notebook harness. Unset/empty/whitespace resolves
 * to the native default unless `allowUnset` is false or `defaultProfile`
 * overrides it; unknown names throw an actionable error instead of silently
 * falling back.
 *
 * @param {string | undefined} profileName
 * @param {{ allowUnset?: boolean; defaultProfile?: string }} [options]
 * @returns {string}
 */
function resolveProfileName(profileName, options = {}) {
    const normalized = normalizeProfileName(profileName);
    if (!normalized) {
        if (options.allowUnset === false) {
            throw new Error(unknownProfileMessage(profileName));
        }
        return options.defaultProfile || DEFAULT_PROFILE;
    }
    if (!SUPPORTED_PROFILES.includes(normalized)) {
        throw new Error(unknownProfileMessage(profileName));
    }
    return normalized;
}

/**
 * Command a user should run to download plugins for a profile. Native is the
 * standard default; other profiles need an explicit NUKE_PLUGIN_PROFILE.
 *
 * @param {string | undefined} profileName
 * @returns {string}
 */
function downloadPluginsCommand(profileName) {
    const normalized = normalizeProfileName(profileName);
    if (!normalized || normalized === DEFAULT_DOWNLOAD_PROFILE) {
        return 'yarn download:plugins';
    }
    return `NUKE_PLUGIN_PROFILE=${normalized} yarn download:plugins`;
}

/**
 * Load the pinned Open VSX compatibility provider manifest.
 *
 * @param {string} [manifestPath]
 * @returns {{ schema: number; description?: string; plugins: Record<string, { version: string; url: string }>; excludedExtensionIds: string[] }}
 */
function loadCompatibilityPluginManifest(manifestPath = COMPATIBILITY_PLUGIN_MANIFEST) {
    const resolved = path.resolve(manifestPath);
    /** @type {any} */
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
    } catch (error) {
        throw new Error(
            `Could not read pinned compatibility plugin manifest at ${resolved}: ${error instanceof Error ? error.message : String(error)}`
        );
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.schema !== 1) {
        throw new Error(`Invalid compatibility plugin manifest at ${resolved}: schema must be 1.`);
    }
    if (!parsed.plugins || typeof parsed.plugins !== 'object' || Array.isArray(parsed.plugins)) {
        throw new Error(`Invalid compatibility plugin manifest at ${resolved}: plugins must be an object.`);
    }
    /** @type {Record<string, { version: string; url: string }>} */
    const plugins = {};
    for (const [id, entry] of Object.entries(parsed.plugins)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new Error(`Invalid compatibility plugin entry "${id}" in ${resolved}: expected { version, url }.`);
        }
        const { version, url } = /** @type {{ version?: unknown; url?: unknown }} */ (entry);
        if (typeof version !== 'string' || !version.trim()) {
            throw new Error(`Compatibility plugin "${id}" in ${resolved} has no pinned version.`);
        }
        if (typeof url !== 'string' || !/^https?:\/\//.test(url.trim()) || !url.trim().endsWith('.vsix')) {
            throw new Error(`Compatibility plugin "${id}" in ${resolved} has no pinned .vsix download URL.`);
        }
        if (!url.includes(version)) {
            throw new Error(`Compatibility plugin "${id}" URL in ${resolved} does not include the pinned version "${version}".`);
        }
        plugins[id] = { version: version.trim(), url: url.trim() };
    }
    if (Object.keys(plugins).length === 0) {
        throw new Error(`Pinned compatibility plugin manifest at ${resolved} declares no plugins.`);
    }
    const excludedExtensionIds = parsed.excludedExtensionIds === undefined ? [] : parsed.excludedExtensionIds;
    if (
        !Array.isArray(excludedExtensionIds) ||
        excludedExtensionIds.some((/** @type {unknown} */ id) => typeof id !== 'string' || !id.trim())
    ) {
        throw new Error(`Invalid compatibility plugin manifest at ${resolved}: excludedExtensionIds must be a string array.`);
    }
    return {
        schema: parsed.schema,
        description: typeof parsed.description === 'string' ? parsed.description : undefined,
        plugins,
        excludedExtensionIds: excludedExtensionIds.map((/** @type {string} */ id) => id.trim())
    };
}

/**
 * @param {Record<string, any>} rootPackage
 * @param {ReturnType<typeof loadCompatibilityPluginManifest>} [manifest]
 * @returns {Record<string, any>}
 */
function mergeCompatibilityPlugins(rootPackage, manifest = loadCompatibilityPluginManifest()) {
    const pinned = { ...(rootPackage.theiaPlugins || {}) };
    for (const [id, entry] of Object.entries(manifest.plugins)) {
        pinned[id] = entry.url;
    }
    const rootExcludeIds = Array.isArray(rootPackage.theiaPluginsExcludeIds) ? rootPackage.theiaPluginsExcludeIds : [];
    return {
        ...rootPackage,
        theiaPlugins: pinned,
        theiaPluginsExcludeIds: [...new Set([...rootExcludeIds, ...manifest.excludedExtensionIds])]
    };
}

/**
 * Read root package.json plus the pinned compatibility manifest for profile
 * resolution and staging.
 *
 * @param {string} rootPackagePath
 * @param {{ compatibilityManifestPath?: string; compatibilityManifest?: ReturnType<typeof loadCompatibilityPluginManifest> }} [options]
 */
function loadPinnedRootPackage(rootPackagePath, options = {}) {
    const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
    const compatibilityManifest = options.compatibilityManifest || loadCompatibilityPluginManifest(options.compatibilityManifestPath);
    return { rootPackage: mergeCompatibilityPlugins(rootPackage, compatibilityManifest), compatibilityManifest };
}

/**
 * @param {string} profileName
 * @param {string} rootPackagePath
 * @param {{ compatibilityManifestPath?: string; compatibilityManifest?: ReturnType<typeof loadCompatibilityPluginManifest> }} [options]
 */
function resolvePluginProfileFromRootPackage(profileName, rootPackagePath, options = {}) {
    const { rootPackage } = loadPinnedRootPackage(rootPackagePath, options);
    return resolvePluginProfile(profileName, rootPackage);
}

/**
 * Resolve one named profile against the root package's pinned plugin manifest.
 *
 * @param {string} profileName
 * @param {{ theiaPlugins?: Record<string, string>; theiaPluginsExcludeIds?: string[] }} rootPackage
 */
function resolvePluginProfile(profileName, rootPackage) {
    const canonicalName = resolveProfileName(profileName, { allowUnset: false });
    const profile = PROFILES[canonicalName];
    if (!profile) {
        throw new Error(unknownProfileMessage(profileName));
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
        name: canonicalName,
        description: profile.description,
        notebookExecution: profile.notebookExecution,
        nativeExtensions: profile.nativeExtensions,
        requiredExtensions: [...(profile.requiredExtensions || [])],
        minimal: profile.minimal === true,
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
 * Return the pinned compatibility providers expected for one profile. The
 * manifest holds all eight Microsoft providers; profiles exclude their
 * forbidden namespaces (for example native excludes both suites).
 *
 * @param {string} profileName
 * @param {ReturnType<typeof loadCompatibilityPluginManifest>} [manifest]
 * @returns {Record<string, { version: string; url: string }>}
 */
function compatibilityPinsForProfile(profileName, manifest = loadCompatibilityPluginManifest()) {
    const canonicalName = resolveProfileName(profileName, { allowUnset: false });
    const profile = PROFILES[canonicalName];
    const forbiddenIds = new Set(profile.excludeIds.map(normalizeId));
    const forbiddenPrefixes = profile.excludePrefixes.map(normalizeId);
    /** @type {Record<string, { version: string; url: string }>} */
    const pins = {};
    for (const [id, pin] of Object.entries(manifest.plugins)) {
        const normalized = normalizeId(id);
        if (forbiddenIds.has(normalized) || forbiddenPrefixes.some((prefix) => normalized.startsWith(prefix))) {
            continue;
        }
        pins[id] = pin;
    }
    return pins;
}

/**
 * Verify that every compatibility provider expected for a profile is present
 * at the exact pinned version. Shared by staging, launch, runtime and packaged
 * Electron verification so stale/incomplete trees cannot pass one path only.
 *
 * @param {string} profileName
 * @param {Array<{ id?: string; version?: string; packageJson?: any }>} plugins
 * @param {ReturnType<typeof loadCompatibilityPluginManifest>} [manifest]
 */
function validateCompatibilityPluginPins(profileName, plugins, manifest = loadCompatibilityPluginManifest()) {
    const canonicalName = resolveProfileName(profileName, { allowUnset: false });
    const pins = compatibilityPinsForProfile(canonicalName, manifest);
    const installed = new Map();
    for (const plugin of plugins) {
        const id = normalizeId(plugin.id || packageId(plugin.packageJson));
        if (!id) {
            continue;
        }
        const version =
            typeof plugin.version === 'string'
                ? plugin.version
                : typeof plugin.packageJson?.version === 'string'
                  ? plugin.packageJson.version
                  : undefined;
        installed.set(id, version);
    }
    const requiredProviders = new Set((PROFILES[canonicalName].requiredProviders || []).map(normalizeId));
    const command = downloadPluginsCommand(canonicalName);
    const errors = [];
    for (const [id, pin] of Object.entries(pins)) {
        const normalized = normalizeId(id);
        if (!installed.has(normalized)) {
            const missing = requiredProviders.has(normalized)
                ? `required plugin "${id}" is missing for profile "${canonicalName}" (required provider)`
                : `Pinned compatibility plugin "${id}" (${pin.version}) is missing for profile "${canonicalName}"`;
            errors.push(
                `${missing}. Pinned compatibility version is "${pin.version}". ` +
                    `Run "${command}" to fetch the complete pinned compatibility manifest for profile "${canonicalName}".`
            );
            continue;
        }
        const version = installed.get(normalized);
        if (version !== pin.version) {
            errors.push(
                `Pinned compatibility plugin "${id}" is version "${version ?? 'unknown'}" for profile "${canonicalName}", expected "${pin.version}". ` +
                    `Remove the stale plugin directory and run "${command}" for profile "${canonicalName}".`
            );
        }
    }
    return { valid: errors.length === 0, errors, pins };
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
 * Derive the allowed deployed plugin inventory from the profile's pinned root
 * plugins and their declared extension-pack/dependency closure. Plugins in the
 * source/deployed tree that are outside this closure are rejected instead of
 * being copied or trusted.
 *
 * @param {{ plugins: Record<string, string>; requiredIds: string[]; excludeIdsFromRoot?: string[]; forbiddenIds: string[]; forbiddenPrefixes: string[] }} plan
 * @param {Map<string, any>} manifestsById
 * @returns {Set<string>}
 */
function computePinnedPluginInventory(plan, manifestsById) {
    const excluded = new Set((plan.excludeIdsFromRoot || []).map(normalizeId));
    const forbiddenIds = new Set(plan.forbiddenIds.map(normalizeId));
    const forbiddenPrefixes = plan.forbiddenPrefixes.map(normalizeId);
    const isForbidden = (/** @type {string} */ id) => forbiddenIds.has(id) || forbiddenPrefixes.some((prefix) => id.startsWith(prefix));
    const allowed = new Set();
    const queue = [...Object.keys(plan.plugins), ...plan.requiredIds].map(normalizeId);
    while (queue.length > 0) {
        const id = queue.shift();
        if (!id || allowed.has(id) || excluded.has(id) || isForbidden(id)) {
            continue;
        }
        allowed.add(id);
        const pjson = manifestsById.get(id);
        for (const dependency of declaredDependencies(pjson)) {
            queue.push(normalizeId(dependency));
        }
    }
    return allowed;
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
 * @param {Iterable<string>} [allowedPluginIds] Optional pinned inventory; when omitted only profile/required checks run.
 */
function validateDeployedPlugins(profileName, plugins, allowedPluginIds) {
    const canonicalName = resolveProfileName(profileName, { allowUnset: false });
    const profile = PROFILES[canonicalName];
    const doomed = {
        forbiddenIds: new Set(profile.excludeIds.map(normalizeId)),
        forbiddenPrefixes: profile.excludePrefixes.map(normalizeId)
    };
    const allowedInventory = allowedPluginIds ? new Set([...allowedPluginIds].map(normalizeId)) : undefined;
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
            errors.push(`forbidden Microsoft plugin "${id}" is deployed for profile "${canonicalName}"`);
        } else if (allowedInventory && !allowedInventory.has(id)) {
            errors.push(`plugin "${id}" is deployed outside the pinned plugin inventory for profile "${canonicalName}"`);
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
            if (typeof pjson.browser === 'string' && files && !manifestEntrypointExists(files, pjson.browser)) {
                errors.push(`plugin "${id}" browser entrypoint "${pjson.browser}" is missing`);
            }
        }
    }
    for (const required of REQUIRED_PLUGINS) {
        if (!installed.has(normalizeId(required))) {
            errors.push(`required plugin "${required}" is missing for profile "${canonicalName}"`);
        }
    }
    for (const required of profile.requiredProviders || []) {
        if (!installed.has(normalizeId(required))) {
            errors.push(`required plugin "${required}" is missing for profile "${canonicalName}" (required provider)`);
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
 * Collect relative file paths under a plugin tree while rejecting symlinks at
 * any depth. Staging and verification share this fail-closed walk so symlinked
 * providers or nested content cannot be skipped or followed.
 *
 * @param {string} root
 * @param {'stage' | 'verify'} action
 * @returns {Set<string>}
 */
function collectPluginTreeFiles(root, action) {
    /** @type {Set<string>} */
    const files = new Set();
    const walk = (/** @type {string} */ current, /** @type {string} */ prefix) => {
        for (const child of fs.readdirSync(current, { withFileTypes: true })) {
            const rel = prefix ? `${prefix}/${child.name}` : child.name;
            const full = path.join(current, child.name);
            if (child.isSymbolicLink()) {
                throw new Error(`Refusing to ${action} symlinked plugin content: ${full}`);
            }
            if (child.isDirectory()) {
                walk(full, rel);
            } else if (child.isFile()) {
                files.add(rel);
            }
        }
    };
    walk(root, '');
    return files;
}

/**
 * Read a staged plugin directory and validate it for the profile. When a root
 * package path is supplied, deployed plugins outside the pinned inventory are
 * rejected as well.
 *
 * @param {string} profileName
 * @param {string} dir
 * @param {string} [rootPackagePath]
 */
function verifyPluginDirectory(profileName, dir, rootPackagePath) {
    const canonicalName = resolveProfileName(profileName, { allowUnset: false });
    /** @type {import('fs').Stats} */
    let dirStats;
    try {
        dirStats = fs.lstatSync(path.resolve(dir));
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            throw new Error(`Plugin directory does not exist: ${dir}`);
        }
        throw error;
    }
    if (dirStats.isSymbolicLink()) {
        throw new Error(`Refusing to verify symlinked plugin directory: ${dir}`);
    }
    if (!dirStats.isDirectory()) {
        throw new Error(`Plugin directory is not a directory: ${dir}`);
    }
    /** @type {Array<{ id: string; version?: string; packageJson?: any; files?: Set<string> }>} */
    const plugins = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) {
            throw new Error(`Refusing to verify symlinked plugin directory: ${path.join(dir, entry.name)}`);
        }
        if (!entry.isDirectory()) {
            continue;
        }
        const root = path.join(dir, entry.name);
        const treeFiles = collectPluginTreeFiles(root, 'verify');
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
        const manifestPrefix = path.relative(root, found.manifestDir).split(path.sep).join('/');
        /** @type {Set<string>} */
        const files = new Set();
        for (const rel of treeFiles) {
            if (!manifestPrefix) {
                files.add(rel);
            } else if (rel.startsWith(`${manifestPrefix}/`)) {
                files.add(rel.slice(manifestPrefix.length + 1));
            }
        }
        plugins.push({
            id: packageId(pjson) || entry.name,
            version: typeof pjson.version === 'string' ? pjson.version : undefined,
            packageJson: pjson,
            files
        });
    }
    let allowedIds;
    if (rootPackagePath) {
        const { rootPackage } = loadPinnedRootPackage(rootPackagePath);
        const plan = resolvePluginProfile(canonicalName, rootPackage);
        const manifestsById = new Map();
        for (const plugin of plugins) {
            const id = normalizeId(plugin.id);
            if (!manifestsById.has(id)) {
                manifestsById.set(id, plugin.packageJson);
            }
        }
        allowedIds = computePinnedPluginInventory(plan, manifestsById);
    }
    const result = validateDeployedPlugins(canonicalName, plugins, allowedIds);
    const compatibility = validateCompatibilityPluginPins(canonicalName, plugins);
    if (!compatibility.valid) {
        result.errors = [...result.errors, ...compatibility.errors];
        result.valid = false;
    }
    return result;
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
function resolvePotentialRealPath(target) {
    const resolved = path.resolve(target);
    const missing = [];
    let current = resolved;
    for (;;) {
        try {
            const real = fs.realpathSync(current);
            return path.join(real, ...missing.reverse());
        } catch {
            const parent = path.dirname(current);
            if (parent === current) {
                return resolved;
            }
            missing.push(path.basename(current));
            current = parent;
        }
    }
}

function stagePluginDirectory(profileName, rootPackagePath, sourceDir, outDir) {
    const { rootPackage, compatibilityManifest } = loadPinnedRootPackage(rootPackagePath);
    const resolved = resolvePluginProfile(profileName, rootPackage);
    if (!fs.existsSync(sourceDir)) {
        throw new Error(`Downloaded plugin directory does not exist: ${sourceDir}`);
    }
    const sourceReal = fs.realpathSync(sourceDir);
    const parsedOut = path.resolve(outDir);
    if (parsedOut === sourceReal || parsedOut === sourceDir) {
        throw new Error('Refusing to stage plugins over the source plugin directory');
    }
    const outRealCandidate = resolvePotentialRealPath(parsedOut);
    const rootPackageReal = resolvePotentialRealPath(path.dirname(rootPackagePath));
    if (outRealCandidate === sourceReal || outRealCandidate.startsWith(`${sourceReal}${path.sep}`)) {
        throw new Error('Refusing to stage plugins inside the source plugin directory');
    }
    if (sourceReal.startsWith(`${outRealCandidate}${path.sep}`)) {
        throw new Error('Refusing to stage plugins over the source plugin directory');
    }
    if (
        outRealCandidate === rootPackageReal ||
        outRealCandidate === path.parse(outRealCandidate).root ||
        parsedOut === path.parse(parsedOut).root
    ) {
        throw new Error(`Refusing unsafe staging directory: ${parsedOut}`);
    }
    if (fs.existsSync(parsedOut)) {
        const stat = fs.lstatSync(parsedOut);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
            throw new Error(`Refusing unsafe staging directory: ${parsedOut}`);
        }
        const entries = fs.readdirSync(parsedOut);
        if (entries.length > 0 && !entries.includes('.nuke-plugin-profile.json')) {
            throw new Error(`Refusing to stage plugins into non-empty directory without a profile manifest: ${parsedOut}`);
        }
    }
    const doomed = {
        forbiddenIds: new Set(resolved.forbiddenIds.map(normalizeId)),
        forbiddenPrefixes: resolved.forbiddenPrefixes.map(normalizeId)
    };
    /** @type {Array<{ entryName: string; sourceRoot: string; pjson: any; id: string }>} */
    const sourcePlugins = [];
    for (const entry of fs.readdirSync(sourceReal, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) {
            throw new Error(`Refusing to stage symlinked plugin directory: ${path.join(sourceReal, entry.name)}`);
        }
        if (!entry.isDirectory()) {
            continue;
        }
        const sourceRoot = path.join(sourceReal, entry.name);
        collectPluginTreeFiles(sourceRoot, 'stage');
        const found = findManifest(sourceRoot);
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
        sourcePlugins.push({
            entryName: entry.name,
            sourceRoot,
            pjson,
            id: normalizeId(packageId(pjson) || entry.name)
        });
    }
    const manifestsById = new Map();
    for (const plugin of sourcePlugins) {
        if (!manifestsById.has(plugin.id)) {
            manifestsById.set(plugin.id, plugin.pjson);
        }
    }
    const sourceCompatibility = validateCompatibilityPluginPins(
        resolved.name,
        sourcePlugins.map((plugin) => ({
            id: plugin.id,
            version: typeof plugin.pjson.version === 'string' ? plugin.pjson.version : undefined
        })),
        compatibilityManifest
    );
    if (!sourceCompatibility.valid) {
        throw new Error(
            `Plugin profile "${profileName}" source failed compatibility verification:\n${sourceCompatibility.errors.join('\n')}`
        );
    }
    const allowedIds = computePinnedPluginInventory(resolved, manifestsById);
    fs.rmSync(parsedOut, { recursive: true, force: true });
    fs.mkdirSync(parsedOut, { recursive: true });
    try {
        const stagedIds = [];
        for (const plugin of sourcePlugins) {
            const { entryName, sourceRoot, pjson, id } = plugin;
            if (isForbiddenPlugin(id, doomed)) {
                continue;
            }
            const forbiddenRefs = declaredDependencies(pjson).filter((dependency) => isForbiddenPlugin(dependency, doomed));
            if (forbiddenRefs.length > 0) {
                throw new Error(`Plugin "${id}" depends on a forbidden Microsoft plugin: ${forbiddenRefs.join(', ')}`);
            }
            if (!allowedIds.has(id)) {
                throw new Error(
                    `Unexpected plugin "${id}" is outside the pinned plugin inventory for profile "${resolved.name}". ` +
                        `Remove stale or unpinned plugin directories and run "${downloadPluginsCommand(resolved.name)}".`
                );
            }
            fs.cpSync(sourceRoot, path.join(parsedOut, entryName), { recursive: true });
            stagedIds.push(id);
        }
        const verification = verifyPluginDirectory(resolved.name, parsedOut, rootPackagePath);
        if (!verification.valid) {
            throw new Error(
                `Plugin profile "${profileName}" staging failed verification:\n${verification.errors.join('\n')}\n` +
                    `Run "${downloadPluginsCommand(resolved.name)}" to refresh the pinned Open VSX plugin tree for profile "${resolved.name}".`
            );
        }
        const manifest = {
            schema: 1,
            profile: resolved.name,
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

/**
 * Read and validate a staged/packaged `.nuke-plugin-profile.json` manifest.
 *
 * @param {string} dir
 */
function readPluginProfileManifest(dir) {
    const manifestPath = path.join(dir, '.nuke-plugin-profile.json');
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`Plugin profile manifest is missing at ${manifestPath}. Stage or package a verified plugin profile first.`);
    }
    /** @type {any} */
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch (error) {
        throw new Error(`Invalid plugin profile manifest at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Invalid plugin profile manifest at ${manifestPath}.`);
    }
    if (parsed.schema !== 1) {
        throw new Error(`Unsupported plugin profile manifest schema "${String(parsed.schema)}" at ${manifestPath}.`);
    }
    const profile = normalizeProfileName(parsed.profile);
    if (!SUPPORTED_PROFILES.includes(profile)) {
        throw new Error(`Plugin profile manifest has unsupported profile "${String(parsed.profile)}" at ${manifestPath}.`);
    }
    if (!Array.isArray(parsed.plugins) || parsed.plugins.some((/** @type {unknown} */ entry) => typeof entry !== 'string')) {
        throw new Error(`Plugin profile manifest has an invalid plugin list at ${manifestPath}.`);
    }
    return { ...parsed, profile };
}

/**
 * Validate that a runtime profile selection (for example Docker's
 * `NUKE_PLUGIN_PROFILE` environment variable) matches the verified plugin
 * payload and manifest baked into the deployed directory.
 *
 * @param {string} dir
 * @param {{ envProfile?: string; rootPackagePath?: string }} [options]
 */
function checkRuntimePluginProfile(dir, options = {}) {
    const manifest = readPluginProfileManifest(dir);
    const rawEnvProfile = options.envProfile;
    const effectiveProfile = resolveProfileName(rawEnvProfile, { allowUnset: true });
    if (effectiveProfile !== manifest.profile) {
        throw new Error(
            `Runtime NUKE_PLUGIN_PROFILE="${String(rawEnvProfile ?? '')}" resolves to profile "${effectiveProfile}" and ` +
                `does not match the deployed plugin profile "${manifest.profile}" in ${dir}. Build or run with the profile baked into this image.`
        );
    }
    const verification = verifyPluginDirectory(manifest.profile, dir, options.rootPackagePath);
    if (!verification.valid) {
        throw new Error(`Deployed plugin profile "${manifest.profile}" failed verification:\n${verification.errors.join('\n')}`);
    }
    const installed = [...verification.installedIds].map(normalizeId).sort();
    const listed = manifest.plugins.map((/** @type {string} */ id) => normalizeId(id)).sort();
    if (JSON.stringify(listed) !== JSON.stringify(installed)) {
        throw new Error(
            `Plugin profile manifest plugin list does not match the deployed plugins in ${dir}: ` +
                `manifest [${listed.join(', ')}] vs deployed [${installed.join(', ')}].`
        );
    }
    let extensionSet;
    if (options.extensionSetPath) {
        extensionSet = validateProfileExtensionSet(manifest.profile, options.extensionSetPath);
    }
    return { manifest, profile: manifest.profile, installedIds: installed, warnings: verification.warnings, extensionSet };
}

/**
 * Resolve the pinned download plan for a profile. Unset/empty profiles default
 * to `native`, which fetches only the built-in Theia extension pack and icon
 * theme (the pack preserves the built-in .ipynb serializer, notebook renderers
 * and Python grammar). Explicit legacy downloads keep both Microsoft provider
 * suites from the pinned compatibility manifest for rollback/compatibility;
 * bridge keeps the Jupyter suite, native-with-python keeps the Python suite,
 * and minimal fetches only the built-ins.
 *
 * @param {{ profileName?: string; envProfile?: string; rootPackagePath?: string; repoRoot?: string; compatibilityManifestPath?: string; compatibilityManifest?: ReturnType<typeof loadCompatibilityPluginManifest> }} [options]
 */
function resolveDownloadPlan(options = {}) {
    const rootPackagePath = options.rootPackagePath || path.resolve(__dirname, '..', 'package.json');
    const { rootPackage, compatibilityManifest } = loadPinnedRootPackage(rootPackagePath, options);
    const profile = resolveProfileName(options.profileName ?? options.envProfile, {
        allowUnset: true,
        defaultProfile: DEFAULT_DOWNLOAD_PROFILE
    });
    const plan = resolvePluginProfile(profile, rootPackage);
    const repoRoot = options.repoRoot || path.dirname(rootPackagePath);
    const pluginsDir = path.resolve(repoRoot, rootPackage.theiaPluginsDir || 'plugins');
    /** @type {Record<string, { version: string; url: string }>} */
    const compatibilityPins = {};
    for (const id of Object.keys(plan.plugins)) {
        if (compatibilityManifest.plugins[id]) {
            compatibilityPins[id] = compatibilityManifest.plugins[id];
        }
    }
    const excludeIds = [
        ...new Set([
            ...(rootPackage.theiaPluginsExcludeIds || []),
            ...Object.keys(compatibilityManifest.plugins),
            ...compatibilityManifest.excludedExtensionIds
        ])
    ];
    return {
        profile: plan.name,
        rootPackagePath,
        pluginsDir,
        theiaPluginsDir: rootPackage.theiaPluginsDir || 'plugins',
        plugins: plan.plugins,
        excludeIds,
        forbiddenIds: plan.forbiddenIds,
        forbiddenPrefixes: plan.forbiddenPrefixes,
        requiredIds: plan.requiredIds,
        compatibilityPins
    };
}

/**
 * Read the installed version of a plugin directory, supporting both flat and
 * unpacked VSIX layouts. Returns undefined when no manifest exists.
 *
 * @param {string} pluginsDir
 * @param {string} id
 * @returns {string | undefined}
 */
function readInstalledPluginVersion(pluginsDir, id) {
    for (const candidate of [path.join(pluginsDir, id, 'package.json'), path.join(pluginsDir, id, 'extension', 'package.json')]) {
        if (!fs.existsSync(candidate)) {
            continue;
        }
        try {
            const parsed = JSON.parse(fs.readFileSync(candidate, 'utf-8'));
            return typeof parsed.version === 'string' ? parsed.version : 'unknown';
        } catch {
            return 'invalid';
        }
    }
    return undefined;
}

/**
 * Check that every pinned compatibility provider needed by the profile is
 * present at the exact pinned version.
 *
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 */
function verifyDownloadedCompatibilityPlugins(plan) {
    const command = downloadPluginsCommand(plan.profile);
    const errors = [];
    for (const [id, pin] of Object.entries(plan.compatibilityPins)) {
        const version = readInstalledPluginVersion(plan.pluginsDir, id);
        if (!version) {
            errors.push(
                `Pinned compatibility plugin "${id}" (${pin.version}) is missing from ${plan.pluginsDir} for profile "${plan.profile}". ` +
                    `Run "${command}" to fetch the pinned profile manifest.`
            );
        } else if (version !== pin.version) {
            errors.push(
                `Pinned compatibility plugin "${id}" is version "${version}" in ${plan.pluginsDir}, expected "${pin.version}" for profile "${plan.profile}". ` +
                    `Remove the stale plugin directory and run "${command}".`
            );
        }
    }
    if (errors.length > 0) {
        throw new Error(errors.join('\n'));
    }
    return Object.keys(plan.compatibilityPins);
}

/**
 * Preflight existing compatibility plugin directories before downloading: a
 * stale installed version cannot be refreshed by Theia's directory-exists
 * skip, so fail with explicit removal guidance instead of silently mixing
 * versions.
 *
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 */
function checkExistingCompatibilityPluginVersions(plan) {
    const command = downloadPluginsCommand(plan.profile);
    const errors = [];
    for (const [id, pin] of Object.entries(plan.compatibilityPins)) {
        const version = readInstalledPluginVersion(plan.pluginsDir, id);
        if (version && version !== pin.version) {
            errors.push(
                `Pinned compatibility plugin "${id}" is version "${version}" in ${plan.pluginsDir}, expected "${pin.version}" for profile "${plan.profile}". ` +
                    `Remove ${path.join(plan.pluginsDir, id)} and run "${command}" again.`
            );
        }
    }
    if (errors.length > 0) {
        throw new Error(errors.join('\n'));
    }
}

/**
 * @param {unknown} value
 * @param {string} field
 * @param {string} source
 * @returns {string[]}
 */
function validateStringArray(value, field, source) {
    if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || !entry.trim())) {
        throw new Error(`Invalid extension-set manifest at ${source}: ${field} must be an array of extension names.`);
    }
    const normalized = value.map((entry) => entry.trim());
    if (new Set(normalized).size !== normalized.length) {
        throw new Error(`Invalid extension-set manifest at ${source}: ${field} contains duplicate extensions.`);
    }
    return normalized;
}

/**
 * @param {any} parsed
 * @param {string} source
 */
function normalizeExtensionSetManifest(parsed, source) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Invalid extension-set manifest at ${source}: expected a JSON object.`);
    }
    if (parsed.version !== 1) {
        throw new Error(
            `Unsupported extension-set manifest version "${String(parsed.version)}" at ${source}: expected version 1. Rebuild the application bundle.`
        );
    }
    const included = validateStringArray(parsed.included, 'included', source);
    const excluded = parsed.excluded === undefined ? [] : validateStringArray(parsed.excluded, 'excluded', source);
    const known = new Set([...REQUIRED_EXTENSIONS, ...Object.keys(OPTIONAL_EXTENSIONS)]);
    for (const name of [...included, ...excluded]) {
        if (!known.has(name)) {
            throw new Error(
                `Invalid extension-set manifest at ${source}: unknown extension "${name}". Rebuild the application bundle with the current extension catalog.`
            );
        }
    }
    const includedSet = new Set(included);
    const excludedSet = new Set(excluded);
    for (const name of included) {
        if (excludedSet.has(name)) {
            throw new Error(`Invalid extension-set manifest at ${source}: "${name}" is listed as both included and excluded.`);
        }
    }
    for (const required of REQUIRED_EXTENSIONS) {
        if (!includedSet.has(required) || excludedSet.has(required)) {
            throw new Error(
                `Extension-set manifest at ${source} is missing required extension "${required}". Rebuild the application bundle.`
            );
        }
    }
    return { version: 1, included, excluded, source };
}

/**
 * Read and validate an existing `lib/extension-set.json` manifest.
 *
 * @param {string} manifestPath
 */
function readExtensionSetManifest(manifestPath) {
    const resolved = path.resolve(manifestPath);
    if (!fs.existsSync(resolved)) {
        throw new Error(
            `Extension-set manifest is missing at ${resolved}. Rebuild the application bundle with the selected NUKE_PLUGIN_PROFILE before launching or packaging.`
        );
    }
    /** @type {any} */
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
    } catch (error) {
        throw new Error(
            `Invalid extension-set manifest at ${resolved}: ${error instanceof Error ? error.message : String(error)}. Rebuild the application bundle.`
        );
    }
    return normalizeExtensionSetManifest(parsed, resolved);
}

/**
 * Validate that an extension-set manifest matches the selected plugin profile
 * (required native extensions, pruned minimal bundle, mandatory core pair).
 *
 * @param {string | undefined} profileName
 * @param {string | { version?: unknown; included?: unknown; excluded?: unknown }} manifestOrPath
 * @param {{ source?: string }} [options]
 */
function validateProfileExtensionSet(profileName, manifestOrPath, options = {}) {
    const profile = resolveProfileName(profileName, { allowUnset: true });
    const manifest =
        typeof manifestOrPath === 'string'
            ? readExtensionSetManifest(manifestOrPath)
            : normalizeExtensionSetManifest(manifestOrPath, options.source || 'extension-set manifest');
    const contract = PROFILES[profile];
    const included = new Set(manifest.included);
    const excluded = new Set(manifest.excluded);
    if (contract.minimal) {
        const allowed = new Set(REQUIRED_EXTENSIONS);
        const unexpected = manifest.included.filter((name) => !allowed.has(name));
        if (unexpected.length > 0) {
            throw new Error(
                `Profile "minimal" requires a pruned extension set containing only ${REQUIRED_EXTENSIONS.join(', ')}; ` +
                    `found additional extensions: ${unexpected.join(', ')}. Rebuild with NUKE_PLUGIN_PROFILE=minimal and no NUKE_EXTENSIONS override.`
            );
        }
        return { profile, manifest, included: manifest.included, excluded: manifest.excluded };
    }
    const required = contract.requiredExtensions || [];
    const missing = required.filter((name) => !included.has(name) || excluded.has(name));
    if (missing.length > 0) {
        throw new Error(
            `Profile "${profile}" requires ${missing.join(', ')} but the extension set excludes them. ` +
                `Rebuild with NUKE_PLUGIN_PROFILE=${profile} and a compatible extension selection.`
        );
    }
    return { profile, manifest, included: manifest.included, excluded: manifest.excluded };
}

function main() {
    const args = process.argv.slice(2);
    const command = args[0];
    const flag = (/** @type {string} */ name) => {
        const index = args.indexOf(name);
        return index >= 0 ? args[index + 1] : undefined;
    };
    if (!command || command === '--help' || command === '-h') {
        console.log(
            'Usage: node scripts/plugin-profiles.js <list|plan|verify|stage|check-runtime> [profile] [--source <dir>] [--out <dir>] [--dir <dir>]'
        );
        return;
    }
    if (command === 'list') {
        for (const [name, profile] of Object.entries(PROFILES)) {
            console.log(`${name.padEnd(20)} ${profile.description}`);
        }
        return;
    }
    const rootPackagePath = path.resolve(__dirname, '..', 'package.json');
    if (command === 'check-runtime') {
        const dir = flag('--dir') || path.resolve(__dirname, '..', 'plugins');
        const extensionSetFlag = flag('--extension-set');
        const extensionSetPath = extensionSetFlag
            ? path.resolve(extensionSetFlag)
            : path.resolve(__dirname, '..', 'applications', 'browser', 'lib', 'extension-set.json');
        const result = checkRuntimePluginProfile(dir, {
            envProfile: process.env.NUKE_PLUGIN_PROFILE,
            rootPackagePath,
            extensionSetPath
        });
        for (const warning of result.warnings) {
            console.warn(`[plugin-profiles] warning: ${warning}`);
        }
        console.log(
            `[plugin-profiles] runtime profile "${result.profile}" matches ${result.installedIds.length} deployed plugins in ${dir}`
        );
        if (result.extensionSet) {
            console.log(
                `[plugin-profiles] extension set matches profile "${result.profile}" (${result.extensionSet.included.length} included)`
            );
        }
        return;
    }
    const profile = resolveProfileName(args[1], { allowUnset: false });
    if (command === 'plan') {
        console.log(JSON.stringify(resolvePluginProfileFromRootPackage(profile, rootPackagePath), null, 2));
        return;
    }
    if (command === 'verify') {
        const dir = flag('--dir') || path.resolve(__dirname, '..', 'plugins');
        const result = verifyPluginDirectory(profile, dir, rootPackagePath);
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
    DEFAULT_PROFILE,
    DEFAULT_DOWNLOAD_PROFILE,
    REQUIRED_PLUGINS,
    REQUIRED_EXTENSIONS,
    normalizeProfileName,
    resolveProfileName,
    downloadPluginsCommand,
    loadCompatibilityPluginManifest,
    mergeCompatibilityPlugins,
    resolvePluginProfileFromRootPackage,
    resolveDownloadPlan,
    readInstalledPluginVersion,
    checkExistingCompatibilityPluginVersions,
    verifyDownloadedCompatibilityPlugins,
    readExtensionSetManifest,
    validateProfileExtensionSet,
    resolvePluginProfile,
    compatibilityPinsForProfile,
    validateCompatibilityPluginPins,
    computePinnedPluginInventory,
    validateDeployedPlugins,
    verifyPluginDirectory,
    stagePluginDirectory,
    readPluginProfileManifest,
    checkRuntimePluginProfile
};
