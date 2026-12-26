const path = require('path');
const { configureElectronPluginEnvironment } = require('./electron-plugin-runtime');

try {
    configureElectronPluginEnvironment({
        isPackaged: __dirname.includes('.asar'),
        resourcesPath: process.resourcesPath,
        env: process.env,
        argv: process.argv,
        bundledPluginsDir: path.resolve(__dirname, '..', 'plugins'),
        devPluginsDir: path.resolve(__dirname, '..', '..', '..', 'plugins')
    });
} catch (error) {
    console.error(`[NukeIDE] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}

// Handover to the bundled backend electron main.
require('../lib/backend/electron-main.js');
