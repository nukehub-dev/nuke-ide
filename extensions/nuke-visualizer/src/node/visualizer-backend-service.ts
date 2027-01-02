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

import { injectable, inject } from '@theia/core/shared/inversify';
import { BackendApplicationContribution } from '@theia/core/lib/node/backend-application';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runProbe } from 'nuke-core/lib/node/services/environment/utils/probe';
import {
    VisualizerBackendService,
    PythonConfig,
    EnvironmentInfo,
    VisualizerClient,
    DagmcModelInfo,
    ExodusSeries,
    FieldProbePoint,
    FieldProbeResult,
    FieldSeries,
    BASE_VISUALIZER_REQUIREMENTS,
    EXODUS_REQUIREMENTS,
    GMSH_REQUIREMENTS,
    STEP_REQUIREMENTS,
    WOUT_REQUIREMENTS,
    XDMF_REQUIREMENTS
} from '../common/base-visualizer-protocol';
import {
    WOUT_MAX_JSON_BYTES,
    WOUT_MAX_SOURCE_BYTES,
    WOUT_MAX_VTK_PATH_LENGTH,
    WOUT_MAX_VTP_BYTES,
    WoutSnapshot,
    parseWoutSnapshotJson
} from '../common/wout-protocol';
import { WOUT_FIELD_MAX_JSON_BYTES, WoutField, parseWoutFieldJson } from '../common/wout-field-protocol';
import { NukeCoreBackendService, NukeCoreBackendServiceInterface } from 'nuke-core/lib/common';
import { PythonCommandHelper } from './services/python-command-helper';

const WOUT_TIMEOUT_MS = 120_000;
const WOUT_MAX_BUFFER_BYTES = WOUT_MAX_JSON_BYTES + 4 * 1024 * 1024;
const WOUT_FIELD_MAX_BUFFER_BYTES = WOUT_FIELD_MAX_JSON_BYTES + 4 * 1024 * 1024;
const WOUT_ARTIFACT_NAME = /^wout_[0-9a-f]{64}\.vtp$/;
const WOUT_GEOMETRY_CONVERTER_VERSION = 'wout-v1';
const WOUT_ERROR_TEXT_LIMIT = 1000;
const WOUT_FALLBACK_TEXT_LIMIT = 300;

/**
 * Node.js backend implementation of the base visualizer RPC service.
 *
 * Runs headless `server.py` conversion/info commands (DAGMC/STEP to VTK,
 * DAGMC model info, Exodus and XDMF/VTKHDF/VTX series) and manages
 * visualization server lifecycle. All viewers render natively in the
 * frontend (three.js) — no trame/ParaView server is spawned here.
 *
 * @see src/common/base-visualizer-protocol.ts for the RPC interface
 * @see src/browser/visualizer-widget.tsx for the frontend consumer
 */
@injectable()
export class VisualizerBackendServiceImpl implements VisualizerBackendService, BackendApplicationContribution {
    private processes: Map<number, unknown> = new Map();
    private reservedPorts: Set<number> = new Set();
    private client: VisualizerClient | undefined;

    @inject(NukeCoreBackendService)
    protected readonly nukeCoreService: NukeCoreBackendServiceInterface;

    @inject(PythonCommandHelper)
    protected readonly pythonHelper: PythonCommandHelper;

    setClient(client: VisualizerClient): void {
        this.client = client;
    }

    /** Whether this backend still tracks a process on the given legacy port. */
    isVisualizerPort(port: number): boolean {
        return this.processes.has(port);
    }

    private log(message: string): void {
        console.log(`[VisualizerBackend] ${message}`);
        this.client?.log(message);
    }

    private errorLog(message: string): void {
        console.error(`[VisualizerBackend] ${message}`);
        this.client?.error(message);
    }

    /**
     * Read a user preference from Theia's settings file (~/.theia/settings.json).
     * Falls back to defaultValue if the file or preference is not found.
     */
    private getUserPreference<T>(name: string, defaultValue: T): T {
        try {
            const settingsPath = path.join(os.homedir(), '.theia', 'settings.json');
            if (!fs.existsSync(settingsPath)) {
                return defaultValue;
            }
            const content = fs.readFileSync(settingsPath, 'utf-8');
            const settings = JSON.parse(content);
            const value = settings[name];
            return value !== undefined ? value : defaultValue;
        } catch {
            return defaultValue;
        }
    }

    async onStop?(): Promise<void> {
        console.log('[VisualizerBackend] Shutting down, cleaning up all processes...');
        const ports = Array.from(this.processes.keys());
        for (const port of ports) {
            await this.stopServer(port);
        }
    }

    async stopServer(port: number): Promise<void> {
        if (this.processes.has(port)) {
            this.log(`Forgetting server on port ${port}`);
            this.processes.delete(port);
            this.reservedPorts.delete(port);
        }
    }

    private parseJsonFromMixedOutput(stdout: string): any {
        // Library code may print log lines before the JSON output.
        // Find the first line that starts with '{' and parse it as JSON.
        const lines = stdout.split('\n');
        const jsonLine = lines.find((l) => l.trimStart().startsWith('{'));
        if (!jsonLine) {
            throw new Error(`No JSON found in output: ${stdout.substring(0, 200)}`);
        }
        try {
            return JSON.parse(jsonLine);
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            throw new Error(`Failed to parse JSON: ${msg}. Output: ${stdout.substring(0, 500)}`);
        }
    }

    async convertDagmc(filePath: string, volumeId?: number): Promise<string> {
        this.log(`Starting DAGMC conversion: ${filePath}${volumeId !== undefined ? ` (volume ${volumeId})` : ''}`);

        const serverScript = this.pythonHelper.findScript('server.py');
        const pythonInfo = await this.pythonHelper.detectPythonForBaseVisualizer();
        this.log(`[Converter] Using Python: ${pythonInfo.command}`);

        const args = ['base.convert-dagmc', '--file', filePath];
        if (volumeId !== undefined) {
            args.push('--volume', String(volumeId));
        }

        this.log(`[Converter] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        // Compute proportional timeout for large files
        const baseTimeoutSec = this.getUserPreference('nukeVisualizer.serverTimeout', 30);
        const perMBSec = this.getUserPreference('nukeVisualizer.serverTimeoutPerMB', 0.5);
        const stats = fs.statSync(filePath);
        const fileSizeMB = stats.size / (1024 * 1024);
        const timeoutMs = Math.round(
            Math.max(baseTimeoutSec * 1000, Math.min(600000, baseTimeoutSec * 1000 + fileSizeMB * perMBSec * 1000))
        );
        this.log(
            `[Converter] Timeout: ${(timeoutMs / 1000).toFixed(1)}s (base=${baseTimeoutSec}s, perMB=${perMBSec}s, size=${fileSizeMB.toFixed(1)}MB)`
        );

        const execResult = await this.pythonHelper.executeScript(serverScript, args, { timeout: timeoutMs });
        if (execResult.status !== 0) {
            const errorOutput = (execResult.stdout || '') + (execResult.stderr || '');
            this.errorLog(`[Converter] FAILED with status ${execResult.status}. Output: ${errorOutput}`);
            throw new Error(errorOutput || `Conversion failed with status ${execResult.status}`);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as {
            vtk_path: string;
            from_cache: boolean;
            original_cells?: number;
            filtered_cells?: number;
            error?: string;
        };

        if (result.error) {
            this.errorLog(`[Converter] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        const vtkPath = result.vtk_path;
        if (vtkPath && fs.existsSync(vtkPath)) {
            this.log(`[Converter] Success: ${vtkPath}`);
            return vtkPath;
        }

        throw new Error(`Conversion completed but could not find output VTK file: ${vtkPath}`);
    }

    /**
     * Convert a DAGMC H5M file to a multiblock `.vtm` (one block per volume).
     * Mirrors {@link convertDagmc}: same python detection, proportional
     * timeout, and stdout-first JSON contract, but runs
     * `base.convert-dagmc-multiblock` and returns the manifest (`.vtm`) path.
     */
    async convertDagmcMultiblock(filePath: string): Promise<string> {
        this.log(`Starting DAGMC multiblock conversion: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');
        const pythonInfo = await this.pythonHelper.detectPythonForBaseVisualizer();
        this.log(`[Converter] Using Python: ${pythonInfo.command}`);

        // Always keep the graveyard block: the DAGMC Outline's Graveyard
        // toggle is the client-side switch (hidden by default), so stripping
        // the volume at conversion time would leave the toggle with nothing
        // to show for both on/off.
        const args = ['base.convert-dagmc-multiblock', '--file', filePath, '--include-graveyard'];

        this.log(`[Converter] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        // Compute proportional timeout for large files
        const baseTimeoutSec = this.getUserPreference('nukeVisualizer.serverTimeout', 30);
        const perMBSec = this.getUserPreference('nukeVisualizer.serverTimeoutPerMB', 0.5);
        const stats = fs.statSync(filePath);
        const fileSizeMB = stats.size / (1024 * 1024);
        const timeoutMs = Math.round(
            Math.max(baseTimeoutSec * 1000, Math.min(600000, baseTimeoutSec * 1000 + fileSizeMB * perMBSec * 1000))
        );
        this.log(
            `[Converter] Timeout: ${(timeoutMs / 1000).toFixed(1)}s (base=${baseTimeoutSec}s, perMB=${perMBSec}s, size=${fileSizeMB.toFixed(1)}MB)`
        );

        const execResult = await this.pythonHelper.executeScript(serverScript, args, { timeout: timeoutMs });
        if (execResult.status !== 0) {
            const errorOutput = (execResult.stdout || '') + (execResult.stderr || '');
            this.errorLog(`[Converter] FAILED with status ${execResult.status}. Output: ${errorOutput}`);
            throw new Error(errorOutput || `Multiblock conversion failed with status ${execResult.status}`);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as {
            vtm_path: string;
            from_cache: boolean;
            error?: string;
        };

        if (result.error) {
            this.errorLog(`[Converter] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        const vtmPath = result.vtm_path;
        if (vtmPath && fs.existsSync(vtmPath)) {
            this.log(`[Converter] Success: ${vtmPath}`);
            return vtmPath;
        }

        throw new Error(`Multiblock conversion completed but could not find output manifest: ${vtmPath}`);
    }

    async convertStep(filePath: string): Promise<string> {
        this.log(`Starting STEP conversion: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');

        // STEP conversion requires gmsh — detect Python with gmsh available
        const pythonInfo = await this.pythonHelper.detectPython(STEP_REQUIREMENTS);
        this.log(`[STEP Converter] Using Python: ${pythonInfo.command}`);

        const args = ['base.convert-step', '--file', filePath];

        this.log(`[STEP Converter] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        const execResult = await this.pythonHelper.executeScript(serverScript, args, { requirements: STEP_REQUIREMENTS });
        if (execResult.status !== 0) {
            const errorOutput = (execResult.stdout || '') + (execResult.stderr || '');
            this.errorLog(`[STEP Converter] FAILED with status ${execResult.status}. Output: ${errorOutput}`);
            throw new Error(errorOutput || `STEP conversion failed with status ${execResult.status}`);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as {
            vtk_path: string;
            from_cache: boolean;
            num_nodes?: number;
            num_elements?: number;
            error?: string;
        };

        if (result.error) {
            this.errorLog(`[STEP Converter] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        const vtkPath = result.vtk_path;
        if (vtkPath && fs.existsSync(vtkPath)) {
            this.log(`[STEP Converter] Success: ${vtkPath}`);
            return vtkPath;
        }

        throw new Error(`STEP conversion completed but could not find output VTK file: ${vtkPath}`);
    }

    /**
     * Convert a Gmsh `.msh` mesh to legacy ASCII VTK for the native viewer.
     * Mirrors {@link convertStep}: detect a Python with gmsh, run
     * `base.convert-gmsh`, and return the verified converted file path.
     */
    async convertGmsh(filePath: string): Promise<string> {
        this.log(`Starting Gmsh conversion: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');

        // Gmsh import needs gmsh only — detect Python with gmsh available
        const pythonInfo = await this.pythonHelper.detectPython(GMSH_REQUIREMENTS);
        this.log(`[Gmsh Converter] Using Python: ${pythonInfo.command}`);

        const args = ['base.convert-gmsh', '--file', filePath];

        this.log(`[Gmsh Converter] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        const execResult = await this.pythonHelper.executeScript(serverScript, args, { requirements: GMSH_REQUIREMENTS });
        if (execResult.status !== 0) {
            const errorOutput = (execResult.stdout || '') + (execResult.stderr || '');
            this.errorLog(`[Gmsh Converter] FAILED with status ${execResult.status}. Output: ${errorOutput}`);
            throw new Error(errorOutput || `Gmsh conversion failed with status ${execResult.status}`);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as {
            vtk_path: string;
            from_cache: boolean;
            num_nodes?: number;
            num_elements?: number;
            error?: string;
        };

        if (result.error) {
            this.errorLog(`[Gmsh Converter] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        const vtkPath = result.vtk_path;
        if (vtkPath && fs.existsSync(vtkPath)) {
            this.log(`[Gmsh Converter] Success: ${vtkPath}`);
            return vtkPath;
        }

        throw new Error(`Gmsh conversion completed but could not find output VTK file: ${vtkPath}`);
    }

    /**
     * Convert an XDMF/VTKHDF/VTX field export to legacy ASCII VTK for the
     * native viewer. Mirrors {@link convertGmsh}: detect a Python with the
     * XDMF requirements, run `base.convert-xdmf`, and return the verified
     * converted file path.
     */
    async convertXdmf(filePath: string): Promise<string> {
        this.log(`Starting XDMF conversion: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');

        // XDMF reads need meshio/h5py (or vtk for VTX) plus vtk for the write
        const pythonInfo = await this.pythonHelper.detectPython(XDMF_REQUIREMENTS);
        this.log(`[XDMF Converter] Using Python: ${pythonInfo.command}`);

        const args = ['base.convert-xdmf', '--file', filePath];

        this.log(`[XDMF Converter] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        const execResult = await this.pythonHelper.executeScript(serverScript, args, { requirements: XDMF_REQUIREMENTS });
        if (execResult.status !== 0) {
            const errorOutput = (execResult.stdout || '') + (execResult.stderr || '');
            this.errorLog(`[XDMF Converter] FAILED with status ${execResult.status}. Output: ${errorOutput}`);
            throw new Error(errorOutput || `XDMF conversion failed with status ${execResult.status}`);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as {
            vtk_path: string;
            from_cache: boolean;
            num_nodes?: number;
            num_elements?: number;
            error?: string;
        };

        if (result.error) {
            this.errorLog(`[XDMF Converter] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        const vtkPath = result.vtk_path;
        if (vtkPath && fs.existsSync(vtkPath)) {
            this.log(`[XDMF Converter] Success: ${vtkPath}`);
            return vtkPath;
        }

        throw new Error(`XDMF conversion completed but could not find output VTK file: ${vtkPath}`);
    }

    /**
     * Convert one symmetric VMEC equilibrium into the v1 snapshot plus its
     * validated backend-owned boundary VTP. Uses the dedicated WOUT
     * requirements (netCDF4/numpy/vtk) and validates every path, source
     * identity and artifact before publishing the decoded snapshot.
     */
    async loadWout(filePath: string): Promise<WoutSnapshot> {
        if (typeof filePath !== 'string' || filePath.length === 0) {
            throw new Error('WOUT input path must be a non-empty string');
        }
        if (filePath.length > WOUT_MAX_VTK_PATH_LENGTH) {
            throw new Error(`WOUT input path exceeds ${WOUT_MAX_VTK_PATH_LENGTH} characters`);
        }
        if (filePath.includes('\0')) {
            throw new Error('WOUT input path must not contain NUL bytes');
        }
        if (!path.isAbsolute(filePath)) {
            throw new Error('WOUT input path must be absolute');
        }
        const sourceStat = this.validateWoutSource(filePath);
        this.log(`Starting WOUT conversion: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');
        let pythonInfo: { command: string; warning?: string };
        try {
            pythonInfo = await this.pythonHelper.detectPython(WOUT_REQUIREMENTS);
        } catch (error) {
            const message = this.clipWoutMessage(error instanceof Error ? error.message : String(error));
            this.errorLog(`[WOUT] Python detection failed: ${message}`);
            throw new Error(message);
        }
        this.log(`[WOUT] Using Python: ${pythonInfo.command}`);

        const args = ['base.wout', '--file', filePath];
        this.log(`[WOUT] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        let execResult: { status: number | null; stdout: string; stderr: string };
        try {
            execResult = await this.pythonHelper.executeScript(serverScript, args, {
                requirements: WOUT_REQUIREMENTS,
                timeout: WOUT_TIMEOUT_MS,
                maxBuffer: WOUT_MAX_BUFFER_BYTES
            });
        } catch (error) {
            const message = this.clipWoutMessage(error instanceof Error ? error.message : String(error));
            const controlled = `WOUT conversion failed to start: ${message}`;
            this.errorLog(`[WOUT] FAILED: ${controlled}`);
            throw new Error(controlled);
        }

        const stdout = execResult.stdout ?? '';
        const stderr = execResult.stderr ?? '';
        if (execResult.status !== 0) {
            const message = this.woutErrorMessage(stdout, stderr, execResult.status);
            this.errorLog(`[WOUT] FAILED with status ${execResult.status}: ${message}`);
            throw new Error(message);
        }

        try {
            this.assertWoutSourceUnchanged(filePath, sourceStat);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.errorLog(`[WOUT] FAILED: ${message}`);
            throw new Error(message);
        }

        let snapshot: WoutSnapshot;
        try {
            snapshot = parseWoutSnapshotJson(stdout);
        } catch (error) {
            const detail = this.clipWoutMessage(error instanceof Error ? error.message : String(error));
            const message = `Invalid WOUT conversion output: ${detail}`;
            this.errorLog(`[WOUT] FAILED: ${message}`);
            throw new Error(message);
        }

        try {
            this.validateWoutArtifactPath(snapshot.vtkPath);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            const controlled = this.clipWoutMessage(message);
            this.errorLog(`[WOUT] FAILED: ${controlled}`);
            throw new Error(controlled);
        }

        this.log(`[WOUT] Success: ${snapshot.vtkPath}`);
        return snapshot;
    }

    /**
     * Evaluate bounded interior magnetic-field magnitudes for one symmetric
     * VMEC equilibrium. The original source is validated before and after the
     * command and the expected content-keyed geometry artifact basename is
     * checked by both this service and the Python reader against the source
     * digest. The response contains no paths or geometry cache references.
     */
    async loadWoutField(filePath: string, artifactBasename: string): Promise<WoutField> {
        if (typeof filePath !== 'string' || filePath.length === 0) {
            throw new Error('WOUT input path must be a non-empty string');
        }
        if (filePath.length > WOUT_MAX_VTK_PATH_LENGTH) {
            throw new Error(`WOUT input path exceeds ${WOUT_MAX_VTK_PATH_LENGTH} characters`);
        }
        if (filePath.includes('\0')) {
            throw new Error('WOUT input path must not contain NUL bytes');
        }
        if (!path.isAbsolute(filePath)) {
            throw new Error('WOUT input path must be absolute');
        }
        if (typeof artifactBasename !== 'string' || artifactBasename.length === 0) {
            throw new Error('Expected geometry artifact basename must be a non-empty string');
        }
        if (artifactBasename.length > 255 || artifactBasename.includes('\0')) {
            throw new Error('Expected geometry artifact basename is invalid');
        }
        if (artifactBasename !== path.basename(artifactBasename) || !WOUT_ARTIFACT_NAME.test(artifactBasename)) {
            throw new Error(`Expected geometry artifact basename is not a valid content-keyed artifact: ${artifactBasename}`);
        }
        const sourceStat = this.validateWoutSource(filePath);
        this.log(`[WOUT Field] Starting field evaluation: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');
        let pythonInfo: { command: string; warning?: string };
        try {
            pythonInfo = await this.pythonHelper.detectPython(WOUT_REQUIREMENTS);
        } catch (error) {
            const message = this.clipWoutMessage(error instanceof Error ? error.message : String(error));
            this.errorLog(`[WOUT Field] Python detection failed: ${message}`);
            throw new Error(message);
        }
        this.log(`[WOUT Field] Using Python: ${pythonInfo.command}`);

        const args = ['base.wout-field', '--file', filePath, '--artifact-basename', artifactBasename];
        this.log(`[WOUT Field] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        let execResult: { status: number | null; stdout: string; stderr: string };
        try {
            execResult = await this.pythonHelper.executeScript(serverScript, args, {
                requirements: WOUT_REQUIREMENTS,
                timeout: WOUT_TIMEOUT_MS,
                maxBuffer: WOUT_FIELD_MAX_BUFFER_BYTES
            });
        } catch (error) {
            const message = this.clipWoutMessage(error instanceof Error ? error.message : String(error));
            const controlled = `WOUT field evaluation failed to start: ${message}`;
            this.errorLog(`[WOUT Field] FAILED: ${controlled}`);
            throw new Error(controlled);
        }

        const stdout = execResult.stdout ?? '';
        const stderr = execResult.stderr ?? '';
        if (execResult.status !== 0) {
            const message = this.woutErrorMessage(stdout, stderr, execResult.status);
            this.errorLog(`[WOUT Field] FAILED with status ${execResult.status}: ${message}`);
            throw new Error(message);
        }

        try {
            this.assertWoutSourceUnchanged(filePath, sourceStat);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.errorLog(`[WOUT Field] FAILED: ${message}`);
            throw new Error(message);
        }

        let field: WoutField;
        try {
            field = parseWoutFieldJson(stdout);
        } catch (error) {
            const detail = this.clipWoutMessage(error instanceof Error ? error.message : String(error));
            const message = `Invalid WOUT field output: ${detail}`;
            this.errorLog(`[WOUT Field] FAILED: ${message}`);
            throw new Error(message);
        }

        // Independently bind the returned digest to the validated geometry
        // artifact basename and re-hash the original source before trusting it.
        const expectedKey = crypto.createHash('sha256').update(`${WOUT_GEOMETRY_CONVERTER_VERSION}\0${field.digest}`).digest('hex');
        const expectedArtifact = `wout_${expectedKey}.vtp`;
        if (expectedArtifact !== artifactBasename) {
            const message = 'Invalid WOUT field output: field digest does not match the validated geometry artifact basename';
            this.errorLog(`[WOUT Field] FAILED: ${message}`);
            throw new Error(message);
        }
        let sourceDigest: string;
        try {
            sourceDigest = crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
        } catch {
            const message = `WOUT input file changed during conversion: ${filePath}`;
            this.errorLog(`[WOUT Field] FAILED: ${message}`);
            throw new Error(message);
        }
        if (sourceDigest !== field.digest) {
            const message = 'Invalid WOUT field output: field digest does not match the original source file';
            this.errorLog(`[WOUT Field] FAILED: ${message}`);
            throw new Error(message);
        }

        this.log(`[WOUT Field] Success: ${field.rows.length} interior rows, digest ${field.digest.slice(0, 12)}...`);
        return field;
    }

    /** Validate the source path and return its pre-conversion stat identity. */
    private validateWoutSource(filePath: string): fs.Stats {
        let stat: fs.Stats;
        try {
            stat = fs.statSync(filePath);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | undefined)?.code;
            if (code === 'ENOENT') {
                throw new Error(`WOUT input file not found: ${filePath}`);
            }
            if (code === 'EACCES' || code === 'EPERM') {
                throw new Error(`WOUT input file is not readable: ${filePath}`);
            }
            throw new Error(`Cannot stat WOUT input file: ${filePath}`);
        }
        if (!stat.isFile()) {
            throw new Error(`WOUT input is not a regular file: ${filePath}`);
        }
        if (stat.size <= 0) {
            throw new Error(`WOUT input file is empty: ${filePath}`);
        }
        if (stat.size > WOUT_MAX_SOURCE_BYTES) {
            throw new Error(`WOUT input file exceeds the ${WOUT_MAX_SOURCE_BYTES / (1024 * 1024)} MiB limit: ${filePath}`);
        }
        return stat;
    }

    /** Require the source file identity (inode/device/size/mtime) to be unchanged. */
    private assertWoutSourceUnchanged(filePath: string, before: fs.Stats): void {
        let after: fs.Stats;
        try {
            after = fs.statSync(filePath);
        } catch {
            throw new Error(`WOUT input file changed during conversion: ${filePath}`);
        }
        if (
            !after.isFile() ||
            after.dev !== before.dev ||
            after.ino !== before.ino ||
            after.size !== before.size ||
            after.mtimeMs !== before.mtimeMs
        ) {
            throw new Error(`WOUT input file changed during conversion: ${filePath}`);
        }
    }

    /** Bound cleaned error text so malformed output or tracebacks cannot flood logs. */
    private clipWoutMessage(message: string, limit = WOUT_ERROR_TEXT_LIMIT): string {
        const cleaned = String(message ?? '')
            .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
            .trim();
        return cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned;
    }

    /** Parse one `{"error": "..."}` payload from a stream, if present. */
    private parseWoutErrorPayload(text: string): string | undefined {
        const trimmed = String(text ?? '').trim();
        if (!trimmed) {
            return undefined;
        }
        const parseObject = (candidate: string): string | undefined => {
            try {
                const payload = JSON.parse(candidate) as unknown;
                if (
                    typeof payload === 'object' &&
                    payload !== null &&
                    !Array.isArray(payload) &&
                    typeof (payload as { error?: unknown }).error === 'string'
                ) {
                    const message = this.clipWoutMessage((payload as { error: string }).error);
                    if (message) {
                        return message;
                    }
                }
            } catch {
                // Not a JSON object — caller will try the next candidate.
            }
            return undefined;
        };
        const whole = parseObject(trimmed);
        if (whole !== undefined) {
            return whole;
        }
        for (const line of trimmed.split(/\r?\n/)) {
            const candidate = line.trim();
            if (!candidate.startsWith('{')) {
                continue;
            }
            const parsed = parseObject(candidate);
            if (parsed !== undefined) {
                return parsed;
            }
        }
        return undefined;
    }

    /** Build a bounded controlled error message for a failed WOUT command. */
    private woutErrorMessage(stdout: string, stderr: string, status: number | null): string {
        for (const stream of [stderr, stdout]) {
            const parsed = this.parseWoutErrorPayload(stream);
            if (parsed !== undefined) {
                return parsed;
            }
        }
        const raw = `${stderr || ''}\n${stdout || ''}`;
        const nonEmpty = raw
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter((line) => line.length > 0);
        let summary = '';
        if (nonEmpty.some((line) => /^Traceback \(most recent call last\):$/i.test(line))) {
            summary = nonEmpty[nonEmpty.length - 1] ?? '';
        } else {
            summary = nonEmpty.join(' ');
        }
        const collapsed = summary.replace(/\s+/g, ' ').trim();
        const bounded = collapsed.length > WOUT_FALLBACK_TEXT_LIMIT ? `${collapsed.slice(0, WOUT_FALLBACK_TEXT_LIMIT)}…` : collapsed;
        if (status === null) {
            return bounded
                ? `WOUT conversion failed with status null (timed out or cancelled): ${bounded}`
                : 'WOUT conversion failed with status null (timed out or cancelled)';
        }
        return bounded ? `WOUT conversion failed with status ${status}: ${bounded}` : `WOUT conversion failed with status ${status}`;
    }

    /** Validate the backend-owned derivative VTP path and file bounds. */
    private validateWoutArtifactPath(vtkPath: string): void {
        if (typeof vtkPath !== 'string' || vtkPath.length === 0) {
            throw new Error('WOUT derivative path must be a non-empty string');
        }
        if (vtkPath.length > WOUT_MAX_VTK_PATH_LENGTH) {
            throw new Error(`WOUT derivative path exceeds ${WOUT_MAX_VTK_PATH_LENGTH} characters`);
        }
        if (vtkPath.includes('\0')) {
            throw new Error('WOUT derivative path must not contain NUL bytes');
        }
        if (!path.isAbsolute(vtkPath)) {
            throw new Error('WOUT derivative path must be absolute');
        }
        if (vtkPath.split(/[\\/]/).includes('..')) {
            throw new Error('WOUT derivative path must not contain traversal segments');
        }
        if (vtkPath.endsWith('/') || vtkPath.endsWith(path.sep)) {
            throw new Error('WOUT derivative path must name a file');
        }
        const base = path.basename(vtkPath);
        if (!WOUT_ARTIFACT_NAME.test(base)) {
            throw new Error(`WOUT derivative basename is not a valid content-keyed artifact: ${base}`);
        }
        const artifactDir = path.dirname(vtkPath);
        const expectedRoot = path.join(os.tmpdir(), 'nuke-visualizer');
        const expectedDir = path.join(expectedRoot, 'wout');
        for (const dir of [expectedRoot, expectedDir, artifactDir]) {
            let dirStat: fs.Stats;
            try {
                dirStat = fs.lstatSync(dir);
            } catch {
                throw new Error(`WOUT private artifact directory is missing: ${dir}`);
            }
            if (dirStat.isSymbolicLink()) {
                throw new Error(`WOUT private artifact directory must not be a symlink: ${dir}`);
            }
            if (!dirStat.isDirectory()) {
                throw new Error(`WOUT private artifact path is not a directory: ${dir}`);
            }
        }
        let expectedReal: string;
        let actualReal: string;
        try {
            expectedReal = fs.realpathSync(expectedDir);
            actualReal = fs.realpathSync(artifactDir);
        } catch {
            throw new Error(`WOUT private artifact directory cannot be resolved: ${artifactDir}`);
        }
        if (actualReal !== expectedReal) {
            throw new Error('WOUT derivative path is outside the private artifact directory');
        }
        let targetStat: fs.Stats;
        try {
            targetStat = fs.lstatSync(vtkPath);
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | undefined)?.code;
            if (code === 'ENOENT') {
                throw new Error(`WOUT derivative VTP not found: ${vtkPath}`);
            }
            throw new Error(`WOUT derivative VTP cannot be read: ${vtkPath}`);
        }
        if (targetStat.isSymbolicLink()) {
            throw new Error(`WOUT derivative VTP must not be a symlink: ${vtkPath}`);
        }
        if (!targetStat.isFile()) {
            throw new Error(`WOUT derivative VTP is not a regular file: ${vtkPath}`);
        }
        try {
            fs.accessSync(vtkPath, fs.constants.R_OK);
        } catch {
            throw new Error(`WOUT derivative VTP is not readable: ${vtkPath}`);
        }
        if (targetStat.size <= 0) {
            throw new Error(`WOUT derivative VTP is empty: ${vtkPath}`);
        }
        if (targetStat.size > WOUT_MAX_VTP_BYTES) {
            throw new Error(`WOUT derivative VTP exceeds the ${WOUT_MAX_VTP_BYTES / (1024 * 1024)} MiB limit: ${vtkPath}`);
        }
    }

    async getDagmcInfo(filePath: string): Promise<DagmcModelInfo> {
        this.log(`Getting DAGMC info: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');
        const pythonInfo = await this.pythonHelper.detectPythonForBaseVisualizer();
        this.log(`[DAGMC Info] Using Python: ${pythonInfo.command}`);

        const args = ['dagmc.info', '--file', filePath];
        this.log(`[DAGMC Info] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        const execResult = await this.pythonHelper.executeScript(serverScript, args);
        if (execResult.status !== 0) {
            const errorOutput = (execResult.stdout || '') + (execResult.stderr || '');
            this.errorLog(`[DAGMC Info] FAILED with status ${execResult.status}. Output: ${errorOutput}`);
            throw new Error(errorOutput || `DAGMC info extraction failed with status ${execResult.status}`);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as {
            volumes: any[];
            materials: Record<string, any>;
            groups: Record<string, any>;
            surfaces: any[];
            fileInfo: any;
            error?: string;
        };

        if (result.error) {
            this.errorLog(`[DAGMC Info] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        return result as DagmcModelInfo;
    }

    /**
     * Run one whitelisted headless base command and parse its JSON stdout.
     * Keeps viewer actions (export/mesh quality/analysis) off the server path.
     */
    async runBaseCommand(command: string, args: string[], timeoutMs = 120_000): Promise<unknown> {
        if (!/^base\.(export|integrate|describe|mesh-quality|probe)$/.test(command)) {
            throw new Error(`Unsupported base command: ${command}`);
        }
        const serverScript = this.pythonHelper.findScript('server.py');
        return this.pythonHelper.executeScriptJson(serverScript, [command, ...args], {
            timeout: timeoutMs,
            requirements: BASE_VISUALIZER_REQUIREMENTS,
            maxBuffer: 64 * 1024 * 1024
        });
    }

    async getExodusSeries(filePath: string, maxSteps?: number, maxPoints?: number): Promise<ExodusSeries> {
        this.log(`Extracting Exodus series: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');
        const pythonInfo = await this.pythonHelper.detectPython(EXODUS_REQUIREMENTS);
        this.log(`[Exodus Series] Using Python: ${pythonInfo.command}`);

        const args = ['base.exodus-series', '--file', filePath];
        if (maxSteps !== undefined) {
            args.push('--max-steps', String(maxSteps));
        }
        if (maxPoints !== undefined) {
            args.push('--max-points', String(maxPoints));
        }
        this.log(`[Exodus Series] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        const execResult = await this.pythonHelper.executeScript(serverScript, args, { requirements: EXODUS_REQUIREMENTS });
        if (execResult.status !== 0) {
            // Base-plugin commands report errors as a single JSON object on
            // stderr (never a traceback); surface that message when present.
            const message = this.commandErrorMessage(execResult.stdout, execResult.stderr, execResult.status, 'Exodus');
            this.errorLog(`[Exodus Series] FAILED with status ${execResult.status}. Output: ${message}`);
            throw new Error(message);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as ExodusSeries & { error?: string };

        if (result.error) {
            this.errorLog(`[Exodus Series] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        return result;
    }

    /**
     * Extract an XDMF/VTKHDF/VTX field-export time series to headless JSON.
     * Mirrors {@link getExodusSeries}: detect a Python with the XDMF
     * requirements, run `base.xdmf-series`, and return the shared payload.
     */
    async getFieldSeries(filePath: string, maxSteps?: number, maxPoints?: number): Promise<FieldSeries> {
        this.log(`Extracting field series: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');
        const pythonInfo = await this.pythonHelper.detectPython(XDMF_REQUIREMENTS);
        this.log(`[Field Series] Using Python: ${pythonInfo.command}`);

        const args = ['base.xdmf-series', '--file', filePath];
        if (maxSteps !== undefined) {
            args.push('--max-steps', String(maxSteps));
        }
        if (maxPoints !== undefined) {
            args.push('--max-points', String(maxPoints));
        }
        this.log(`[Field Series] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        const execResult = await this.pythonHelper.executeScript(serverScript, args, {
            requirements: XDMF_REQUIREMENTS,
            maxBuffer: 256 * 1024 * 1024
        });
        if (execResult.status !== 0) {
            const message = this.commandErrorMessage(execResult.stdout, execResult.stderr, execResult.status, 'Field');
            this.errorLog(`[Field Series] FAILED with status ${execResult.status}. Output: ${message}`);
            throw new Error(message);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as FieldSeries & { error?: string };

        if (result.error) {
            this.errorLog(`[Field Series] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        return result;
    }

    /**
     * Probe full-resolution point-data arrays at explicit 3D points across
     * every exported time. Mirrors {@link getFieldSeries}: same Python
     * detection/requirements and stdout-first JSON contract, but the command
     * samples the full-resolution arrays instead of the decimated playback
     * series.
     */
    async getFieldProbe(filePath: string, points: FieldProbePoint[], arrays?: string[]): Promise<FieldProbeResult> {
        this.log(`Probing field values: ${filePath}`);

        const serverScript = this.pythonHelper.findScript('server.py');
        const pythonInfo = await this.pythonHelper.detectPython(XDMF_REQUIREMENTS);
        this.log(`[Field Probe] Using Python: ${pythonInfo.command}`);

        const args = ['base.xdmf-probe', '--file', filePath, '--points', JSON.stringify(points)];
        if (arrays !== undefined && arrays.length > 0) {
            args.push('--arrays', arrays.join(','));
        }
        this.log(`[Field Probe] Command: "${pythonInfo.command}" "${serverScript}" "${args.join('" "')}"`);

        const execResult = await this.pythonHelper.executeScript(serverScript, args, {
            requirements: XDMF_REQUIREMENTS,
            maxBuffer: 64 * 1024 * 1024
        });
        if (execResult.status !== 0) {
            const message = this.commandErrorMessage(execResult.stdout, execResult.stderr, execResult.status, 'Field probe');
            this.errorLog(`[Field Probe] FAILED with status ${execResult.status}. Output: ${message}`);
            throw new Error(message);
        }

        const result = this.parseJsonFromMixedOutput(execResult.stdout) as FieldProbeResult & { error?: string };

        if (result.error) {
            this.errorLog(`[Field Probe] FAILED: ${result.error}`);
            throw new Error(result.error);
        }

        return result;
    }

    /**
     * Best-effort error text for a failed headless command: the stderr JSON
     * payload's `error` when the command honored the base-plugin contract,
     * else the combined output, else a bare status line.
     */
    private commandErrorMessage(stdout: string, stderr: string, status: number | null, label: string): string {
        for (const output of [stderr, stdout]) {
            try {
                const payload = this.parseJsonFromMixedOutput(output) as { error?: unknown };
                if (payload && typeof payload.error === 'string' && payload.error) {
                    return payload.error;
                }
            } catch {
                // No JSON here — try the next stream.
            }
        }
        const combined = `${stdout || ''}${stderr || ''}`.trim();
        return combined || `${label} extraction failed with status ${status}`;
    }

    async checkEnvironment(config?: PythonConfig): Promise<EnvironmentInfo> {
        this.log('Checking environment...');

        // Set config in nuke-core if provided
        if (config?.pythonPath || config?.condaEnv) {
            await this.nukeCoreService.setConfig({
                pythonPath: config.pythonPath,
                condaEnv: config.condaEnv
            });
        }

        const pythonCommand = await this.nukeCoreService.getPythonCommand();
        if (!pythonCommand) {
            throw new Error('No Python environment configured. Please set Python path in preferences.');
        }

        const info: EnvironmentInfo = {
            pythonPath: pythonCommand,
            pythonVersion: 'unknown',
            moabInstalled: false
        };

        try {
            info.pythonVersion = await runProbe(pythonCommand, ['--version']);
        } catch (e) {
            this.errorLog('Failed to get python version');
        }

        // Use nuke-core to check dependencies
        const depCheck = await this.nukeCoreService.checkDependencies(BASE_VISUALIZER_REQUIREMENTS, pythonCommand);

        // Check moab separately (optional, with fallback to mbconvert CLI)
        if (depCheck.versions['moab']) {
            info.moabInstalled = true;
            info.moabVersion = depCheck.versions['moab'];
        } else {
            // Check mbconvert as fallback
            try {
                await runProbe('mbconvert', ['--version']);
                info.moabInstalled = true;
                info.moabVersion = 'Available (mbconvert CLI)';
            } catch {
                info.moabInstalled = false;
            }
        }

        return info;
    }
}
