// @ts-check
/**
 * Open VSX plugin download wrapper.
 *
 * Downloads and verifies the pinned built-in Theia extension pack and icon
 * theme (including the built-in .ipynb serializer, notebook renderers and
 * Python grammar). The wrapper writes a temporary package.json for Theia's
 * downloader with the pinned manifest, runs it in an isolated sibling
 * directory seeded from the current plugin tree, verifies the complete
 * inventory before touching the shared `plugins/` directory, and only then
 * atomically installs the verified tree. A failed download or verification
 * removes the isolated directory and leaves the existing shared tree
 * untouched. Confirmed retired Microsoft provider directories are omitted
 * during the isolated seed; unrelated entries (including private project
 * directories that happen to contain a package.json) and manifestless entries
 * are preserved.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
    LEGACY_PLUGIN_PROFILE_MANIFEST,
    PLUGIN_INVENTORY_MANIFEST,
    downloadPluginsCommand,
    isForbiddenPluginId,
    packageId,
    resolveDownloadPlan,
    verifyPluginDirectory
} = require('./plugin-inventory.js');

const repoRoot = path.resolve(__dirname, '..');

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
    /** @type {{ plan: boolean; help: boolean }} */
    const args = { plan: false, help: false };
    for (let index = 0; index < argv.length; index += 1) {
        const arg = argv[index];
        if (arg === '--plan') {
            args.plan = true;
        } else if (arg === '--help' || arg === '-h') {
            args.help = true;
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
 * Read the actual plugin manifest from a flat (`package.json`) or unpacked
 * VSIX (`extension/package.json`) layout without following symlinks.
 * Non-plugin private projects with a package.json are ignored.
 *
 * @param {string} pluginDir
 * @returns {{ id: string; pjson: any } | undefined}
 */
function readPluginManifest(pluginDir) {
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
            const id = packageId(parsed);
            if (id) {
                return { id, pjson: parsed };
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
 * Copy the current shared plugin tree into an isolated download directory
 * without following symlinks. Only confirmed retired Microsoft provider
 * directories and stale build-owned marker files are omitted; every other
 * entry, including private projects that happen to contain a package.json, is
 * preserved verbatim.
 *
 * @param {string} sourceDir
 * @param {string} workDir
 * @returns {string[]} omitted retired provider directory names
 */
function seedIsolatedPluginDirectory(sourceDir, workDir) {
    const entries = fs.readdirSync(sourceDir, { withFileTypes: true });
    const omitted = [];
    for (const entry of entries) {
        if (entry.isSymbolicLink()) {
            throw new Error(
                `Refusing to seed symlinked plugin content: ${path.join(sourceDir, entry.name)}. ` +
                    `Remove it and run "${downloadPluginsCommand()}".`
            );
        }
        if (entry.name === PLUGIN_INVENTORY_MANIFEST || entry.name === LEGACY_PLUGIN_PROFILE_MANIFEST) {
            continue;
        }
        const sourcePath = path.join(sourceDir, entry.name);
        if (entry.isDirectory()) {
            const identity = readPluginManifest(sourcePath);
            if (identity && isForbiddenPluginId(identity.id)) {
                omitted.push(entry.name);
                continue;
            }
        }
        fs.cpSync(sourcePath, path.join(workDir, entry.name), {
            recursive: true,
            dereference: false,
            verbatimSymlinks: true
        });
    }
    return omitted.sort();
}

/**
 * Run Theia's downloader from a temporary package directory so the pinned
 * root manifest is the sole input. Kept injectable for tests without touching
 * the network.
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
 */
function installVerifiedPluginDirectory(target, workDir) {
    const destination = assertSafePluginDestination(target, 'install into');
    if (!destination.exists) {
        fs.renameSync(workDir, destination.path);
        return;
    }
    const parent = path.dirname(destination.path);
    const backup = fs.mkdtempSync(path.join(parent, '.plugins-previous-'));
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
 * Download, verify and atomically install the pinned plugin tree. Theia runs
 * inside an isolated sibling directory seeded from the current shared tree;
 * the shared tree is only replaced after the complete pinned inventory
 * verifies. Any failure removes the isolated directory and leaves the existing
 * shared plugin tree untouched.
 *
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 * @param {{
 *   repoRoot?: string;
 *   run?: (options: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) => number | null;
 *   log?: (message: string) => void;
 * }} [options]
 */
function downloadPlugins(plan, options = {}) {
    const log = options.log || ((message) => console.log(message));
    const destination = assertSafePluginDestination(plan.pluginsDir, 'download into');
    const parent = path.dirname(destination.path);
    fs.mkdirSync(parent, { recursive: true });
    const workDir = fs.mkdtempSync(path.join(parent, '.plugins-download-'));
    let workDirActive = true;
    try {
        if (destination.exists) {
            const omitted = seedIsolatedPluginDirectory(destination.path, workDir);
            if (omitted.length > 0) {
                log(
                    `[download-plugins] omitted ${omitted.length} retired Microsoft provider ` +
                        `director${omitted.length === 1 ? 'y' : 'ies'} from the isolated seed: ${omitted.join(', ')}`
                );
            }
        }
        const workPlan = { ...plan, pluginsDir: workDir };
        const status = runDownload(workPlan, { repoRoot: options.repoRoot, run: options.run });
        if (status !== 0) {
            throw new Error(
                `Theia plugin download failed with exit code ${String(status)}. ` +
                    `Check network access to open-vsx.org and rerun "${downloadPluginsCommand()}".`
            );
        }
        let verification;
        try {
            verification = verifyPluginDirectory(workDir, plan.rootPackagePath);
        } catch (error) {
            throw new Error(`Plugin download failed verification:\n${error instanceof Error ? error.message : String(error)}`);
        }
        if (!verification.valid) {
            throw new Error(
                `Plugin download failed verification:\n${verification.errors.join('\n')}\n` +
                    `Run "${downloadPluginsCommand()}" to refresh the pinned Open VSX plugin tree.`
            );
        }
        assertSafePluginDestination(plan.pluginsDir, 'install into');
        installVerifiedPluginDirectory(plan.pluginsDir, workDir);
        workDirActive = false;
        log(`[download-plugins] verified ${verification.installedIds.length} plugins: ${verification.installedIds.join(', ')}`);
        log(`[download-plugins] installed verified plugins into ${path.resolve(plan.pluginsDir)}`);
        return {
            installedDir: path.resolve(plan.pluginsDir),
            installedIds: verification.installedIds,
            warnings: verification.warnings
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
        console.log('Usage: node scripts/download-plugins.js [--plan]');
        console.log('  Downloads the pinned built-in Theia extension pack and icon theme only');
        console.log('  (includes the .ipynb serializer, notebook renderers and Python grammar).');
        return;
    }
    const plan = resolveDownloadPlan({
        repoRoot,
        rootPackagePath: path.join(repoRoot, 'package.json')
    });
    if (args.plan) {
        console.log(JSON.stringify(plan, null, 2));
        return;
    }
    console.log(`[download-plugins] fetching ${Object.keys(plan.plugins).length} pinned top-level plugins into ${plan.pluginsDir}`);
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
    main
};
