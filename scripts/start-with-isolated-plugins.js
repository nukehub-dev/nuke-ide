// @ts-check
/**
 * Start a Theia app with an isolated per-launch plugin directory.
 *
 * Launch always stages and verifies a fresh per-launch plugin directory from
 * the shared `plugins` download, so a subsequent download cannot remove or
 * replace plugins under an active IDE. The wrapper removes only its own
 * staging directory on exit or error.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { downloadPluginsCommand, stagePluginDirectory, validateExtensionSet } = require('./plugin-inventory.js');

const APP_NAMES = ['browser', 'electron'];

/**
 * Validate inputs and resolve launch inputs without deleting or spawning
 * anything.
 *
 * @param {{
 *   repoRoot: string;
 *   appDirName: string;
 *   passthroughArgs?: string[];
 *   env?: NodeJS.ProcessEnv;
 * }} options
 */
function resolveStartPlan(options) {
    const { repoRoot, appDirName, passthroughArgs = [], env = process.env } = options;
    if (!appDirName) {
        throw new Error('Usage: node scripts/start-with-isolated-plugins.js <browser|electron> [theia args...]');
    }
    if (!APP_NAMES.includes(appDirName)) {
        throw new Error(`Unknown application "${appDirName}". Known applications: ${APP_NAMES.join(', ')}`);
    }
    const appDir = path.resolve(repoRoot, 'applications', appDirName);
    if (!fs.existsSync(path.join(appDir, 'package.json'))) {
        throw new Error(`Application directory is missing a package.json: ${appDir}`);
    }
    if (passthroughArgs.some((arg) => arg === '--plugins' || String(arg).startsWith('--plugins='))) {
        throw new Error('Refusing duplicate plugin source: omit --plugins when using start-with-isolated-plugins.js');
    }
    for (const key of ['THEIA_DEFAULT_PLUGINS', 'THEIA_PLUGINS']) {
        if (typeof env[key] === 'string' && env[key].trim()) {
            throw new Error(`Refusing conflicting plugin source from ${key}; unset it before starting`);
        }
    }
    const sharedPluginsDir = path.resolve(repoRoot, 'plugins');
    if (!fs.existsSync(sharedPluginsDir) || !fs.statSync(sharedPluginsDir).isDirectory()) {
        throw new Error(`No downloaded plugins at ${sharedPluginsDir}. Run "${downloadPluginsCommand()}" first.`);
    }
    const extensionSetPath = path.join(appDir, 'lib', 'extension-set.json');
    const extensionSet = validateExtensionSet(extensionSetPath);
    return {
        appDir,
        extensionSet,
        sharedPluginsDir,
        rootPackagePath: path.resolve(repoRoot, 'package.json')
    };
}

/**
 * Always stage and verify a fresh per-launch plugin tree from the shared
 * downloaded tree, so launches never reference the mutable shared directory.
 * The caller owns cleanup of the staged tree.
 *
 * @param {ReturnType<typeof resolveStartPlan>} plan
 * @param {string} repoRoot
 */
function stageLaunchPlugins(plan, repoRoot) {
    const stagingRoot = fs.mkdtempSync(path.join(repoRoot, '.plugins-run-'));
    try {
        stagePluginDirectory(plan.rootPackagePath, plan.sharedPluginsDir, stagingRoot);
        return { pluginsDir: stagingRoot, staged: true };
    } catch (error) {
        fs.rmSync(stagingRoot, { recursive: true, force: true });
        throw error;
    }
}

function main() {
    const repoRoot = path.resolve(__dirname, '..');
    const appDirName = process.argv[2];
    const passthrough = process.argv.slice(3);
    const plan = resolveStartPlan({ repoRoot, appDirName, passthroughArgs: passthrough });
    const staged = stageLaunchPlugins(plan, repoRoot);
    const relativePlugins = path.relative(plan.appDir, staged.pluginsDir).split(path.sep).join('/');
    const theiaBin = path.resolve(repoRoot, 'node_modules', '@theia', 'cli', 'bin', 'theia.js');
    const args = [theiaBin, 'start', `--plugins=local-dir:${relativePlugins}`, ...passthrough];
    const cleanup = () => {
        if (staged.staged) {
            try {
                fs.rmSync(staged.pluginsDir, { recursive: true, force: true });
            } catch {
                // Best-effort cleanup of our own staging directory.
            }
        }
    };
    let child;
    try {
        child = spawn(process.execPath, args, { cwd: plan.appDir, stdio: 'inherit', env: { ...process.env } });
    } catch (error) {
        cleanup();
        throw error;
    }
    const forward = (/** @type {NodeJS.Signals} */ signal) => child.kill(signal);
    process.on('SIGINT', () => forward('SIGINT'));
    process.on('SIGTERM', () => forward('SIGTERM'));
    child.on('error', (error) => {
        console.error(`[start-with-isolated-plugins] failed to launch Theia: ${error.message}`);
        cleanup();
        process.exitCode = 1;
    });
    child.on('exit', (code, signal) => {
        cleanup();
        if (signal) {
            process.removeAllListeners('SIGINT');
            process.removeAllListeners('SIGTERM');
            process.kill(process.pid, signal);
            return;
        }
        process.exitCode = code === null ? 1 : code;
    });
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`[start-with-isolated-plugins] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = { APP_NAMES, resolveStartPlan, stageLaunchPlugins };
