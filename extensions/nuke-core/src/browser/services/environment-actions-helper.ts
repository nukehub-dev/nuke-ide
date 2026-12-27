// *****************************************************************************
// Copyright (C) 2024 NukeHub and others.
//
// Redistribution and use in source and binary forms, with or without
// modification, are permitted provided that the following conditions are met:
//
// 1. Redistributions of source code must retain the above copyright notice,
//    this list of conditions and the following disclaimer.
//
// 2. Redistributions in binary form must reproduce the above copyright notice,
//    this list of conditions and the following disclaimer in the documentation
//    and/or other materials provided with the distribution.
//
// THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
// AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
// IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
// ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE
// LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR
// CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF
// SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS
// INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN
// CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE)
// ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
// POSSIBILITY OF SUCH DAMAGE.
// SPDX-License-Identifier: BSD-2-Clause
// *****************************************************************************

/**
 * Environment Actions Helper
 *
 * Shared action logic for environment management (terminal, install, copy path).
 * Used by both the status bar contribution and the command contribution.
 *
 * @module nuke-core/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { QuickPickService, QuickInputService } from '@theia/core/lib/browser/quick-input';
import { MessageService } from '@theia/core/lib/common/message-service';
import { OS } from '@theia/core/lib/common/os';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import URI from '@theia/core/lib/common/uri';
import { TerminalService } from '@theia/terminal/lib/browser/base/terminal-service';
import { TerminalWatcher } from '@theia/terminal/lib/common/terminal-watcher';
import { TerminalWidget } from '@theia/terminal/lib/browser/base/terminal-widget';
import { NukeCoreService } from './nuke-core-service';
import { formatEnvironmentDeletionInquiry, NukeEnvironmentDeletionRegistry } from './environment-deletion-registry';
import { NukeEnvironment, PackageDependency } from '../../common/nuke-core-protocol';

/**
 * Helper class that encapsulates user-facing environment actions.
 *
 * Bridges Theia UI services (quick-pick, messages, terminal) with
 * {@link NukeCoreService} to provide a consistent experience for:
 * - Opening environment-specific terminals
 * - Installing packages via pip/conda
 * - Updating environments from `environment.yml` or `requirements.txt`
 * - Ensuring required packages are present
 *
 * DI bindings:
 * - `TerminalService` – Theia terminal management
 * - `QuickPickService` / `QuickInputService` – user input
 * - `MessageService` – notifications
 * - `WorkspaceService` – workspace root resolution
 * - `FileService` – file existence checks
 * - `NukeCoreService` – core backend coordination
 *
 * @see {@link NukeCoreService}
 */
@injectable()
export class EnvironmentActionsHelper {
    @inject(TerminalService)
    protected readonly terminalService: TerminalService;

    @inject(TerminalWatcher)
    protected readonly terminalWatcher: TerminalWatcher;

    @inject(QuickPickService)
    protected readonly quickPick: QuickPickService;

    @inject(QuickInputService)
    protected readonly quickInput: QuickInputService;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(NukeEnvironmentDeletionRegistry)
    protected readonly deletionRegistry: NukeEnvironmentDeletionRegistry;

    /**
     * Show a quick-pick menu of actions for a given environment.
     *
     * Presents choices such as "Open Terminal", "Install Packages",
     * "Update from environment.yml", "Copy Python Path", and "Delete Environment".
     *
     * @param env - The environment to act upon.
     * @returns Resolves when the user dismisses the menu or an action completes.
     */
    async showEnvActions(env: NukeEnvironment): Promise<void> {
        const isConda = env.type === 'conda';
        const envFiles = await this.findWorkspaceEnvFiles();

        const actionItems = [
            { label: `🔄 Re-select ${env.name}`, value: 'switch' as const },
            ...(isConda ? [{ label: '🖥 Open Terminal (conda run)', value: 'terminal' as const }] : []),
            { label: '📦 Install Packages', value: 'install' as const },
            ...(isConda && envFiles.condaYml
                ? [{ label: `🔄 Update from ${envFiles.condaYml.path.base}`, value: 'update-conda-yml' as const }]
                : []),
            ...(envFiles.reqTxt ? [{ label: `🔄 Update from ${envFiles.reqTxt.path.base}`, value: 'update-req-txt' as const }] : []),
            { label: '📋 Copy Python Path', value: 'copy' as const },
            ...(env.isDeletable ? [{ label: '🗑️ Delete Environment', value: 'delete' as const }] : [])
        ];

        const action = await this.quickPick.show(actionItems, {
            placeholder: `Actions for ${env.name}`
        });

        if (!action || !('value' in action)) {
            return;
        }

        switch (action.value) {
            case 'switch':
                await this.nukeCore.switchToEnvironment(env);
                this.messageService.info(`Switched to ${env.name}`);
                break;
            case 'terminal':
                await this.openEnvTerminal(env);
                break;
            case 'install':
                await this.installPackageForEnv(env);
                break;
            case 'update-conda-yml':
                if (envFiles.condaYml) {
                    await this.updateFromCondaYml(env, envFiles.condaYml);
                }
                break;
            case 'update-req-txt':
                if (envFiles.reqTxt) {
                    await this.updateFromRequirementsTxt(env, envFiles.reqTxt);
                }
                break;
            case 'copy':
                await navigator.clipboard.writeText(env.pythonPath);
                this.messageService.info(`Copied: ${env.pythonPath}`);
                break;
            case 'delete':
                await this.deleteEnvironment(env);
                break;
        }
    }

    private async deleteEnvironment(env: NukeEnvironment): Promise<void> {
        try {
            const inquiry = await this.deletionRegistry.collectImpacts(env);
            if (inquiry.hasBlockingImpact) {
                const choice = await this.messageService.warn(formatEnvironmentDeletionInquiry(env, inquiry), 'Delete Anyway', 'Cancel');
                if (choice !== 'Delete Anyway') {
                    this.messageService.info('Deletion cancelled.');
                    return;
                }
            }
        } catch {
            this.messageService.error('Could not check active work before deleting the environment.');
            return;
        }

        // Type-to-confirm safety
        const confirmInput = await this.quickInput.input({
            prompt: `Type "${env.name}" to confirm deletion. This cannot be undone.`,
            placeHolder: env.name
        });

        if (confirmInput !== env.name) {
            this.messageService.info('Deletion cancelled.');
            return;
        }

        this.messageService.info(`Deleting ${env.name}...`);
        const result = await this.nukeCore.deleteEnvironment(env);

        if (result.success) {
            this.messageService.info(`Environment '${env.name}' deleted.`);
        } else {
            this.messageService.error(`Failed to delete '${env.name}': ${result.error}`);
        }
    }

    private async findWorkspaceEnvFiles(): Promise<{ condaYml?: URI; reqTxt?: URI }> {
        const result: { condaYml?: URI; reqTxt?: URI } = {};
        try {
            const roots = await this.workspaceService.roots;
            const workspaceUri = roots[0]?.resource;
            if (!workspaceUri) {
                return result;
            }

            const candidates = [
                { uri: workspaceUri.resolve('environment.yml'), type: 'condaYml' as const },
                { uri: workspaceUri.resolve('environment.yaml'), type: 'condaYml' as const },
                { uri: workspaceUri.resolve('requirements.txt'), type: 'reqTxt' as const }
            ];

            for (const c of candidates) {
                try {
                    const stat = await this.fileService.resolve(c.uri);
                    if (stat.isFile) {
                        if (c.type === 'condaYml' && !result.condaYml) {
                            result.condaYml = c.uri;
                        } else if (c.type === 'reqTxt' && !result.reqTxt) {
                            result.reqTxt = c.uri;
                        }
                    }
                } catch {
                    // file doesn't exist
                }
            }
        } catch {
            // ignore scan errors
        }
        return result;
    }

    private async updateFromCondaYml(env: NukeEnvironment, uri: URI): Promise<void> {
        try {
            if (!env.envPath) {
                this.messageService.warn('Cannot update: environment path is unknown.');
                return;
            }
            const success = await this.runCondaEnvFromFile(
                'update',
                uri.path.fsPath(),
                env.envPath,
                `Update ${env.name} from ${uri.path.base}`
            );
            if (success) {
                this.messageService.info(`Environment '${env.name}' updated successfully!`);
            } else {
                this.messageService.warn(`Update may have failed. Check the terminal for details.`);
            }
        } catch (error) {
            console.error('[NukeCore] Error updating from conda yml:', error);
            this.messageService.error(`Failed to update from ${uri.path.base}: ${error}`);
        }
    }

    private async updateFromRequirementsTxt(env: NukeEnvironment, uri: URI): Promise<void> {
        try {
            const success = await this.runPipInstallFromFile(env.pythonPath, uri.path.fsPath(), `Update ${env.name} from ${uri.path.base}`);
            if (success) {
                this.messageService.info(`Dependencies installed successfully into '${env.name}'!`);
            } else {
                this.messageService.warn(`Installation may have failed. Check the terminal for details.`);
            }
        } catch (error) {
            console.error('[NukeCore] Error updating from requirements.txt:', error);
            this.messageService.error(`Failed to update from ${uri.path.base}: ${error}`);
        }
    }

    /**
     * Run a conda/mamba env create/update from a YAML file in a live terminal.
     *
     * @param subCommand - Either `'create'` or `'update'`.
     * @param filePath - Absolute path to the `environment.yml` file.
     * @param prefix - Environment prefix path (e.g. `/home/user/miniconda3/envs/myenv`).
     * @param title - Terminal tab title.
     * @returns `true` when the terminal exits with code 0.
     */
    async runCondaEnvFromFile(subCommand: 'create' | 'update', filePath: string, prefix: string, title: string): Promise<boolean> {
        const condaCmd = await this.nukeCore.getCondaCommand();
        if (!condaCmd) {
            this.messageService.warn('No conda or mamba found.');
            return false;
        }

        const roots = await this.workspaceService.roots;
        const workspaceRoot = roots[0]?.resource?.path?.toString() || '';

        const args = ['env', subCommand, '-f', filePath, '--prefix', prefix, '-y'];
        const terminal = await this.terminalService.newTerminal({ title, cwd: workspaceRoot });
        await terminal.start();
        this.terminalService.open(terminal, { mode: 'reveal' });
        await terminal.executeCommand({ cwd: workspaceRoot, args: [condaCmd.cmd, ...args] });

        this.messageService.info(`${title} in terminal...`);
        await this.waitForTerminal(terminal);

        const status = terminal.exitStatus;
        if (status && status.code !== undefined) {
            return status.code === 0;
        }
        // No exit status recorded (user likely closed terminal manually) — assume OK
        return true;
    }

    /**
     * Run `pip install -r` from a requirements file in a live terminal.
     *
     * @param pythonPath - Absolute path to the Python executable.
     * @param filePath - Absolute path to `requirements.txt`.
     * @param title - Terminal tab title.
     * @returns `true` when the terminal exits with code 0.
     */
    async runPipInstallFromFile(pythonPath: string, filePath: string, title: string): Promise<boolean> {
        const roots = await this.workspaceService.roots;
        const workspaceRoot = roots[0]?.resource?.path?.toString() || '';

        const args = ['-m', 'pip', 'install', '-r', filePath];
        const terminal = await this.terminalService.newTerminal({ title, cwd: workspaceRoot });
        await terminal.start();
        this.terminalService.open(terminal, { mode: 'reveal' });
        await terminal.executeCommand({ cwd: workspaceRoot, args: [pythonPath, ...args] });

        this.messageService.info(`${title} in terminal...`);
        await this.waitForTerminal(terminal);

        const status = terminal.exitStatus;
        if (status && status.code !== undefined) {
            return status.code === 0;
        }
        // No exit status recorded (user likely closed terminal manually) — assume OK
        return true;
    }

    /** Run the approved installer as the terminal process so its exit triggers a readiness check.
     * An interactive shell stays open after executeCommand and never reports the installer's exit.
     */
    async runInstallerInTerminal(options: { title: string; cwd: string; args: string[] }): Promise<boolean> {
        const [executable, ...args] = options.args;
        if (!executable) return false;
        const terminal = await this.terminalService.newTerminal({
            title: options.title,
            cwd: options.cwd,
            shellPath: executable,
            shellArgs: args,
            isTransient: true
        });
        // The backend can report an exit before start() has returned the terminal id.
        const earlyExits = new Map<number, boolean>();
        let id: number | undefined;
        let settle!: (success: boolean) => void;
        const completion = new Promise<boolean>((resolve) => {
            settle = resolve;
        });
        const finish = (terminalId: number, success: boolean) => {
            if (id === undefined) earlyExits.set(terminalId, success);
            else if (id === terminalId) settle(success);
        };
        const exit = this.terminalWatcher.onTerminalExit((event) => finish(event.terminalId, event.code === 0));
        const error = this.terminalWatcher.onTerminalError((event) => finish(event.terminalId, false));
        const closed = terminal.onTerminalDidClose(() => settle(terminal.exitStatus?.code === 0));
        try {
            id = await terminal.start();
            const early = earlyExits.get(id);
            if (early !== undefined) return early;
            // A cached install can exit during xterm's first layout. Avoid flashing
            // a terminal or attaching its viewport to an already disposed process.
            const reveal = setTimeout(() => {
                if (!terminal.isDisposed && !terminal.exitStatus) {
                    void this.terminalService.open(terminal, { mode: 'reveal' }).catch(() => {
                        if (!terminal.isDisposed) terminal.dispose();
                        settle(false);
                    });
                }
            }, 400);
            try {
                return await completion;
            } finally {
                clearTimeout(reveal);
            }
        } catch (cause) {
            terminal.dispose();
            throw cause;
        } finally {
            exit.dispose();
            error.dispose();
            closed.dispose();
        }
    }

    /**
     * Run an arbitrary command in a live terminal.
     *
     * @param options - Command configuration.
     * @param options.title - Terminal tab title.
     * @param options.cwd - Working directory for the terminal.
     * @param options.args - Command and arguments to execute.
     * @returns `true` when the terminal exits with code 0.
     */
    async runCommandInTerminal(options: { title: string; cwd: string; args: string[] }): Promise<boolean> {
        const terminal = await this.terminalService.newTerminal({
            title: options.title,
            cwd: options.cwd
        });
        await terminal.start();
        this.terminalService.open(terminal, { mode: 'reveal' });
        await terminal.executeCommand({ cwd: options.cwd, args: options.args });

        await this.waitForTerminal(terminal);

        const status = terminal.exitStatus;
        if (status && status.code !== undefined) {
            return status.code === 0;
        }
        // No exit status recorded (user likely closed terminal manually) — assume OK
        return true;
    }

    /**
     * Open a terminal with the environment activated (conda/mamba run).
     *
     * @param env - The environment to activate in the new terminal.
     * @returns Resolves when the terminal has been opened.
     */
    async openEnvTerminal(env: NukeEnvironment): Promise<void> {
        try {
            const roots = await this.workspaceService.roots;
            const workspaceRoot = roots[0]?.resource?.path?.toString() || '';

            const terminal = await this.terminalService.newTerminal({
                title: `${env.name}`,
                cwd: workspaceRoot
            });
            await terminal.start();
            this.terminalService.open(terminal, { mode: 'reveal' });

            if (env.type === 'conda' && env.envPath) {
                const isWindows = OS.type() === OS.Type.Windows;
                const eol = isWindows ? '\r\n' : '\n';
                const shellCommand = isWindows ? 'cmd.exe /k' : '$SHELL';
                terminal.sendText(
                    `mamba run --prefix "${env.envPath}" ${shellCommand} || conda run --prefix "${env.envPath}" ${shellCommand}${eol}`
                );
            }
        } catch (error) {
            this.messageService.error(`Failed to open terminal: ${error}`);
        }
    }

    /**
     * Unified package install into the configured (or explicit) environment.
     *
     * Resolves workspace CWD, prepares the command, runs in a live terminal,
     * and returns success/failure. Extensions should prefer this over
     * calling `prepareInstallPackagesCommand` + `runCommandInTerminal` manually.
     *
     * @param options - Install options.
     * @param options.packages - Package names to install.
     * @param options.title - Optional terminal title; defaults to package list.
     * @param options.useConda - Use conda/mamba instead of pip.
     * @param options.channels - Extra conda channels.
     * @param options.extraIndexUrl - Extra pip index URL.
     * @param options.pythonPath - Override the target Python path.
     * @param options.cwd - Override the working directory.
     * @returns Result indicating success and a message.
     */
    async installPackages(options: {
        packages: string[];
        title?: string;
        useConda?: boolean;
        channels?: string[];
        extraIndexUrl?: string;
        pythonPath?: string;
        cwd?: string;
    }): Promise<{ success: boolean; message: string }> {
        const {
            packages,
            title = `Install: ${packages.join(', ')}`,
            useConda = false,
            channels,
            extraIndexUrl,
            pythonPath: explicitPythonPath,
            cwd: explicitCwd
        } = options;

        // Resolve CWD: explicit > workspace root > process.cwd()
        let cwd = explicitCwd;
        if (!cwd) {
            const roots = await this.workspaceService.roots;
            cwd = roots[0]?.resource?.path?.toString() || '';
        }

        // Resolve target python: explicit > configured env > fallback detected
        let pythonPath = explicitPythonPath;
        if (!pythonPath) {
            const config = await this.nukeCore.getConfig();
            const selectedEnv = await this.nukeCore.getSelectedEnvironment();
            if (
                selectedEnv &&
                ((config.condaEnv && selectedEnv.name === config.condaEnv) ||
                    (config.pythonPath && selectedEnv.pythonPath === config.pythonPath))
            ) {
                pythonPath = selectedEnv.pythonPath;
            } else if (config.pythonPath) {
                pythonPath = config.pythonPath;
            }
        }

        try {
            const cmdInfo = await this.nukeCore.prepareInstallPackagesCommand({
                packages,
                useConda,
                channels,
                extraIndexUrl,
                pythonPath,
                cwd
            });

            const success = await this.runCommandInTerminal({
                title,
                cwd: cmdInfo.cwd,
                args: this.parseCommandString(cmdInfo.command)
            });

            if (success) {
                return {
                    success: true,
                    message: `Installed ${packages.join(', ')} successfully`
                };
            }
            return {
                success: false,
                message: 'Installation failed or was cancelled. Check the terminal for details.'
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            return { success: false, message: msg };
        }
    }

    /**
     * Install packages in the specified environment via live terminal.
     *
     * Prompts the user for package names and package manager (pip vs conda),
     * then delegates to {@link installPackages}.
     *
     * @param env - The target environment.
     * @returns Resolves when installation finishes or is cancelled.
     */
    async installPackageForEnv(env: NukeEnvironment): Promise<void> {
        const packageName = await this.quickInput.input({
            prompt: `Install package(s) in ${env.name}`,
            placeHolder: 'e.g., numpy openmc'
        });

        if (!packageName || !packageName.trim()) {
            return;
        }

        const packages = packageName.trim().split(/\s+/);
        const managerItems = [
            { label: '📦 pip / uv', description: 'Install with pip', value: 'pip' as const },
            ...(env.type === 'conda'
                ? [{ label: '🐍 conda / mamba', description: 'Install with conda-forge', value: 'conda' as const }]
                : [])
        ];

        const manager = await this.quickPick.show(managerItems, {
            placeholder: 'Select package manager'
        });

        if (!manager || !('value' in manager)) {
            return;
        }

        const useConda = manager.value === 'conda';
        const result = await this.installPackages({
            packages,
            title: `Install in ${env.name}: ${packages.join(', ')}`,
            useConda,
            pythonPath: env.pythonPath
        });

        if (result.success) {
            this.messageService.info(`Installed in ${env.name}: ${packages.join(', ')}`);
        } else {
            this.messageService.warn(result.message);
        }
    }

    /**
     * Very simple parser: split on spaces, respecting double quotes.
     *
     * @param command - Raw command string.
     * @returns Array of parsed arguments.
     */
    parseCommandString(command: string): string[] {
        const args: string[] = [];
        let current = '';
        let inQuotes = false;

        for (let i = 0; i < command.length; i++) {
            const char = command[i];
            if (char === '"') {
                inQuotes = !inQuotes;
            } else if (char === ' ' && !inQuotes) {
                if (current) {
                    args.push(current);
                    current = '';
                }
            } else {
                current += char;
            }
        }
        if (current) {
            args.push(current);
        }
        return args;
    }

    /**
     * Check the configured environment for required packages.
     *
     * If packages are missing, show a notification asking the user
     * whether to install them into the configured environment via a live terminal.
     * Re-checks after installation to verify.
     *
     * Unlike `detectPythonWithRequirements()`, this checks ONLY the configured
     * environment and never falls back to a different one.
     *
     * @param options - Ensure options.
     * @param options.requiredPackages - Packages that must be present.
     * @param options.title - Optional notification/terminal title.
     * @returns Result indicating success, environment, and any remaining missing packages.
     */
    async ensurePackages(options: { requiredPackages: PackageDependency[]; title?: string }): Promise<{
        success: boolean;
        environment?: NukeEnvironment;
        command?: string;
        missingPackages?: string[];
        installed?: boolean;
    }> {
        const { requiredPackages, title = 'Install missing dependencies' } = options;

        // 1. Get the configured environment only (no fallback discovery)
        const env = await this.nukeCore.getSelectedEnvironment();
        if (!env) {
            return { success: false };
        }

        // 2. Check dependencies in the configured env only
        const check = await this.nukeCore.checkDependencies(requiredPackages, env.pythonPath);
        if (check.available) {
            return { success: true, environment: env, command: env.pythonPath };
        }

        const missing = check.missing ?? [];
        if (missing.length === 0) {
            // Version mismatches or other issues — can't auto-fix
            return { success: false, environment: env, missingPackages: [] };
        }

        const pkgList = missing.join(', ');

        // 3. Prompt user with a notification action
        const action = await this.messageService.warn(`Missing packages in ${env.name}: ${pkgList}`, 'Install');

        if (action !== 'Install') {
            return {
                success: false,
                environment: env,
                missingPackages: missing,
                installed: false
            };
        }

        // 4. Build the spec-aware install plan from the PackageDependency definitions
        //    (conda batch for condaOnly/condaSpec entries, then one pip group per
        //    index/args signature) instead of collapsing bare names into one command
        const missingDefs = requiredPackages.filter((p) => missing.includes(p.name));
        const commands = await this.nukeCore.prepareDependencyInstallCommands(missingDefs, env.pythonPath);

        if (commands.length === 0) {
            this.messageService.error(
                `Cannot auto-install: ${missingDefs.map((p) => p.name).join(', ')} (conda-only packages require a conda environment)`
            );
            return {
                success: false,
                environment: env,
                missingPackages: missing,
                installed: false
            };
        }

        // 5. Execute the plan groups sequentially in live terminals; stop on first failure
        for (const cmd of commands) {
            const success = await this.runCommandInTerminal({
                title: cmd.label || title,
                cwd: cmd.cwd,
                args: this.parseCommandString(cmd.command)
            });
            if (!success) {
                this.messageService.error('Installation failed or was cancelled. Check the terminal for details.');
                return {
                    success: false,
                    environment: env,
                    missingPackages: missing,
                    installed: false
                };
            }
        }

        // 6. Re-check the configured env to verify
        const retry = await this.nukeCore.checkDependencies(requiredPackages, env.pythonPath);
        if (retry.available) {
            this.messageService.info(`Environment ready: ${env.name}`);
        } else {
            this.messageService.warn('Packages were installed but are still reported as missing. Check the terminal for details.');
        }

        return {
            success: retry.available,
            environment: env,
            command: env.pythonPath,
            missingPackages: retry.missing,
            installed: true
        };
    }

    /**
     * Poll until the terminal process exits (or 10-minute timeout).
     *
     * @param terminal - The terminal widget to monitor.
     * @returns Resolves when the terminal exits or the timeout is reached.
     */
    async waitForTerminal(terminal: TerminalWidget): Promise<void> {
        return new Promise((resolve) => {
            const maxWait = 10 * 60 * 1000; // 10 minutes max
            const interval = 1000;
            let elapsed = 0;

            const check = setInterval(() => {
                elapsed += interval;
                const status = terminal.exitStatus;
                if (status || elapsed >= maxWait) {
                    clearInterval(check);
                    resolve();
                }
            }, interval);
        });
    }
}
