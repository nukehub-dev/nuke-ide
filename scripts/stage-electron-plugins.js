// @ts-check
/**
 * Stage a verified plugin profile for Electron packaging.
 *
 * Reads NUKE_PLUGIN_PROFILE (default native), stages `plugins/` into
 * `applications/electron/.plugins-profile` through `plugin-profiles.js`, and
 * checks the Electron extension-set manifest still includes the extensions the
 * profile requires. electron-builder copies the staged directory into
 * `resources/app/plugins`; `electron-main.js` then reads its manifest as the
 * authoritative runtime profile.
 */
const fs = require('fs');
const path = require('path');
const { downloadPluginsCommand, resolveProfileName, stagePluginDirectory, validateProfileExtensionSet } = require('./plugin-profiles.js');

const repoRoot = path.resolve(__dirname, '..');

function checkProfileExtensionCompatibility(profile, appDir) {
    const canonicalProfile = resolveProfileName(profile, { allowUnset: true });
    const manifestPath = path.join(appDir, 'lib', 'extension-set.json');
    if (!fs.existsSync(manifestPath)) {
        throw new Error(
            `Cannot verify Electron extension compatibility for profile "${canonicalProfile}": ${manifestPath} is missing. ` +
                'Rebuild the Electron app with build:electron(:prod) before packaging.'
        );
    }
    return validateProfileExtensionSet(canonicalProfile, manifestPath);
}

function main() {
    const rawProfile = process.env.NUKE_PLUGIN_PROFILE;
    const profile = resolveProfileName(rawProfile, { allowUnset: true });
    const appDir = path.join(repoRoot, 'applications', 'electron');
    const sourceDir = path.join(repoRoot, 'plugins');
    const outDir = path.join(appDir, '.plugins-profile');
    const rootPackagePath = path.join(repoRoot, 'package.json');
    checkProfileExtensionCompatibility(profile, appDir);
    if (!fs.existsSync(sourceDir)) {
        throw new Error(
            `Downloaded plugin directory does not exist: ${sourceDir}. Run "${downloadPluginsCommand(profile)}" before packaging.`
        );
    }
    const manifest = stagePluginDirectory(profile, rootPackagePath, sourceDir, outDir);
    console.log(`[stage-electron-plugins] staged ${manifest.plugins.length} plugins for profile "${manifest.profile}" into ${outDir}`);
}

if (require.main === module) {
    try {
        main();
    } catch (error) {
        console.error(`[stage-electron-plugins] ${error instanceof Error ? error.message : String(error)}`);
        process.exit(1);
    }
}

module.exports = { main, checkProfileExtensionCompatibility };
