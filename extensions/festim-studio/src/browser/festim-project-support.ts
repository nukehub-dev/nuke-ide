// *****************************************************************************
// Copyright (C) 2026 NukeHub and others.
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
// 3. Neither the name of the copyright holder nor the names of its
//    contributors may be used to endorse or promote products derived from
//    this software without specific prior written permission.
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
 * Shared project persistence helpers for the dashboard and the FESTIM AI
 * project capabilities.
 *
 * The helpers own workspace-path validation, bundled-mesh materialization,
 * and the save/adopt order: a caller adopts a saved state only after the
 * backend confirms the write, while an unsaved scaffold uses
 * {@link FestimStateManager.startProject}.
 *
 * @module festim-studio/browser
 */

import * as path from 'path';
import { BinaryBuffer } from '@theia/core/lib/common/buffer';
import { URI } from '@theia/core/lib/common/uri';
import type { FileService } from '@theia/filesystem/lib/browser/file-service';
import { isWithinWorkspace } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { ARC_BLANKET_SECTOR_MESH_FILES } from '../common/arc-blanket-sector-mesh';
import { CAD_COMPONENT_3D_MESH_FILES } from '../common/cad-component-3d-mesh';
import { MICROSTRUCTURE_2D_MESH_FILES } from '../common/microstructure-2d-mesh';
import { MONOBLOCK_3D_MESH_FILES } from '../common/monoblock-3d-mesh';
import { UNIT_SQUARE_2D_MESH_FILES } from '../common/unit-square-2d-mesh';
import { FestimState, FestimValidationResult, validateFestimState } from '../common/festim-state-schema';
import {
    MICROSTRUCTURE_2D_TEMPLATE_MESH_DIRECTORY,
    UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY,
    templateMeshDirectory
} from '../common/project-templates';
import type { FestimFrontendService } from './festim-frontend-service';
import type { FestimStateManager } from './festim-state-manager';
import type { FestimActiveCase } from './capabilities/festim-capabilities';

/** Extension required for FESTIM project files. */
export const FESTIM_PROJECT_FILE_EXTENSION = '.nuke-festim';

/** Longest accepted project path. */
export const MAX_FESTIM_PROJECT_PATH_LENGTH = 1024;

/** C0 control characters and DEL are never valid in a project path. */
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/;

/** Result of resolving a target project path. */
export type FestimProjectPathResult = { ok: true; projectPath: string } | { ok: false; message: string };

/** Result of resolving an existing workspace file. */
export type FestimWorkspaceFileResult = { ok: true; filePath: string } | { ok: false; message: string };

/** One bundled mesh file written to the deterministic workspace directory. */
export interface FestimBundledMeshFile {
    readonly name: string;
    readonly path: string;
}

/** Materialized bundled starter mesh. */
export interface FestimMaterializedMesh {
    readonly directory: string;
    readonly volumeFile: string;
    readonly facetFile: string;
    readonly files: readonly FestimBundledMeshFile[];
    /** Absolute paths written by this invocation (never pre-existing files). */
    readonly createdFiles: readonly string[];
    /** Absolute paths that already existed and were reused verbatim. */
    readonly reusedFiles: readonly string[];
}

/** Result of materializing a bundled starter mesh. */
export type FestimMeshMaterializationResult = { ok: true; mesh: FestimMaterializedMesh } | { ok: false; message: string };

/** Embedded mesh payloads keyed by the template that owns them. */
const BUNDLED_TEMPLATE_MESH_FILES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    'arc-blanket-sector': ARC_BLANKET_SECTOR_MESH_FILES,
    'cad-component-3d': CAD_COMPONENT_3D_MESH_FILES,
    'first-wall-benchmark': CAD_COMPONENT_3D_MESH_FILES,
    'monoblock-3d': MONOBLOCK_3D_MESH_FILES,
    'heat-transfer': UNIT_SQUARE_2D_MESH_FILES,
    'advection-diffusion': UNIT_SQUARE_2D_MESH_FILES,
    'microstructure-2d': MICROSTRUCTURE_2D_MESH_FILES
};

/** Compact validation counts returned by project creation and CAD import. */
export interface FestimValidationSummary {
    readonly valid: boolean;
    readonly errors: number;
    readonly warnings: number;
    readonly info: number;
}

/** Find the workspace root that contains an absolute path. */
function findWorkspaceRoot(candidate: string, roots: readonly string[]): string | undefined {
    return roots.find((root) => isWithinWorkspace(candidate, [root]));
}

/** Filesystem stat plus the real path a provider may report after following a link. */
type ResolvedPathStat = { readonly isSymbolicLink: boolean; readonly realPath?: string };

/** True when a provider-reported real path points away from the logical entry. */
function resolvedElsewhere(stat: ResolvedPathStat, logicalPath: string): boolean {
    return typeof stat.realPath === 'string' && stat.realPath.length > 0 && path.resolve(stat.realPath) !== path.resolve(logicalPath);
}

/** Return the first path segment below the root that is a symbolic link. */
async function findSymlinkSegment(fileService: FileService, root: string, targetPath: string): Promise<string | undefined> {
    let current = root;
    for (const segment of path.relative(root, targetPath).split(path.sep)) {
        if (segment.length === 0) {
            continue;
        }
        current = path.join(current, segment);
        let stat: Awaited<ReturnType<FileService['resolve']>>;
        try {
            stat = await fileService.resolve(new URI(current));
        } catch {
            // The remaining path does not exist; the parent check reports it.
            return undefined;
        }
        if (stat.isSymbolicLink || resolvedElsewhere(stat, current)) {
            return current;
        }
    }
    return undefined;
}

/**
 * Resolve and validate a new `.nuke-festim` target path.
 *
 * Relative paths resolve against the first workspace root. The target must be
 * a new file inside a workspace root, must not cross a symbolic link, and must
 * have an existing directory as its parent. Never writes anything.
 */
export async function readFestimProjectTargetPath(
    value: unknown,
    roots: readonly string[],
    fileService: FileService
): Promise<FestimProjectPathResult> {
    const requested = typeof value === 'string' ? value.trim() : undefined;
    if (!requested) {
        return { ok: false, message: 'Project path is required.' };
    }
    if (CONTROL_CHARACTER_PATTERN.test(requested)) {
        return { ok: false, message: 'Project path must not contain control characters.' };
    }

    const firstRoot = roots[0];
    if (!path.isAbsolute(requested) && !firstRoot) {
        return { ok: false, message: 'Relative project paths need an open workspace.' };
    }
    const projectPath = firstRoot && !path.isAbsolute(requested) ? path.resolve(firstRoot, requested) : path.resolve(requested);
    if (projectPath.length > MAX_FESTIM_PROJECT_PATH_LENGTH) {
        return { ok: false, message: `Project path must be ${MAX_FESTIM_PROJECT_PATH_LENGTH} characters or fewer.` };
    }
    if (path.extname(projectPath) !== FESTIM_PROJECT_FILE_EXTENSION) {
        return { ok: false, message: `Project path must end with ${FESTIM_PROJECT_FILE_EXTENSION}.` };
    }
    if (!isWithinWorkspace(projectPath, roots)) {
        return { ok: false, message: 'Project path must be inside the workspace.' };
    }

    const root = findWorkspaceRoot(projectPath, roots);
    if (!root) {
        return { ok: false, message: 'Project path must be inside the workspace.' };
    }
    const symlinkSegment = await findSymlinkSegment(fileService, root, projectPath);
    if (symlinkSegment) {
        return { ok: false, message: `Project path crosses a symbolic link: ${symlinkSegment}` };
    }

    const parent = path.dirname(projectPath);
    let parentIsDirectory = false;
    try {
        parentIsDirectory = (await fileService.resolve(new URI(parent))).isDirectory;
    } catch {
        return { ok: false, message: `Project directory does not exist: ${parent}` };
    }
    if (!parentIsDirectory) {
        return { ok: false, message: `Project parent is not a directory: ${parent}` };
    }

    let targetExists = false;
    try {
        targetExists = await fileService.exists(new URI(projectPath));
    } catch {
        targetExists = false;
    }
    if (targetExists) {
        return { ok: false, message: `A file already exists at ${projectPath}.` };
    }
    return { ok: true, projectPath };
}

/**
 * Resolve and validate an existing file inside a workspace root.
 *
 * Handoff geometry paths are absolute in the CAD contract; a workspace-relative
 * path is still accepted for hand-written manifests. Symlinked paths are
 * refused so a scaffold cannot silently follow a link out of the workspace.
 */
export async function readFestimWorkspaceFile(
    value: unknown,
    field: string,
    roots: readonly string[],
    fileService: FileService
): Promise<FestimWorkspaceFileResult> {
    const requested = typeof value === 'string' ? value.trim() : undefined;
    if (!requested) {
        return { ok: false, message: `${field} is required.` };
    }
    if (CONTROL_CHARACTER_PATTERN.test(requested)) {
        return { ok: false, message: `${field} must not contain control characters.` };
    }
    const firstRoot = roots[0];
    if (!path.isAbsolute(requested) && !firstRoot) {
        return { ok: false, message: `Relative ${field} needs an open workspace.` };
    }
    const filePath = firstRoot && !path.isAbsolute(requested) ? path.resolve(firstRoot, requested) : path.resolve(requested);
    if (!isWithinWorkspace(filePath, roots)) {
        return { ok: false, message: `${field} must be inside the workspace.` };
    }
    const root = findWorkspaceRoot(filePath, roots);
    if (!root) {
        return { ok: false, message: `${field} must be inside the workspace.` };
    }
    const symlinkSegment = await findSymlinkSegment(fileService, root, filePath);
    if (symlinkSegment) {
        return { ok: false, message: `${field} crosses a symbolic link: ${symlinkSegment}` };
    }
    try {
        const stat = await fileService.resolve(new URI(filePath));
        if (!stat.isFile) {
            return { ok: false, message: `${field} is not a file: ${filePath}` };
        }
    } catch {
        return { ok: false, message: `${field} does not exist: ${filePath}` };
    }
    return { ok: true, filePath };
}

/** Mesh label used in materialization messages. */
function bundledMeshLabel(templateId: string): '2D' | '3D' {
    const directory = templateMeshDirectory(templateId);
    return directory === UNIT_SQUARE_2D_TEMPLATE_MESH_DIRECTORY || directory === MICROSTRUCTURE_2D_TEMPLATE_MESH_DIRECTORY ? '2D' : '3D';
}

/** Decode one bundled base64 payload into a binary buffer. */
function decodeBundledMeshFile(payload: string): BinaryBuffer {
    const bytes = Uint8Array.from(atob(payload), (character) => character.charCodeAt(0));
    return BinaryBuffer.wrap(bytes);
}

/**
 * Write a template's bundled starter mesh into its workspace directory.
 *
 * Existing files are reused byte-for-byte and never overwritten, so two
 * projects created in the same workspace share one mesh directory. A failure
 * removes only files this invocation created; a pre-existing partial folder
 * keeps everything it already had.
 */
export async function materializeBundledFestimMesh(
    fileService: FileService,
    workspaceRoot: URI,
    templateId = 'cad-component-3d'
): Promise<FestimMeshMaterializationResult> {
    const directory = templateMeshDirectory(templateId);
    const payloads = BUNDLED_TEMPLATE_MESH_FILES[templateId];
    if (directory === undefined || payloads === undefined) {
        return { ok: false, message: `Template '${templateId}' has no bundled mesh.` };
    }
    const meshLabel = bundledMeshLabel(templateId);
    const meshDirectory = workspaceRoot.resolve(directory);
    const createdFiles: string[] = [];
    const reusedFiles: string[] = [];
    const files: FestimBundledMeshFile[] = [];

    try {
        await fileService.createFolder(meshDirectory);
    } catch {
        // The folder may already exist from a previous creation.
    }

    try {
        for (const [name, payload] of Object.entries(payloads)) {
            const file = meshDirectory.resolve(name);
            const filePath = file.path.toString();
            files.push({ name, path: filePath });
            if (await fileService.exists(file)) {
                reusedFiles.push(filePath);
                continue;
            }
            // Track the attempted file before the write: a provider may leave a
            // partial file when the write rejects, and cleanup must remove it.
            createdFiles.push(filePath);
            await fileService.writeFile(file, decodeBundledMeshFile(payload));
        }
    } catch (error) {
        await removeFestimMeshFiles(fileService, createdFiles);
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, message: `Could not materialize the ${meshLabel} template mesh: ${message}` };
    }

    const volumeFile = files.find((file) => file.name === 'volume.xdmf')?.path;
    const facetFile = files.find((file) => file.name === 'facet.xdmf')?.path;
    if (volumeFile === undefined || facetFile === undefined) {
        await removeFestimMeshFiles(fileService, createdFiles);
        return { ok: false, message: `The bundled ${meshLabel} template mesh is incomplete.` };
    }
    return {
        ok: true,
        mesh: {
            directory: meshDirectory.path.toString(),
            volumeFile,
            facetFile,
            files,
            createdFiles,
            reusedFiles
        }
    };
}

/** Delete only the bundled mesh files created by a failed invocation. */
export async function removeFestimMeshFiles(fileService: FileService, files: readonly string[]): Promise<void> {
    await Promise.allSettled(files.map((filePath) => fileService.delete(new URI(filePath))));
}

/** Rewrite the template XDMF paths to the materialized absolute files. */
export function rewriteBundledMeshPaths(state: FestimState, mesh: Pick<FestimMaterializedMesh, 'volumeFile' | 'facetFile'>): void {
    const entry = state.mesh[0];
    if (entry !== undefined) {
        entry.volumeFile = mesh.volumeFile;
        entry.facetFile = mesh.facetFile;
    }
}

/** Adopt a project only after its file was written successfully. */
export function adoptSavedFestimProject(
    stateManager: FestimStateManager,
    activeCase: FestimActiveCase,
    state: FestimState,
    projectPath: string
): void {
    stateManager.setState(state, false);
    stateManager.setProjectPath(projectPath);
    stateManager.markClean();
    activeCase.setActiveCasePath(projectPath);
}

/** Open a scaffold as an unsaved new project without claiming it was saved. */
export function adoptUnsavedFestimProject(stateManager: FestimStateManager, activeCase: FestimActiveCase, state: FestimState): void {
    activeCase.clear();
    stateManager.startProject(state);
}

/** Persist a project through the backend Node filesystem service. */
export async function saveFestimProject(
    frontendService: FestimFrontendService,
    state: FestimState,
    projectPath: string
): Promise<{ success: true } | { success: false; message: string }> {
    try {
        const result = await frontendService.saveProject({ projectPath, state });
        return result.success ? { success: true } : { success: false, message: result.error ?? 'Project could not be written.' };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { success: false, message: `Failed to save the FESTIM project: ${message}` };
    }
}

/** Compact validation counts for capability results. */
export function summarizeFestimValidation(result: FestimValidationResult): FestimValidationSummary {
    return { valid: result.valid, errors: result.summary.errors, warnings: result.summary.warnings, info: result.summary.info };
}

/** Validate a built state for the creation/import result. */
export function validateFestimProjectState(state: FestimState): FestimValidationResult {
    return validateFestimState(state);
}

/** Count the case inputs reported after project creation or import. */
export function festimProjectCounts(state: FestimState): {
    mesh: number;
    volumeSubdomains: number;
    surfaceSubdomains: number;
    materials: number;
    species: number;
    boundaryConditions: number;
    sources: number;
    initialConditions: number;
    exports: number;
} {
    return {
        mesh: state.mesh.length,
        volumeSubdomains: state.subdomains.filter((entry) => entry.kind === 'volume').length,
        surfaceSubdomains: state.subdomains.filter((entry) => entry.kind !== 'volume').length,
        materials: state.materials.length,
        species: state.species.length,
        boundaryConditions: state.boundaryConditions.length,
        sources: state.sources.length,
        initialConditions: state.initialConditions.length,
        exports: state.exports.length
    };
}

/** Human-readable warnings for non-clean state validation. */
export function festimValidationWarnings(result: FestimValidationResult, label = 'The project'): string[] {
    const warnings: string[] = [];
    if (result.summary.errors > 0) {
        const first = result.issues.find((issue) => issue.severity === 'error')?.message;
        warnings.push(
            `${label} has ${result.summary.errors} validation error${result.summary.errors === 1 ? '' : 's'} to review` +
                (first !== undefined ? ` (${first}).` : '.')
        );
    }
    if (result.summary.warnings > 0) {
        const first = result.issues.find((issue) => issue.severity === 'warning')?.message;
        warnings.push(
            `${label} has ${result.summary.warnings} validation warning${result.summary.warnings === 1 ? '' : 's'}` +
                (first !== undefined ? ` (${first}).` : '.')
        );
    }
    return warnings;
}
