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
 * Resolve one named profile against the root package's pinned plugin manifest.
 *
 * @param {string} profileName
 * @param {{ theiaPlugins?: Record<string, string>; theiaPluginsExcludeIds?: string[] }} rootPackage
 */
function resolvePluginProfile(profileName, rootPackage) {
    const canonicalName = normalizeProfileName(profileName);
    const profile = PROFILES[canonicalName];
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
        name: canonicalName,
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
    const canonicalName = normalizeProfileName(profileName);
    const profile = PROFILES[canonicalName];
    if (!profile) {
        throw new Error(`Unknown plugin profile "${profileName}"`);
    }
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
 * Read a staged plugin directory and validate it for the profile. When a root
 * package path is supplied, deployed plugins outside the pinned inventory are
 * rejected as well.
 *
 * @param {string} profileName
 * @param {string} dir
 * @param {string} [rootPackagePath]
 */
function verifyPluginDirectory(profileName, dir, rootPackagePath) {
    const canonicalName = normalizeProfileName(profileName);
    if (!PROFILES[canonicalName]) {
        throw new Error(`Unknown plugin profile "${profileName}"`);
    }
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
    let allowedIds;
    if (rootPackagePath) {
        const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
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
    return validateDeployedPlugins(canonicalName, plugins, allowedIds);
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
    const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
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
                        'Remove stale or unpinned plugin directories and run "yarn download:plugins".'
                );
            }
            fs.cpSync(sourceRoot, path.join(parsedOut, entryName), { recursive: true });
            stagedIds.push(id);
        }
        const verification = verifyPluginDirectory(resolved.name, parsedOut, rootPackagePath);
        if (!verification.valid) {
            throw new Error(
                `Plugin profile "${profileName}" staging failed verification:\n${verification.errors.join('\n')}\n` +
                    'Run "yarn download:plugins" to refresh the pinned Open VSX plugin tree for this profile.'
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
    const configuredProfile = normalizeProfileName(rawEnvProfile);
    if (configuredProfile && !SUPPORTED_PROFILES.includes(configuredProfile)) {
        throw new Error(`Unknown NUKE_PLUGIN_PROFILE "${String(rawEnvProfile)}". Known profiles: ${SUPPORTED_PROFILES.join(', ')}`);
    }
    // Core's normalizePluginProfile maps unset/empty/whitespace to "legacy";
    // validate the effective profile rather than silently trusting the
    // manifest when an empty override is present.
    const effectiveProfile = configuredProfile || 'legacy';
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
    return { manifest, profile: manifest.profile, installedIds: installed, warnings: verification.warnings };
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
        const result = checkRuntimePluginProfile(dir, {
            envProfile: process.env.NUKE_PLUGIN_PROFILE,
            rootPackagePath
        });
        for (const warning of result.warnings) {
            console.warn(`[plugin-profiles] warning: ${warning}`);
        }
        console.log(
            `[plugin-profiles] runtime profile "${result.profile}" matches ${result.installedIds.length} deployed plugins in ${dir}`
        );
        return;
    }
    const profile = normalizeProfileName(args[1]);
    if (!profile || !PROFILES[profile]) {
        throw new Error(`Unknown plugin profile "${args[1] || ''}". Known profiles: ${SUPPORTED_PROFILES.join(', ')}`);
    }
    if (command === 'plan') {
        const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
        console.log(JSON.stringify(resolvePluginProfile(profile, rootPackage), null, 2));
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
    REQUIRED_PLUGINS,
    normalizeProfileName,
    resolvePluginProfile,
    computePinnedPluginInventory,
    validateDeployedPlugins,
    verifyPluginDirectory,
    stagePluginDirectory,
    readPluginProfileManifest,
    checkRuntimePluginProfile
};
