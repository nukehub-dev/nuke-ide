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
 * Reusable FESTIM mesh export service.
 *
 * The viewport options/quality dialog and the headless
 * `nuke.cad.meshForFestim` command share this service: it resolves a saved CAD
 * source, builds FEM + XDMF with the authored options, assesses quality, writes
 * `<stem>.festim-mesh.json`, and returns the neutral handoff payload. It never
 * invokes a FESTIM command, so a headless caller receives the payload instead of
 * opening another extension's UI.
 *
 * @module nuke-cad/browser/mesh
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import { URI } from '@theia/core/lib/common/uri';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { NUKE_MESH_HANDOFF_SUFFIX, type NukeCadMeshHandoff } from 'nuke-core/lib/common';
import { CadDocumentStore } from '../document/cad-document-store';
import { CadDocumentSaveService } from '../document/cad-document-save-service';
import { NukeCadBackendService, type GeometryBuildResult } from '../../common/nuke-cad-protocol';
import { buildFestimMeshHandoff, festimLengthScale } from '../../common/festim-mesh-handoff';
import { assessFestimMeshQuality, type FestimMeshQualityAssessment } from '../../common/festim-mesh-quality';
import { NukeCadStateManager } from '../state/nuke-cad-state-manager';

/** Mesh options accepted by the headless export (all sizes in model units). */
export interface FestimMeshExportOptions {
    /** Global target element size. */
    readonly meshSize?: number;
    /** Minimum element size. */
    readonly meshMinSize?: number;
    /** Maximum element size. */
    readonly meshMaxSize?: number;
    /** Element order: 1 linear, 2 quadratic. Defaults to 1. */
    readonly meshOrder?: 1 | 2;
    /** Per-volume target sizes keyed by manifest volume name or selector. */
    readonly regionMeshSizes?: Readonly<Record<string, number>>;
}

/** Request accepted by the headless mesh export. */
export interface FestimMeshExportRequest {
    /** Explicit saved CAD document/script path; one is never opened implicitly. */
    readonly uri?: string;
    /** Mesh density/order/refinement overrides. */
    readonly options?: FestimMeshExportOptions;
    /** Save a dirty saved document first. Defaults to refusing dirty state. */
    readonly saveDirty?: boolean;
}

/** Result returned to headless callers after the manifest is written. */
export interface FestimMeshExportResult {
    readonly success: boolean;
    readonly handoff?: NukeCadMeshHandoff;
    readonly manifestPath?: string;
    readonly volumeFile?: string;
    readonly facetFile?: string;
    readonly warnings?: readonly string[];
    readonly error?: string;
}

/**
 * Build outcome before the manifest is written.
 *
 * The UI quality review needs the assessment and raw build result; headless
 * callers only receive {@link FestimMeshExportResult}.
 */
export interface FestimMeshBuildOutcome {
    readonly success: boolean;
    readonly handoff?: NukeCadMeshHandoff;
    readonly manifestPath?: string;
    readonly volumeFile?: string;
    readonly facetFile?: string;
    readonly warnings?: readonly string[];
    readonly error?: string;
    readonly assessment?: FestimMeshQualityAssessment;
    readonly buildResult?: GeometryBuildResult;
    readonly sourcePath?: string;
}

/** Resolve a requested path to a `file:` URI or a plain absolute path. */
function requestedCadUri(value: string): URI {
    return /^file:/i.test(value) || /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? new URI(value) : FileUri.create(value);
}

/** Compare a stored document URI and a requested URI as resource identifiers. */
function sameResource(left: string | undefined, right: URI): boolean {
    if (left === undefined) {
        return false;
    }
    if (left === right.path.toString()) {
        return true;
    }
    try {
        return new URI(left).toString() === right.toString();
    } catch {
        return false;
    }
}

/** Manifest path for a handoff: the volume XDMF stem plus `.festim-mesh.json`. */
export function festimMeshManifestPath(handoff: NukeCadMeshHandoff): string {
    return handoff.volumeFile.replace(/\.(xdmf|xmf)$/i, '') + NUKE_MESH_HANDOFF_SUFFIX;
}

/** Deduplicate warnings while preserving first-seen order. */
function uniqueWarnings(values: ReadonlyArray<readonly string[] | undefined>): string[] {
    const seen = new Set<string>();
    const warnings: string[] = [];
    for (const group of values) {
        for (const warning of group ?? []) {
            const trimmed = warning.trim();
            if (trimmed.length > 0 && !seen.has(trimmed)) {
                seen.add(trimmed);
                warnings.push(trimmed);
            }
        }
    }
    return warnings;
}

/** Build the backend request options from the exported values. */
function buildMeshOptions(options: FestimMeshExportOptions | undefined): Record<string, unknown> {
    if (options === undefined) {
        return { meshOrder: 1 };
    }
    return {
        ...(options.meshSize !== undefined ? { meshSize: options.meshSize } : {}),
        ...(options.meshMinSize !== undefined ? { meshMinSize: options.meshMinSize } : {}),
        ...(options.meshMaxSize !== undefined ? { meshMaxSize: options.meshMaxSize } : {}),
        meshOrder: options.meshOrder ?? 1,
        ...(options.regionMeshSizes !== undefined && Object.keys(options.regionMeshSizes).length > 0
            ? { regionMeshSizes: options.regionMeshSizes }
            : {})
    };
}

/**
 * Saved-document FESTIM mesh export shared by the dialog and headless command.
 */
@injectable()
export class FestimMeshExportService {
    constructor(
        @inject(CadDocumentStore) protected readonly documentStore: CadDocumentStore,
        @inject(NukeCadStateManager) protected readonly stateManager: NukeCadStateManager,
        @inject(NukeCadBackendService) protected readonly backendService: NukeCadBackendService,
        @inject(FileService) protected readonly fileService: FileService,
        @inject(CadDocumentSaveService) protected readonly saveService: CadDocumentSaveService
    ) {}

    /**
     * Build the FEM/XDMF artifacts and return the handoff without writing the
     * manifest. Used by the options/quality dialog before user confirmation.
     */
    async build(request: FestimMeshExportRequest = {}): Promise<FestimMeshBuildOutcome> {
        if (this.stateManager.model?.sandboxed === true) {
            return {
                success: false,
                error: 'Sandboxed AI models cannot be meshed for export; open the model as a normal CAD document first.'
            };
        }
        const requestedUri = this.readRequestedUri(request.uri);
        if (typeof requestedUri === 'string') {
            return { success: false, error: requestedUri };
        }
        if (
            requestedUri !== undefined &&
            !sameResource(this.documentStore.uri, requestedUri) &&
            !sameResource(this.stateManager.scriptPath, requestedUri)
        ) {
            return { success: false, error: 'The requested CAD document is not active. Open it before meshing for FESTIM.' };
        }

        const document = this.documentStore.document;
        let sourcePath: string;
        let unitScale = 0.01;
        if (document !== undefined) {
            if (document.designStudy !== undefined) {
                return {
                    success: false,
                    error: 'Design studies describe coils and support structure, not a FESTIM transport volume. Mesh a component model instead.'
                };
            }
            if (this.documentStore.uri === undefined) {
                return { success: false, error: 'The active CAD document has not been saved. Save it as a .nuke-cad file first.' };
            }
            if (this.documentStore.dirty) {
                if (request.saveDirty !== true) {
                    return {
                        success: false,
                        error: 'The CAD document has unsaved changes. Save it first, or pass saveDirty: true to save before meshing.'
                    };
                }
                const saved = await this.saveService.save();
                if (!saved.ok) {
                    return {
                        success: false,
                        error:
                            saved.reason === 'cancelled'
                                ? 'Save the CAD document before meshing for FESTIM.'
                                : `Failed to save the CAD document: ${saved.message ?? 'unknown error'}`
                    };
                }
                if (this.documentStore.dirty) {
                    return { success: false, error: 'The CAD document is still dirty after saving; mesh aborted.' };
                }
            }
            sourcePath = new URI(this.documentStore.uri).path.toString();
            unitScale = festimLengthScale(document.units);
        } else if (this.stateManager.scriptPath !== undefined) {
            sourcePath = this.stateManager.scriptPath;
        } else {
            return { success: false, error: 'No CAD model is active. Open a saved CAD document or script first.' };
        }

        const meshOptions = buildMeshOptions(request.options);
        let result: GeometryBuildResult;
        try {
            result =
                document !== undefined
                    ? await this.backendService.buildDocument({
                          scriptPath: sourcePath,
                          tolerance: document.displayTolerance,
                          exportMesh: true,
                          exportXdmf: true,
                          includeExteriorSideset: true,
                          lengthScale: unitScale,
                          ...meshOptions
                      })
                    : await this.backendService.buildGeometry({
                          scriptPath: sourcePath,
                          exportMesh: true,
                          exportXdmf: true,
                          exportDagmc: false,
                          includeExteriorSideset: true,
                          lengthScale: unitScale,
                          ...meshOptions
                      });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { success: false, error: `Failed to mesh for FESTIM: ${message}` };
        }

        if (result.success !== true) {
            return {
                success: false,
                error: result.error ?? 'The CAD build failed.',
                ...(result.warnings !== undefined ? { warnings: result.warnings } : {})
            };
        }
        if (result.meshSuccess === false) {
            return {
                success: false,
                error: result.meshError ?? 'The FEM mesh export failed.',
                ...(result.warnings !== undefined ? { warnings: result.warnings } : {})
            };
        }

        const assessment = assessFestimMeshQuality(result.meshReport);
        if (assessment.empty) {
            return {
                success: false,
                error: assessment.warnings[0] ?? 'The mesh contains no volume elements; there is nothing to hand to FESTIM.',
                warnings: assessment.warnings,
                assessment
            };
        }
        const handoff = buildFestimMeshHandoff(sourcePath, result);
        if (handoff.handoff === undefined) {
            return {
                success: false,
                error: handoff.error ?? 'The FEM mesh export did not produce an XDMF pair.',
                ...(handoff.warnings !== undefined ? { warnings: handoff.warnings } : {}),
                assessment,
                buildResult: result,
                sourcePath
            };
        }
        const warnings = uniqueWarnings([
            result.warnings,
            result.meshWarnings,
            assessment.warnings,
            handoff.warnings,
            handoff.handoff.warnings
        ]);
        return {
            success: true,
            handoff: handoff.handoff,
            manifestPath: festimMeshManifestPath(handoff.handoff),
            volumeFile: handoff.handoff.volumeFile,
            facetFile: handoff.handoff.facetFile,
            ...(warnings.length > 0 ? { warnings } : {}),
            assessment,
            buildResult: result,
            sourcePath
        };
    }

    /**
     * Build, write the manifest, and return the final payload. Never invokes a
     * FESTIM command: the caller owns cross-extension dispatch.
     */
    async export(request: FestimMeshExportRequest = {}): Promise<FestimMeshExportResult> {
        const outcome = await this.build(request);
        if (!outcome.success || outcome.handoff === undefined) {
            return {
                success: false,
                ...(outcome.warnings !== undefined ? { warnings: outcome.warnings } : {}),
                ...(outcome.volumeFile !== undefined ? { volumeFile: outcome.volumeFile } : {}),
                ...(outcome.facetFile !== undefined ? { facetFile: outcome.facetFile } : {}),
                error: outcome.error ?? 'The FEM mesh export did not produce a handoff.'
            };
        }
        const written = await this.writeManifest(outcome.handoff, outcome.buildResult);
        if (!written.ok) {
            return {
                success: false,
                ...(outcome.warnings !== undefined ? { warnings: outcome.warnings } : {}),
                volumeFile: outcome.volumeFile,
                facetFile: outcome.facetFile,
                error: written.error
            };
        }
        return {
            success: true,
            handoff: outcome.handoff,
            manifestPath: written.manifestPath,
            volumeFile: outcome.volumeFile,
            facetFile: outcome.facetFile,
            ...(outcome.warnings !== undefined ? { warnings: outcome.warnings } : {})
        };
    }

    /**
     * Merge the export artifacts into the CAD state and write the handoff
     * manifest beside the volume XDMF.
     */
    async writeManifest(
        handoff: NukeCadMeshHandoff,
        buildResult?: GeometryBuildResult
    ): Promise<{ ok: true; manifestPath: string } | { ok: false; error: string }> {
        const manifestPath = festimMeshManifestPath(handoff);
        try {
            await this.fileService.write(new URI(manifestPath), JSON.stringify(handoff, null, 2));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { ok: false, error: `Failed to write the FESTIM mesh manifest: ${message}` };
        }
        if (buildResult !== undefined) {
            this.recordBuildResult(buildResult);
        }
        return { ok: true, manifestPath };
    }

    /** Persist the export artifacts on the active CAD model, when one exists. */
    protected recordBuildResult(result: GeometryBuildResult): void {
        const model = this.stateManager.model;
        if (model === undefined) {
            return;
        }
        this.stateManager.setModel({
            ...model,
            result: {
                ...model.result,
                meshPath: result.meshPath,
                exodusPath: result.exodusPath,
                inpPath: result.inpPath,
                vtkPath: result.vtkPath,
                xdmfPath: result.xdmfPath,
                xdmfH5Path: result.xdmfH5Path,
                facetXdmfPath: result.facetXdmfPath,
                facetXdmfH5Path: result.facetXdmfH5Path,
                meshReportPath: result.meshReportPath,
                meshSuccess: result.meshSuccess,
                meshWarnings: result.meshWarnings,
                meshError: result.meshError,
                meshReport: result.meshReport
            }
        });
    }

    /** Validate and normalize the optional explicit URI. */
    private readRequestedUri(value: unknown): URI | undefined | string {
        if (value === undefined) {
            return undefined;
        }
        if (typeof value !== 'string' || value.trim().length === 0) {
            return 'uri must be a non-empty CAD document path.';
        }
        try {
            return requestedCadUri(value.trim());
        } catch {
            return `Invalid CAD document path: ${value}`;
        }
    }
}
