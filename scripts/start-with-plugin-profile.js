// @ts-check
/**
 * Start a Theia app with a verified plugin profile.
 *
 * Unset NUKE_PLUGIN_PROFILE resolves to the native default. The wrapper reuses
 * the shared `plugins` directory only when it already verifies for that
 * profile; otherwise it stages and verifies a fresh per-launch directory so a
 * second launch cannot erase an active tree, passes the normalized profile to
 * the backend and removes only its own staging directory on exit.
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
    normalizeProfileName,
    resolveProfileName,
    stagePluginDirectory,
    validateProfileExtensionSet,
    verifyPluginDirectory
} = require('./plugin-profiles.js');

const APP_NAMES = ['browser', 'electron'];

/**
 * Validate inputs and resolve profile/plugin source expectations without
 * deleting or spawning anything.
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
        throw new Error('Usage: node scripts/start-with-plugin-profile.js <browser|electron> [theia args...]');
    }
    if (!APP_NAMES.includes(appDirName)) {
        throw new Error(`Unknown application "${appDirName}". Known applications: ${APP_NAMES.join(', ')}`);
    }
    const appDir = path.resolve(repoRoot, 'applications', appDirName);
    if (!fs.existsSync(path.join(appDir, 'package.json'))) {
        throw new Error(`Application directory is missing a package.json: ${appDir}`);
    }
    const rawProfile = env.NUKE_PLUGIN_PROFILE;
    const explicitProfile = normalizeProfileName(rawProfile);
    const effectiveProfile = resolveProfileName(rawProfile, { allowUnset: true });
    if (passthroughArgs.some((arg) => arg === '--plugins' || String(arg).startsWith('--plugins='))) {
        throw new Error('Refusing duplicate plugin source: omit --plugins when using start-with-plugin-profile.js');
    }
    for (const key of ['THEIA_DEFAULT_PLUGINS', 'THEIA_PLUGINS']) {
        if (typeof env[key] === 'string' && env[key].trim()) {
            throw new Error(`Refusing conflicting plugin source from ${key}; unset it before starting a profile launch`);
        }
    }
    const sharedPluginsDir = path.resolve(repoRoot, 'plugins');
    if (!fs.existsSync(sharedPluginsDir) || !fs.statSync(sharedPluginsDir).isDirectory()) {
        throw new Error(`No downloaded plugins at ${sharedPluginsDir}. Run "yarn download:plugins" first.`);
    }
    const extensionSetPath = path.join(appDir, 'lib', 'extension-set.json');
    const extensionSet = validateProfileExtensionSet(effectiveProfile, extensionSetPath);
    return {
        appDir,
        profile: effectiveProfile,
        explicitProfile: explicitProfile || undefined,
        effectiveProfile,
        extensionSet,
        rawProfile,
        sharedPluginsDir,
        rootPackagePath: path.resolve(repoRoot, 'package.json')
    };
}

/**
 * Reuse the shared plugin tree when it already verifies for the effective
 * profile; otherwise stage a build-owned per-launch tree. The caller owns
 * cleanup of staged trees.
 *
 * @param {ReturnType<typeof resolveStartPlan>} plan
 * @param {string} repoRoot
 */
function stageLaunchPlugins(plan, repoRoot) {
    const profile = plan.profile || plan.effectiveProfile;
    const sharedVerification = verifyPluginDirectory(profile, plan.sharedPluginsDir, plan.rootPackagePath);
    if (sharedVerification.valid) {
        return { pluginsDir: plan.sharedPluginsDir, staged: false };
    }
    const stagingRoot = fs.mkdtempSync(path.join(repoRoot, `.plugins-run-${profile}-`));
    try {
        stagePluginDirectory(profile, plan.rootPackagePath, plan.sharedPluginsDir, stagingRoot);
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
    const childEnv = { ...process.env, NUKE_PLUGIN_PROFILE: plan.profile };
    const child = spawn(process.execPath, args, { cwd: plan.appDir, stdio: 'inherit', env: childEnv });
    const cleanup = () => {
        if (staged.staged) {
            try {
                fs.rmSync(staged.pluginsDir, { recursive: true, force: true });
            } catch {
                // Best-effort cleanup of our own staging directory.
            }
        }
    };
    const forward = (/** @type {NodeJS.Signals} */ signal) => child.kill(signal);
    process.on('SIGINT', () => forward('SIGINT'));
    process.on('SIGTERM', () => forward('SIGTERM'));
    child.on('error', (error) => {
        console.error(`[start-with-plugin-profile] failed to launch Theia: ${error.message}`);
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
        console.error(`[start-with-plugin-profile] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = { APP_NAMES, resolveStartPlan, stageLaunchPlugins };
