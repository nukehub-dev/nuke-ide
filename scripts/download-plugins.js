// @ts-check
/**
 * Profile-aware Open VSX plugin download wrapper.
 *
 * The legacy/bridge/native-with-python compatibility providers come from the
 * pinned compatibility manifest, never from Theia's floating extensionPack
 * resolution. An unset download plan keeps the compatibility superset (legacy)
 * so the native default and explicit legacy compatibility route can launch
 * from one standard download; explicit native/minimal plans download only the
 * built-in Theia pack and icon theme. The wrapper writes a temporary
 * package.json for Theia's downloader with the resolved manifest and explicit
 * exclusions, fails hard on download errors, and verifies that pinned
 * compatibility plugins land at their exact versions.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const {
    checkExistingCompatibilityPluginVersions,
    resolveDownloadPlan,
    verifyDownloadedCompatibilityPlugins
} = require('./plugin-profiles.js');

const repoRoot = path.resolve(__dirname, '..');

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
 * Run Theia's downloader from a temporary package directory so the resolved
 * profile manifest is the sole input. Kept injectable for tests without
 * touching the network.
 *
 * @param {ReturnType<typeof resolveDownloadPlan>} plan
 * @param {{ repoRoot?: string; run?: (options: { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }) => number | null }} [options]
 */
function runDownload(plan, options = {}) {
    const root = options.repoRoot || repoRoot;
    const theiaBin = path.resolve(root, 'node_modules', '@theia', 'cli', 'bin', 'theia.js');
    if (!fs.existsSync(theiaBin)) {
        throw new Error(`Theia CLI is missing at ${theiaBin}. Run "yarn install" first.`);
    }
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nuke-download-plugins-'));
    try {
        fs.writeFileSync(path.join(tempDir, 'package.json'), JSON.stringify(buildDownloadPackage(plan), null, 2) + '\n', 'utf-8');
        fs.mkdirSync(plan.pluginsDir, { recursive: true });
        const env = { ...process.env };
        delete env.NUKE_PLUGIN_PROFILE;
        const runner =
            options.run ||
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

function main() {
    const args = parseArgs(process.argv.slice(2));
    if (args.help) {
        console.log('Usage: node scripts/download-plugins.js [--profile <legacy|bridge|native|native-with-python|minimal>] [--plan]');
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
    checkExistingCompatibilityPluginVersions(plan);
    const status = runDownload(plan, { repoRoot });
    if (status !== 0) {
        throw new Error(
            `Theia plugin download failed with exit code ${String(status)} for profile "${plan.profile}". ` +
                'Check network access to open-vsx.org and rerun "yarn download:plugins".'
        );
    }
    const verified = verifyDownloadedCompatibilityPlugins(plan);
    console.log(
        `[download-plugins] profile "${plan.profile}" verified ` +
            `${verified.length > 0 ? `${verified.length} pinned compatibility providers: ${verified.join(', ')}` : 'no Microsoft compatibility providers required'}`
    );
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`[download-plugins] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = { parseArgs, buildDownloadPackage, resolveDownloadPlan, runDownload, main };
