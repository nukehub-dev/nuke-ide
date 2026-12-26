// @ts-check
/**
 * Open VSX plugin inventory planning, staging and verification.
 *
 * The repository root package.json pins the complete set of downloadable
 * plugins. Every build-owned plugin directory is derived from that pinned
 * inventory plus the required built-in plugin IDs, staged into a fresh
 * directory, verified before use, and described by a `.nuke-plugins.json`
 * manifest. Symlinked roots or content, missing entrypoints, duplicate IDs and
 * plugins outside the pinned inventory all fail closed.
 */
const fs = require('fs');
const path = require('path');
const { REQUIRED: REQUIRED_EXTENSIONS, OPTIONAL: OPTIONAL_EXTENSIONS } = require('./extension-catalog.js');

/** Required deployed plugin IDs kept independently of the root pinned plugins. */
const REQUIRED_PLUGINS = ['vscode.ipynb', 'vscode.python', 'vscode.builtin-notebook-renderers', 'pkief.material-icon-theme'];

/**
 * Retired Microsoft Python/Jupyter providers are never part of the built-in
 * inventory. Their IDs stay excluded from Theia's downloader (so a cached
 * extension pack cannot pull them back in), and any deployed or referenced
 * occurrence fails closed.
 */
const FORBIDDEN_PLUGIN_IDS = [
    'ms-python.python',
    'ms-python.debugpy',
    'ms-python.vscode-python-envs',
    'ms-toolsai.jupyter',
    'ms-toolsai.jupyter-keymap',
    'ms-toolsai.jupyter-renderers',
    'ms-toolsai.vscode-jupyter-cell-tags',
    'ms-toolsai.vscode-jupyter-slideshow'
];
const FORBIDDEN_PLUGIN_PREFIXES = ['ms-python.', 'ms-toolsai.'];

const PLUGIN_INVENTORY_MANIFEST = '.nuke-plugins.json';
const LEGACY_PLUGIN_PROFILE_MANIFEST = '.nuke-plugin-profile.json';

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
 * @param {unknown} id
 * @returns {boolean}
 */
function isForbiddenPluginId(id) {
    const normalized = normalizeId(/** @type {string} */ (id));
    return Boolean(normalized) && FORBIDDEN_PLUGIN_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

/**
 * Command a user should run to refresh the pinned plugin tree.
 *
 * @returns {string}
 */
function downloadPluginsCommand() {
    return 'yarn download:plugins';
}

/**
 * Read and validate the root package.json pinned plugin plan.
 *
 * @param {string} rootPackagePath
 * @returns {{ rootPackagePath: string; plugins: Record<string, string>; excludeIds: string[]; requiredIds: string[] }}
 */
function resolvePluginPlanFromRootPackage(rootPackagePath) {
    const resolved = path.resolve(rootPackagePath);
    /** @type {any} */
    let rootPackage;
    try {
        rootPackage = JSON.parse(fs.readFileSync(resolved, 'utf-8'));
    } catch (error) {
        throw new Error(`Could not read root package.json at ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!rootPackage || typeof rootPackage !== 'object' || Array.isArray(rootPackage)) {
        throw new Error(`Invalid root package.json at ${resolved}: expected a JSON object.`);
    }
    const pinned = rootPackage.theiaPlugins;
    if (!pinned || typeof pinned !== 'object' || Array.isArray(pinned) || Object.keys(pinned).length === 0) {
        throw new Error(`package.json at ${resolved} has no pinned theiaPlugins manifest`);
    }
    /** @type {Record<string, string>} */
    const plugins = {};
    const seen = new Map();
    for (const [rawId, rawUrl] of Object.entries(pinned)) {
        const id = String(rawId).trim();
        if (!id) {
            throw new Error(`Plugin manifest at ${resolved} contains an empty plugin id.`);
        }
        const normalized = normalizeId(id);
        if (isForbiddenPluginId(id)) {
            throw new Error(`package.json at ${resolved} must not pin retired Microsoft provider "${id}".`);
        }
        if (seen.has(normalized)) {
            throw new Error(`package.json at ${resolved} pins duplicate plugin id "${id}" (also "${seen.get(normalized)}").`);
        }
        seen.set(normalized, id);
        if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
            throw new Error(`Plugin "${id}" has no pinned download URL in ${resolved}`);
        }
        plugins[id] = rawUrl.trim();
    }
    const rawExcludeIds = rootPackage.theiaPluginsExcludeIds === undefined ? [] : rootPackage.theiaPluginsExcludeIds;
    if (!Array.isArray(rawExcludeIds) || rawExcludeIds.some((/** @type {unknown} */ entry) => typeof entry !== 'string' || !entry.trim())) {
        throw new Error(`Invalid package.json theiaPluginsExcludeIds at ${resolved}: expected an array of plugin ids.`);
    }
    /** @type {string[]} */
    const excludeIds = [];
    const excludedKeys = new Set();
    for (const entry of [...rawExcludeIds, ...FORBIDDEN_PLUGIN_IDS]) {
        const id = /** @type {string} */ (entry).trim();
        const key = normalizeId(id);
        if (excludedKeys.has(key)) {
            continue;
        }
        excludedKeys.add(key);
        excludeIds.push(id);
    }
    const requiredNormalized = new Set(REQUIRED_PLUGINS.map(normalizeId));
    for (const excluded of excludeIds) {
        if (requiredNormalized.has(normalizeId(excluded))) {
            throw new Error(`package.json theiaPluginsExcludeIds at ${resolved} must not exclude required built-in plugin "${excluded}".`);
        }
    }
    return {
        rootPackagePath: resolved,
        plugins,
        excludeIds,
        requiredIds: [...REQUIRED_PLUGINS]
    };
}

const resolvePluginPlan = resolvePluginPlanFromRootPackage;

/**
 * Derive a plugin ID only from manifests that look like VS Code/Theia
 * extensions. Unrelated private projects may live under `plugins/` beside a
 * package.json and notes; they must never be treated as deployable plugins,
 * staged, or pruned as stale providers.
 *
 * @param {Record<string, unknown> | undefined} pjson
 * @returns {string | undefined}
 */
function packageId(pjson) {
    if (!pjson || typeof pjson !== 'object' || Array.isArray(pjson)) {
        return undefined;
    }
    const publisher = typeof pjson.publisher === 'string' ? pjson.publisher.trim() : '';
    const name = typeof pjson.name === 'string' ? pjson.name.trim() : '';
    if (!name) {
        return undefined;
    }
    const engines = pjson.engines;
    const hasVscodeEngine =
        Boolean(engines) &&
        typeof engines === 'object' &&
        !Array.isArray(engines) &&
        typeof (/** @type {Record<string, unknown>} */ (engines).vscode) === 'string' &&
        String(/** @type {Record<string, unknown>} */ (engines).vscode).trim().length > 0;
    const hasContributes = pjson.contributes !== undefined;
    const hasExtensionFields =
        Array.isArray(pjson.extensionPack) ||
        Array.isArray(pjson.extensionDependencies) ||
        Array.isArray(pjson.activationEvents) ||
        pjson.extensionKind !== undefined;
    const hasPluginMarker = Boolean(publisher) || hasVscodeEngine || hasContributes || hasExtensionFields;
    if (pjson.private === true && !hasVscodeEngine && !hasContributes && !hasExtensionFields) {
        return undefined;
    }
    if (!hasPluginMarker && !(name.includes('.') && pjson.private !== true)) {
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
 * @param {Map<string, any> | Record<string, any>} manifestsById
 * @returns {Map<string, any>}
 */
function normalizeManifestMap(manifestsById) {
    /** @type {Map<string, any>} */
    const normalized = new Map();
    if (!manifestsById) {
        return normalized;
    }
    const entries = typeof manifestsById.entries === 'function' ? [...manifestsById.entries()] : Object.entries(manifestsById);
    for (const [id, pjson] of entries) {
        const key = normalizeId(id);
        if (key && !normalized.has(key)) {
            normalized.set(key, pjson);
        }
    }
    return normalized;
}

/**
 * Derive the allowed deployed plugin inventory from the pinned root plugins,
 * required built-in IDs and their declared extension-pack/dependency closure.
 * Plugins in a source/deployed tree outside this closure are rejected instead
 * of being copied or trusted.
 *
 * @param {{ plugins: Record<string, string>; requiredIds: string[]; excludeIds?: string[] }} plan
 * @param {Map<string, any> | Record<string, any>} manifestsById
 * @returns {Set<string>}
 */
function computePinnedPluginInventory(plan, manifestsById) {
    const excluded = new Set((plan.excludeIds || []).map(normalizeId));
    const manifests = normalizeManifestMap(manifestsById);
    const allowed = new Set();
    const queue = [...Object.keys(plan.plugins || {}), ...(plan.requiredIds || [])].map(normalizeId);
    while (queue.length > 0) {
        const id = queue.shift();
        if (!id || allowed.has(id) || excluded.has(id) || isForbiddenPluginId(id)) {
            continue;
        }
        allowed.add(id);
        const pjson = manifests.get(id);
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
 * Validate deployed plugin records (pure data, no filesystem access).
 *
 * @param {Array<{ id: string; version?: string; packageJson?: any; files?: Set<string> | string[] }>} plugins
 * @param {Iterable<string>} [allowedPluginIds] Optional pinned inventory; when omitted only required/entrypoint checks run.
 * @param {Iterable<string>} [excludedPluginIds] IDs intentionally absent from the inventory (missing dependencies stay warnings only for these).
 */
function validateDeployedPlugins(plugins, allowedPluginIds, excludedPluginIds) {
    const allowedInventory = allowedPluginIds ? new Set([...allowedPluginIds].map(normalizeId)) : undefined;
    const excluded = new Set([...(excludedPluginIds || [])].map(normalizeId));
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
        if (isForbiddenPluginId(id)) {
            errors.push(
                `forbidden retired Microsoft provider "${id}" is deployed in the plugin inventory. ` +
                    `Remove it and run "${downloadPluginsCommand()}".`
            );
        } else if (allowedInventory && !allowedInventory.has(id)) {
            errors.push(
                `plugin "${id}" is deployed outside the pinned plugin inventory. ` +
                    `Remove stale or unpinned plugin directories and run "${downloadPluginsCommand()}".`
            );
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
            errors.push(
                `required plugin "${required}" is missing. Run "${downloadPluginsCommand()}" to refresh the pinned Open VSX plugin tree.`
            );
        }
    }
    for (const [id, plugin] of pluginById) {
        for (const dependency of declaredDependencies(plugin.packageJson)) {
            const normalizedDependency = normalizeId(dependency);
            if (isForbiddenPluginId(normalizedDependency)) {
                errors.push(`plugin "${id}" references a forbidden retired Microsoft provider: ${dependency}`);
            } else if (!installed.has(normalizedDependency)) {
                if (excluded.has(normalizedDependency)) {
                    warnings.push(`plugin "${id}" declares missing excluded dependency ${dependency}`);
                } else {
                    errors.push(
                        `plugin "${id}" declares missing non-excluded dependency ${dependency}. ` +
                            `Run "${downloadPluginsCommand()}" to restore the complete pinned plugin inventory.`
                    );
                }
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
 * plugin content cannot be skipped or followed.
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
 * Read and validate a deployed plugin directory. When a root package path is
 * supplied, deployed plugins outside the pinned inventory are rejected as well.
 *
 * @param {string} dir
 * @param {string} [rootPackagePath]
 * @param {Iterable<string>} [excludedPluginIds] Excluded IDs when no root package is available (for packaged runtime manifests).
 */
function verifyPluginDirectory(dir, rootPackagePath, excludedPluginIds) {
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
        const pluginId = packageId(pjson);
        if (!pluginId) {
            // Unrelated project directories (e.g. package.json plus notes)
            // beside the plugin tree are not deployable plugins.
            continue;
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
            id: pluginId,
            version: typeof pjson.version === 'string' ? pjson.version : undefined,
            packageJson: pjson,
            files
        });
    }
    let allowedIds;
    let excludedIds = excludedPluginIds;
    if (rootPackagePath) {
        const plan = resolvePluginPlanFromRootPackage(rootPackagePath);
        const manifestsById = new Map();
        for (const plugin of plugins) {
            const id = normalizeId(plugin.id);
            if (!manifestsById.has(id)) {
                manifestsById.set(id, plugin.packageJson);
            }
        }
        allowedIds = computePinnedPluginInventory(plan, manifestsById);
        excludedIds = plan.excludeIds;
    }
    return validateDeployedPlugins(plugins, allowedIds, excludedIds);
}

/**
 * Resolve a path while following existing symlinks in its parent chain.
 *
 * @param {string} target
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

/**
 * Stage a build-owned plugin directory from an already downloaded plugin tree.
 * Never mutates the source tree or user plugin dirs.
 *
 * @param {string} rootPackagePath
 * @param {string} sourceDir
 * @param {string} outDir
 */
function stagePluginDirectory(rootPackagePath, sourceDir, outDir) {
    const plan = resolvePluginPlanFromRootPackage(rootPackagePath);
    /** @type {import('fs').Stats} */
    let sourceStats;
    try {
        sourceStats = fs.lstatSync(path.resolve(sourceDir));
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            throw new Error(`Downloaded plugin directory does not exist: ${sourceDir}`);
        }
        throw error;
    }
    if (sourceStats.isSymbolicLink()) {
        throw new Error(`Refusing to stage symlinked plugin directory: ${sourceDir}`);
    }
    if (!sourceStats.isDirectory()) {
        throw new Error(`Downloaded plugin path is not a directory: ${sourceDir}`);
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
        if (entries.length > 0 && !entries.includes(PLUGIN_INVENTORY_MANIFEST)) {
            throw new Error(`Refusing to stage plugins into non-empty directory without a plugin inventory manifest: ${parsedOut}`);
        }
    }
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
        const pluginId = packageId(pjson);
        if (!pluginId) {
            continue;
        }
        sourcePlugins.push({
            entryName: entry.name,
            sourceRoot,
            pjson,
            id: normalizeId(pluginId)
        });
    }
    const manifestsById = new Map();
    for (const plugin of sourcePlugins) {
        if (!manifestsById.has(plugin.id)) {
            manifestsById.set(plugin.id, plugin.pjson);
        }
    }
    const allowedIds = computePinnedPluginInventory(plan, manifestsById);
    fs.rmSync(parsedOut, { recursive: true, force: true });
    fs.mkdirSync(parsedOut, { recursive: true });
    try {
        const stagedIds = [];
        for (const plugin of sourcePlugins) {
            const { entryName, sourceRoot, pjson, id } = plugin;
            if (isForbiddenPluginId(id)) {
                // Retired Microsoft providers are never staged, even when a
                // stale shared download still contains their directories.
                continue;
            }
            const forbiddenRefs = declaredDependencies(pjson).filter((dependency) => isForbiddenPluginId(dependency));
            if (forbiddenRefs.length > 0) {
                throw new Error(
                    `Plugin "${id}" references a forbidden retired Microsoft provider: ${forbiddenRefs.join(', ')}. ` +
                        `Remove the stale extension-pack cache and run "${downloadPluginsCommand()}".`
                );
            }
            if (!allowedIds.has(id)) {
                throw new Error(
                    `Unexpected plugin "${id}" is outside the pinned plugin inventory. ` +
                        `Remove stale or unpinned plugin directories and run "${downloadPluginsCommand()}".`
                );
            }
            fs.cpSync(sourceRoot, path.join(parsedOut, entryName), { recursive: true });
            stagedIds.push(id);
        }
        const verification = verifyPluginDirectory(parsedOut, rootPackagePath);
        if (!verification.valid) {
            throw new Error(
                `Plugin staging failed verification:\n${verification.errors.join('\n')}\n` +
                    `Run "${downloadPluginsCommand()}" to refresh the pinned Open VSX plugin tree.`
            );
        }
        const manifest = {
            schema: 1,
            plugins: stagedIds.sort(),
            excludeIds: plan.excludeIds,
            warnings: verification.warnings,
            requiredIds: plan.requiredIds
        };
        fs.writeFileSync(path.join(parsedOut, PLUGIN_INVENTORY_MANIFEST), JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
        return manifest;
    } catch (error) {
        // Never leave a half-staged directory behind (and never a success
        // manifest) when staging or verification fails closed.
        fs.rmSync(parsedOut, { recursive: true, force: true });
        throw error;
    }
}

/**
 * Read and validate a staged/packaged `.nuke-plugins.json` manifest.
 *
 * @param {string} dir
 */
function readPluginInventoryManifest(dir) {
    const manifestPath = path.join(dir, PLUGIN_INVENTORY_MANIFEST);
    if (!fs.existsSync(manifestPath)) {
        throw new Error(`Plugin inventory manifest is missing at ${manifestPath}. Stage or package a verified plugin directory first.`);
    }
    /** @type {any} */
    let parsed;
    try {
        parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch (error) {
        throw new Error(`Invalid plugin inventory manifest at ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`Invalid plugin inventory manifest at ${manifestPath}.`);
    }
    if (parsed.schema !== 1) {
        throw new Error(`Unsupported plugin inventory manifest schema "${String(parsed.schema)}" at ${manifestPath}.`);
    }
    if (!Array.isArray(parsed.plugins) || parsed.plugins.some((/** @type {unknown} */ entry) => typeof entry !== 'string')) {
        throw new Error(`Plugin inventory manifest has an invalid plugin list at ${manifestPath}.`);
    }
    if (
        parsed.excludeIds !== undefined &&
        (!Array.isArray(parsed.excludeIds) ||
            parsed.excludeIds.some((/** @type {unknown} */ entry) => typeof entry !== 'string' || !entry.trim()))
    ) {
        throw new Error(`Plugin inventory manifest has an invalid excludeIds list at ${manifestPath}.`);
    }
    return parsed;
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
        throw new Error(`Extension-set manifest is missing at ${resolved}. Rebuild the application bundle before launching or packaging.`);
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
 * Validate the version 1 extension-set manifest generated by
 * scripts/with-extension-set.js.
 *
 * @param {string | { version?: unknown; included?: unknown; excluded?: unknown }} manifestOrPath
 * @returns {{ manifest: any; included: string[]; excluded: string[] }}
 */
function validateExtensionSet(manifestOrPath) {
    const manifest =
        typeof manifestOrPath === 'string'
            ? readExtensionSetManifest(manifestOrPath)
            : normalizeExtensionSetManifest(manifestOrPath, 'extension-set manifest');
    return { manifest, included: manifest.included, excluded: manifest.excluded };
}

/**
 * Validate a deployed runtime plugin directory and its `.nuke-plugins.json`
 * manifest against the optional root package and extension-set manifest.
 *
 * @param {string} dir
 * @param {{ rootPackagePath?: string; extensionSetPath?: string }} [options]
 */
function checkRuntimePlugins(dir, options = {}) {
    const manifest = readPluginInventoryManifest(dir);
    const excludedIds = options.rootPackagePath ? undefined : manifest.excludeIds;
    const verification = verifyPluginDirectory(dir, options.rootPackagePath, excludedIds);
    if (!verification.valid) {
        throw new Error(`Deployed plugin inventory failed verification in ${dir}:\n${verification.errors.join('\n')}`);
    }
    const installed = [...verification.installedIds].map(normalizeId).sort();
    const listed = manifest.plugins.map((/** @type {string} */ id) => normalizeId(id)).sort();
    if (JSON.stringify(listed) !== JSON.stringify(installed)) {
        throw new Error(
            `Plugin inventory manifest plugin list does not match the deployed plugins in ${dir}: ` +
                `manifest [${listed.join(', ')}] vs deployed [${installed.join(', ')}].`
        );
    }
    let extensionSet;
    if (options.extensionSetPath) {
        extensionSet = validateExtensionSet(options.extensionSetPath);
    }
    return { manifest, installedIds: installed, warnings: verification.warnings, extensionSet };
}

/**
 * Resolve the pinned download plan from root package.json.
 *
 * @param {{ rootPackagePath?: string; repoRoot?: string }} [options]
 */
function resolveDownloadPlan(options = {}) {
    const rootPackagePath = options.rootPackagePath || path.resolve(__dirname, '..', 'package.json');
    const plan = resolvePluginPlanFromRootPackage(rootPackagePath);
    const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
    const repoRoot = options.repoRoot || path.dirname(rootPackagePath);
    const theiaPluginsDir = rootPackage.theiaPluginsDir || 'plugins';
    const pluginsDir = path.resolve(repoRoot, theiaPluginsDir);
    return {
        rootPackagePath: plan.rootPackagePath,
        pluginsDir,
        theiaPluginsDir,
        plugins: plan.plugins,
        excludeIds: plan.excludeIds,
        requiredIds: plan.requiredIds
    };
}

/**
 * @param {string[]} args
 * @param {Set<string>} allowed
 */
function parseCliFlags(args, allowed) {
    /** @type {Record<string, string>} */
    const values = {};
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (!arg.startsWith('--')) {
            throw new Error(`Unknown argument "${arg}"`);
        }
        let name = arg;
        /** @type {string | undefined} */
        let inlineValue;
        const equalsIndex = arg.indexOf('=');
        if (equalsIndex >= 0) {
            name = arg.slice(0, equalsIndex);
            inlineValue = arg.slice(equalsIndex + 1);
        }
        if (!allowed.has(name)) {
            throw new Error(`Unknown argument "${arg}"`);
        }
        if (inlineValue !== undefined) {
            if (!inlineValue) {
                throw new Error(`Missing value for ${name}`);
            }
            values[name] = inlineValue;
            continue;
        }
        const value = args[index + 1];
        if (!value || value.startsWith('--')) {
            throw new Error(`Missing value for ${name}`);
        }
        values[name] = value;
        index += 1;
    }
    return values;
}

function main() {
    const args = process.argv.slice(2);
    const command = args[0];
    if (!command || command === '--help' || command === '-h') {
        console.log(
            'Usage: node scripts/plugin-inventory.js <list|plan|verify|stage|check-runtime> [--dir <dir>] [--source <dir>] [--out <dir>] [--extension-set <path>]'
        );
        return;
    }
    if (!['list', 'plan', 'verify', 'stage', 'check-runtime'].includes(command)) {
        throw new Error(`Unknown command "${command}"`);
    }
    if (command === 'list') {
        parseCliFlags(args.slice(1), new Set());
        for (const id of REQUIRED_PLUGINS) {
            console.log(id);
        }
        return;
    }
    const repoRoot = path.resolve(__dirname, '..');
    const rootPackagePath = path.join(repoRoot, 'package.json');
    const plan = resolvePluginPlanFromRootPackage(rootPackagePath);
    const rootPackage = JSON.parse(fs.readFileSync(rootPackagePath, 'utf-8'));
    const sharedPluginsDir = path.resolve(repoRoot, rootPackage.theiaPluginsDir || 'plugins');

    if (command === 'plan') {
        parseCliFlags(args.slice(1), new Set());
        console.log(JSON.stringify(plan, null, 2));
        return;
    }
    if (command === 'verify') {
        const flags = parseCliFlags(args.slice(1), new Set(['--dir']));
        const dir = flags['--dir'] ? path.resolve(flags['--dir']) : sharedPluginsDir;
        const result = verifyPluginDirectory(dir, rootPackagePath);
        if (!result.valid) {
            console.error(result.errors.join('\n'));
            process.exitCode = 1;
            return;
        }
        for (const warning of result.warnings) {
            console.warn(`[plugin-inventory] warning: ${warning}`);
        }
        console.log(`[plugin-inventory] ${result.installedIds.length} plugins verified in ${dir}`);
        return;
    }
    if (command === 'stage') {
        const flags = parseCliFlags(args.slice(1), new Set(['--source', '--out']));
        const source = flags['--source'] ? path.resolve(flags['--source']) : sharedPluginsDir;
        const out = flags['--out'] ? path.resolve(flags['--out']) : path.resolve(repoRoot, '.plugins-staged');
        const manifest = stagePluginDirectory(rootPackagePath, source, out);
        for (const warning of manifest.warnings) {
            console.warn(`[plugin-inventory] warning: ${warning}`);
        }
        console.log(`[plugin-inventory] staged ${manifest.plugins.length} plugins into ${out}`);
        return;
    }
    if (command === 'check-runtime') {
        const flags = parseCliFlags(args.slice(1), new Set(['--dir', '--extension-set']));
        const dir = flags['--dir'] ? path.resolve(flags['--dir']) : sharedPluginsDir;
        const extensionSetPath = flags['--extension-set'] ? path.resolve(flags['--extension-set']) : undefined;
        const result = checkRuntimePlugins(dir, { rootPackagePath, extensionSetPath });
        for (const warning of result.warnings) {
            console.warn(`[plugin-inventory] warning: ${warning}`);
        }
        console.log(`[plugin-inventory] verified ${result.installedIds.length} deployed plugins in ${dir}`);
        if (result.extensionSet) {
            console.log(`[plugin-inventory] extension set verified (${result.extensionSet.included.length} included)`);
        }
        return;
    }
    throw new Error(`Unknown command "${command}"`);
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`[plugin-inventory] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = {
    REQUIRED_PLUGINS,
    REQUIRED_EXTENSIONS,
    FORBIDDEN_PLUGIN_IDS,
    FORBIDDEN_PLUGIN_PREFIXES,
    PLUGIN_INVENTORY_MANIFEST,
    LEGACY_PLUGIN_PROFILE_MANIFEST,
    normalizeId,
    isForbiddenPluginId,
    packageId,
    downloadPluginsCommand,
    resolvePluginPlanFromRootPackage,
    resolvePluginPlan,
    computePinnedPluginInventory,
    validateDeployedPlugins,
    verifyPluginDirectory,
    stagePluginDirectory,
    readPluginInventoryManifest,
    readExtensionSetManifest,
    validateExtensionSet,
    checkRuntimePlugins,
    resolveDownloadPlan
};
