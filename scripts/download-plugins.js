// @ts-check
/**
 * Profile-aware Open VSX plugin download wrapper.
 *
 * The legacy/bridge/native-with-python compatibility providers come from the
 * pinned compatibility manifest, never from Theia's floating extensionPack
 * resolution. An unset download plan defaults to `native` and downloads only
 * the built-in Theia pack and icon theme (including the built-in .ipynb
 * serializer, notebook renderers and Python grammar). Explicit legacy
 * compatibility downloads fetch all pinned Microsoft providers for rollback
 * with `NUKE_PLUGIN_PROFILE=legacy yarn download:plugins` or `--profile legacy`;
 * bridge/native-with-python fetch their pinned provider suite, and minimal
 * downloads only the built-ins.
 *
 * The wrapper writes a temporary package.json for Theia's downloader with the
 * resolved manifest and explicit exclusions, runs it in an isolated sibling
 * directory seeded from the current plugin tree, verifies the complete selected
 * profile inventory, and only then atomically installs the verified tree over
 * the shared `plugins/` directory. A failed download or verification removes
 * the isolated directory and leaves the existing shared tree untouched.
 * Obsolete build-owned Microsoft provider directories are omitted during the
 * isolated seed based on their actual manifest identity, never by directory
 * name prefix alone.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
    REQUIRED_PLUGINS,
    checkExistingCompatibilityPluginVersions,
    downloadPluginsCommand,
    loadCompatibilityPluginManifest,
    resolveDownloadPlan,
    verifyDownloadedCompatibilityPlugins,
    verifyPluginDirectory
} = require('./plugin-profiles.js');

const repoRoot = path.resolve(__dirname, '..');
const REQUIRED_PLUGIN_IDS = new Set(REQUIRED_PLUGINS.map(normalizePluginId));

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
    /** @type {{ profile?: string; plan: boolean; help: boolean }} */
    const args = { plan: false, help: false };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--plan') {
            args.plan = true;
        } else if (arg === '--help' || arg === '-h') {
            args.help = true;
        } else if (arg === '--profile') {
            const value = argv[index + 1];
            if (!value) {
                throw new Error('Missing value for --profile');
            }
            args.profile = value;
            index += 1;
        } else if (arg.startsWith('--profile=')) {
            args.profile = arg.slice('--profile='.length);
        } else {
            throw new Error(`Unknown argument "${arg}"`);
        }
    }
    return args;
}

/**
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 */
function buildDownloadPackage(plan) {
    return {
        private: true,
        theiaPluginsDir: plan.pluginsDir,
        theiaPlugins: plan.plugins,
        theiaPluginsExcludeIds: plan.excludeIds
    };
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizePluginId(value) {
    return String(value || '')
        .trim()
        .toLowerCase();
}

/**
 * @param {Record<string, unknown> | undefined} pjson
 * @returns {string | undefined}
 */
function pluginManifestId(pjson) {
    if (!pjson || typeof pjson !== 'object' || Array.isArray(pjson)) {
        return undefined;
    }
    const publisher = typeof pjson.publisher === 'string' ? pjson.publisher.trim() : '';
    const name = typeof pjson.name === 'string' ? pjson.name.trim() : '';
    if (!name) {
        return undefined;
    }
    if (!publisher && name.includes('.')) {
        return name;
    }
    return publisher ? `${publisher}.${name}` : name;
}

/**
 * Read the actual plugin identity from a flat (`package.json`) or unpacked
 * VSIX (`extension/package.json`) manifest without following symlinks.
 *
 * @param {string} pluginDir
 * @returns {string | undefined}
 */
function readPluginManifestIdentity(pluginDir) {
    const flatManifest = path.join(pluginDir, 'package.json');
    const extensionDir = path.join(pluginDir, 'extension');
    const nestedManifest = path.join(extensionDir, 'package.json');
    const manifests = [
        { parent: pluginDir, file: flatManifest },
        { parent: extensionDir, file: nestedManifest }
    ];
    for (const { parent, file } of manifests) {
        try {
            if (!fs.lstatSync(parent).isDirectory() || !fs.lstatSync(file).isFile()) {
                continue;
            }
        } catch {
            continue;
        }
        try {
            const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
            const id = pluginManifestId(parsed);
            if (id) {
                return id;
            }
        } catch {
            return undefined;
        }
    }
    return undefined;
}

/**
 * lstat a path, returning undefined only when the entry does not exist.
 *
 * @param {string} target
 * @returns {import('fs').Stats | undefined}
 */
function lstatIfExists(target) {
    try {
        return fs.lstatSync(target);
    } catch (error) {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
            return undefined;
        }
        throw error;
    }
}

/**
 * Refuse symlinked or non-directory plugin roots before any read, write,
 * rename or recursive delete touches them. Iterative traversal inside the tree
 * then relies on lstat/readdir dirents that do not follow child symlinks.
 *
 * @param {string} pluginsDir
 * @param {string} [action]
 * @returns {{ path: string; exists: boolean }}
 */
function assertSafePluginDestination(pluginsDir, action = 'use') {
    if (typeof pluginsDir !== 'string' || !pluginsDir.trim()) {
        throw new Error('Plugin directory path is missing.');
    }
    const resolved = path.resolve(pluginsDir);
    const stats = lstatIfExists(resolved);
    if (!stats) {
        return { path: resolved, exists: false };
    }
    if (stats.isSymbolicLink()) {
        throw new Error(
            `Refusing to ${action} symlinked plugin directory: ${resolved}. ` +
                'Replace the symlink with a regular plugin directory inside the checkout, then rerun "yarn download:plugins".'
        );
    }
    if (!stats.isDirectory()) {
        throw new Error(`Refusing to ${action} non-directory plugin path: ${resolved}. Remove it, then rerun "yarn download:plugins".`);
    }
    return { path: resolved, exists: true };
}

/**
 * Build cleanup ownership rules for one plan: only pinned compatibility
 * providers can be build-owned, and only when the selected profile forbids
 * them. Required built-ins are never owned by compatibility cleanup.
 *
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 * @param {ReturnType<typeof loadCompatibilityPluginManifest>} [compatibilityManifest]
 */
function createPluginOwnershipContext(plan, compatibilityManifest = loadCompatibilityPluginManifest()) {
    const forbiddenIds = new Set(
        Array.from(plan.forbiddenIds || [])
            .map(normalizePluginId)
            .filter(Boolean)
    );
    const forbiddenPrefixes = Array.from(plan.forbiddenPrefixes || [])
        .map(normalizePluginId)
        .filter(Boolean);
    const pinnedIds = new Set(
        Object.keys(compatibilityManifest.plugins || {})
            .map(normalizePluginId)
            .filter(Boolean)
    );
    const isForbidden = (/** @type {string} */ id) => {
        const normalized = normalizePluginId(id);
        return (
            normalized.length > 0 &&
            !REQUIRED_PLUGIN_IDS.has(normalized) &&
            (forbiddenIds.has(normalized) || forbiddenPrefixes.some((prefix) => normalized.startsWith(prefix)))
        );
    };
    return { forbiddenIds, forbiddenPrefixes, pinnedIds, isForbidden };
}

/**
 * Decide whether one plugin-tree entry is a confirmed build-owned provider for
 * the plan. Directories require their actual manifest identity to be a pinned
 * compatibility provider that the plan forbids. Symlink entries are never
 * followed: only an exact pinned forbidden directory name is confirmed, so
 * unrelated or malformed entries stay behind for fail-closed verification.
 *
 * @param {import('fs').Dirent} entry
 * @param {string} fullPath
 * @param {ReturnType<typeof createPluginOwnershipContext>} ownership
 * @returns {boolean}
 */
function isConfirmedForbiddenProvider(entry, fullPath, ownership) {
    const normalizedName = normalizePluginId(entry.name);
    if (!normalizedName || REQUIRED_PLUGIN_IDS.has(normalizedName)) {
        return false;
    }
    if (entry.isSymbolicLink()) {
        return ownership.pinnedIds.has(normalizedName) && ownership.isForbidden(normalizedName);
    }
    if (!entry.isDirectory()) {
        return false;
    }
    const manifestId = normalizePluginId(readPluginManifestIdentity(fullPath));
    if (!manifestId || REQUIRED_PLUGIN_IDS.has(manifestId)) {
        return false;
    }
    return ownership.pinnedIds.has(manifestId) && ownership.isForbidden(manifestId);
}

/**
 * Remove obsolete forbidden plugin directories from a plugin tree for the
 * selected profile. Only confirmed build-owned providers are removed: the
 * actual manifest identity must be a pinned compatibility provider ID that the
 * plan forbids. Manifestless or unrelated entries (such as `ms-python.notes`)
 * and required built-ins are preserved, symlink entries are never followed,
 * and symlinks are unlinked only when their own name is an exact pinned
 * forbidden provider ID. Refuses symlinked or non-directory plugin roots.
 *
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 * @param {{ log?: (message: string) => void; compatibilityManifest?: ReturnType<typeof loadCompatibilityPluginManifest> }} [options]
 * @returns {string[]} removed directory names
 */
function pruneForbiddenPluginDirectories(plan, options = {}) {
    if (!plan.pluginsDir) {
        return [];
    }
    const pluginsDir = path.resolve(plan.pluginsDir);
    const destination = assertSafePluginDestination(pluginsDir, 'prune');
    if (!destination.exists) {
        return [];
    }
    const ownership = createPluginOwnershipContext(plan, options.compatibilityManifest);
    if (ownership.forbiddenIds.size === 0 && ownership.forbiddenPrefixes.length === 0) {
        return [];
    }
    const entries = fs.readdirSync(pluginsDir, { withFileTypes: true });
    const removed = [];
    for (const entry of entries) {
        const fullPath = path.join(pluginsDir, entry.name);
        if (!isConfirmedForbiddenProvider(entry, fullPath, ownership)) {
            continue;
        }
        if (entry.isSymbolicLink()) {
            fs.unlinkSync(fullPath);
        } else {
            fs.rmSync(fullPath, { recursive: true, force: true });
        }
        removed.push(entry.name);
    }
    removed.sort();
    if (removed.length > 0) {
        const log = options.log || ((message) => console.log(message));
        log(
            `[download-plugins] profile "${plan.profile}" pruned ${removed.length} obsolete plugin ` +
                `director${removed.length === 1 ? 'y' : 'ies'} from ${pluginsDir}: ${removed.join(', ')}`
        );
    }
    return removed;
}

/**
 * Copy the current shared plugin tree into an isolated download directory
 * without following symlinks, omitting confirmed build-owned forbidden
 * providers and any stale profile marker.
 *
 * @param {string} sourceDir
 * @param {string} workDir
 * @param {ReturnType<typeof createPluginOwnershipContext>} ownership
 */
function seedIsolatedPluginDirectory(sourceDir, workDir, ownership) {
    for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
        if (entry.name === '.nuke-plugin-profile.json') {
            continue;
        }
        const sourcePath = path.join(sourceDir, entry.name);
        if (isConfirmedForbiddenProvider(entry, sourcePath, ownership)) {
            continue;
        }
        fs.cpSync(sourcePath, path.join(workDir, entry.name), {
            recursive: true,
            dereference: false,
            verbatimSymlinks: true
        });
    }
}

/**
 * Run Theia's downloader from a temporary package directory so the resolved
 * profile manifest is the sole input. Kept injectable for tests without
 * touching the network.
 *
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 * @param {{ repoRoot?: string; run?: (options: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) => number | null }} [options]
 */
function runDownload(plan, options = {}) {
    assertSafePluginDestination(plan.pluginsDir, 'download into');
    const root = options.repoRoot || repoRoot;
    const theiaBin = path.resolve(root, 'node_modules', '@theia', 'cli', 'bin', 'theia.js');
    const customRunner = options.run;
    if (!customRunner && !fs.existsSync(theiaBin)) {
        throw new Error(`Theia CLI is missing at ${theiaBin}. Run "yarn install" first.`);
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-plugins-'));
    try {
        fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify(buildDownloadPackage(plan), null, 2) + '\n', 'utf-8');
        fs.mkdirSync(plan.pluginsDir, { recursive: true });
        assertSafePluginDestination(plan.pluginsDir, 'download into');
        const env = { ...process.env };
        delete env.NUKE_PLUGIN_PROFILE;
        const runner =
            customRunner ||
            ((/** @type {{ command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }} */ runOptions) => {
                const result = spawnSync(runOptions.command, runOptions.args, {
                    cwd: runOptions.cwd,
                    env: runOptions.env,
                    stdio: 'inherit'
                });
                if (result.error) {
                    throw result.error;
                }
                return result.status;
            });
        return runner({
            command: process.execPath,
            args: [theiaBin, 'download:plugins', '--rate-limit=15', '--parallel=false'],
            cwd: tempDir,
            env
        });
    } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
    }
}

/**
 * Atomically swap a verified isolated directory into the shared plugin path.
 * The existing tree is moved to a sibling backup first and restored if the
 * replacement rename fails; the backup is removed only after a successful swap.
 *
 * @param {string} target
 * @param {string} workDir
 * @param {string} profile
 */
function installVerifiedPluginDirectory(target, workDir, profile) {
    const destination = assertSafePluginDestination(target, 'install into');
    if (!destination.exists) {
        fs.renameSync(workDir, destination.path);
        return;
    }
    const parent = path.dirname(destination.path);
    const backup = fs.mkdtempSync(path.join(parent, `.plugins-previous-${profile}-`));
    fs.rmdirSync(backup);
    fs.renameSync(destination.path, backup);
    try {
        fs.renameSync(workDir, destination.path);
    } catch (error) {
        try {
            fs.renameSync(backup, destination.path);
        } catch (restoreError) {
            throw new Error(
                `Failed to install verified plugins into ${destination.path} and restore the previous tree from ${backup}: ` +
                    `${error instanceof Error ? error.message : String(error)}; restore failed: ` +
                    `${restoreError instanceof Error ? restoreError.message : String(restoreError)}`
            );
        }
        throw error;
    }
    fs.rmSync(backup, { recursive: true, force: true });
}

/**
 * Download, verify and atomically install the selected profile's plugin tree.
 * Theia runs inside an isolated sibling directory seeded from the current
 * shared tree; the shared tree is only replaced after the complete selected
 * profile inventory verifies. Any failure removes the isolated directory and
 * leaves the existing shared plugin tree untouched.
 *
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 * @param {{
 *   repoRoot?: string;
 *   run?: (options: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) => number | null;
 *   log?: (message: string) => void;
 *   compatibilityManifest?: ReturnType<typeof loadCompatibilityPluginManifest>;
 * }} [options]
 */
function downloadPlugins(plan, options = {}) {
    const log = options.log || ((message) => console.log(message));
    const destination = assertSafePluginDestination(plan.pluginsDir, 'download into');
    checkExistingCompatibilityPluginVersions(plan);
    const ownership = createPluginOwnershipContext(plan, options.compatibilityManifest);

    const parent = path.dirname(destination.path);
    fs.mkdirSync(parent, { recursive: true });
    const workDir = fs.mkdtempSync(path.join(parent, `.plugins-download-${plan.profile}-`));
    let workDirActive = true;
    try {
        if (destination.exists) {
            seedIsolatedPluginDirectory(destination.path, workDir, ownership);
        }
        const workPlan = { ...plan, pluginsDir: workDir };
        const status = runDownload(workPlan, { repoRoot: options.repoRoot, run: options.run });
        if (status !== 0) {
            throw new Error(
                `Theia plugin download failed with exit code ${String(status)} for profile "${plan.profile}". ` +
                    `Check network access to open-vsx.org and rerun "${downloadPluginsCommand(plan.profile)}".`
            );
        }
        let verification;
        try {
            verification = verifyPluginDirectory(plan.profile, workDir, plan.rootPackagePath);
        } catch (error) {
            throw new Error(
                `Plugin download for profile "${plan.profile}" failed verification:\n` +
                    `${error instanceof Error ? error.message : String(error)}`
            );
        }
        if (!verification.valid) {
            throw new Error(
                `Plugin download for profile "${plan.profile}" failed verification:\n${verification.errors.join('\n')}\n` +
                    `Run "${downloadPluginsCommand(plan.profile)}" to refresh the pinned Open VSX plugin tree for profile "${plan.profile}".`
            );
        }
        let verified;
        try {
            verified = verifyDownloadedCompatibilityPlugins(workPlan);
        } catch (error) {
            throw new Error(
                `Plugin download for profile "${plan.profile}" failed verification:\n` +
                    `${error instanceof Error ? error.message : String(error)}`
            );
        }
        assertSafePluginDestination(plan.pluginsDir, 'install into');
        installVerifiedPluginDirectory(plan.pluginsDir, workDir, plan.profile);
        workDirActive = false;
        log(
            `[download-plugins] profile "${plan.profile}" verified ` +
                `${verified.length > 0 ? `${verified.length} pinned compatibility providers: ${verified.join(', ')}` : 'no Microsoft compatibility providers required'}`
        );
        log(`[download-plugins] profile "${plan.profile}" installed verified plugins into ${path.resolve(plan.pluginsDir)}`);
        return {
            profile: plan.profile,
            installedDir: path.resolve(plan.pluginsDir),
            verifiedProviders: verified,
            installedIds: verification.installedIds
        };
    } finally {
        if (workDirActive) {
            fs.rmSync(workDir, { recursive: true, force: true });
        }
    }
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log('Usage: node scripts/download-plugins.js [--profile <legacy|bridge|native|native-with-python|minimal>] [--plan]');
        console.log('  Default profile: native (built-in Theia pack + icon theme only; includes the .ipynb serializer,');
        console.log('  notebook renderers and Python grammar).');
        console.log('  Explicit legacy compatibility download: NUKE_PLUGIN_PROFILE=legacy yarn download:plugins (or --profile legacy).');
        return;
    }
    const plan = resolveDownloadPlan({
        profileName: args.profile ?? process.env.NUKE_PLUGIN_PROFILE,
        repoRoot,
        rootPackagePath: path.join(repoRoot, 'package.json')
    });
    if (args.plan) {
        console.log(JSON.stringify(plan, null, 2));
        return;
    }
    console.log(
        `[download-plugins] profile "${plan.profile}": fetching ${Object.keys(plan.plugins).length} pinned top-level plugins into ${plan.pluginsDir}`
    );
    downloadPlugins(plan, { repoRoot });
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`[download-plugins] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = {
    parseArgs,
    buildDownloadPackage,
    resolveDownloadPlan,
    runDownload,
    downloadPlugins,
    assertSafePluginDestination,
    pruneForbiddenPluginDirectories,
    main
};
