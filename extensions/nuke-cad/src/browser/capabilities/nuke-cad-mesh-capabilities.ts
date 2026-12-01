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
 * CAD mesh capabilities exposed through the nuke-core capability registry.
 *
 * `nuke.cad.meshForFestim` is the explicit mesh step of the CAD → FESTIM
 * handoff. It delegates to {@link FestimMeshExportService} (the same service
 * behind the dialog and the headless command), returns the neutral handoff,
 * and never imports or invokes FESTIM. The receiving import is a separate,
 * confirmed capability in FESTIM Studio.
 *
 * @module nuke-cad/browser/capabilities
 */

import { inject, injectable } from '@theia/core/shared/inversify';
import {
    NukeArtifact,
    NukeCapability,
    NukeCapabilityContribution,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeJsonSchema,
    NukeNextAction
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { deriveAnnotations } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { FestimMeshExportResult, FestimMeshExportService } from '../mesh/festim-mesh-export-service';
import { readCadMeshForFestimArgs } from '../mesh/festim-mesh-request';

/** Stable capability id; the command and the FESTIM handoff contract reuse the name. */
export const MESH_FOR_FESTIM_ID = 'nuke.cad.meshForFestim';

const CATEGORY = ['CAD', 'FESTIM'] as const;

const MESH_FOR_FESTIM_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        uri: {
            type: 'string',
            description: 'Absolute saved CAD document/script path. Defaults to the active CAD document or script model.'
        },
        options: {
            type: 'object',
            description: 'Mesh density, element order, and per-volume refinement overrides in model units.',
            properties: {
                meshSize: { type: 'number', description: 'Global target element size.' },
                meshMinSize: { type: 'number', description: 'Minimum element size.' },
                meshMaxSize: { type: 'number', description: 'Maximum element size.' },
                meshOrder: { type: 'integer', enum: [1, 2], description: 'Element order: 1 linear, 2 quadratic.' },
                regionMeshSizes: {
                    type: 'object',
                    description: 'Per-volume target sizes keyed by region-manifest volume name or selector.',
                    additionalProperties: { type: 'number' }
                }
            },
            additionalProperties: false
        },
        saveDirty: {
            type: 'boolean',
            default: false,
            description: 'Save a dirty saved document first. An unsaved document is always refused.'
        }
    },
    additionalProperties: false
};

const MESH_FOR_FESTIM_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        success: { type: 'boolean', description: 'Whether the FEM/XDMF pair and manifest were written.' },
        handoff: { type: 'object', description: 'Neutral CAD → FESTIM mesh handoff payload.' },
        manifestPath: { type: 'string', description: 'Absolute path of the written .festim-mesh.json manifest.' },
        volumeFile: { type: 'string', description: 'Absolute volume XDMF path.' },
        facetFile: { type: 'string', description: 'Absolute facet XDMF path.' },
        warnings: { type: 'array', items: { type: 'string' }, description: 'Advisory mesh and handoff warnings.' },
        error: { type: 'string', description: 'Failure reason when success is false.' }
    },
    required: ['success'],
    additionalProperties: false
};

/** Build the next-step hint without implying that a cross-extension action ran. */
function nextActionFor(manifestPath: string | undefined): NukeNextAction {
    return {
        capability: 'nuke.festim.importCadMesh',
        reason:
            'Pass the returned handoff (or the written manifest path) to the separate confirmed FESTIM import; meshing alone does not create or modify a FESTIM project.' +
            (manifestPath !== undefined ? ` Manifest: ${manifestPath}.` : '')
    };
}

/** Drop undefined optional fields so JSON results do not carry empty keys. */
function withoutUndefined<T extends object>(value: T): T {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (entry !== undefined) {
            result[key] = entry;
        }
    }
    return result as T;
}

/**
 * Register the CAD → FESTIM mesh capability. The capability is a confirmed
 * write with no undo token: the XDMF/manifest artifacts are the stable result,
 * and FESTIM import is a separate user-confirmed step.
 */
@injectable()
export class NukeCadMeshCapabilities implements NukeCapabilityContribution {
    constructor(@inject(FestimMeshExportService) protected readonly exportService: FestimMeshExportService) {}

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        registry.register(this.meshForFestimCapability());
    }

    protected meshForFestimCapability(): NukeCapability {
        return {
            id: MESH_FOR_FESTIM_ID,
            title: 'Mesh CAD for FESTIM',
            description:
                'Build the active saved CAD document or script model as a FEM volume/facet XDMF pair and write the neutral FESTIM handoff manifest. This is the mesh step only; importing the handoff is a separate confirmed FESTIM action.',
            category: CATEGORY,
            inputSchema: MESH_FOR_FESTIM_INPUT_SCHEMA,
            outputSchema: MESH_FOR_FESTIM_OUTPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: false,
            when: () => true,
            examples: [
                {
                    description: 'Mesh the active CAD document with a 0.2 model-unit target size.',
                    input: { options: { meshSize: 0.2, meshOrder: 1 } }
                }
            ],
            invoke: async (input) => this.meshForFestim(input)
        };
    }

    protected async meshForFestim(input: unknown): Promise<NukeCapabilityResult> {
        const parsed = readCadMeshForFestimArgs(input === undefined ? {} : input);
        if (!parsed.ok) {
            return { ok: false, message: parsed.error };
        }
        let result: FestimMeshExportResult;
        try {
            result = await this.exportService.export(parsed.request);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            return { ok: false, message: `Meshing the CAD model for FESTIM failed: ${message}` };
        }

        const data = withoutUndefined({
            success: result.success,
            handoff: result.handoff,
            manifestPath: result.manifestPath,
            volumeFile: result.volumeFile,
            facetFile: result.facetFile,
            warnings: result.warnings,
            error: result.error
        });
        if (!result.success) {
            return {
                ok: false,
                message: result.error ?? 'Meshing the CAD model for FESTIM failed.',
                ...(result.warnings !== undefined ? { warnings: result.warnings } : {}),
                data
            };
        }

        const artifacts: NukeArtifact[] = [];
        if (result.volumeFile !== undefined) {
            artifacts.push({ kind: 'file', label: 'FEM volume XDMF', path: result.volumeFile });
        }
        if (result.facetFile !== undefined) {
            artifacts.push({ kind: 'file', label: 'FEM facet XDMF', path: result.facetFile });
        }
        if (result.manifestPath !== undefined) {
            artifacts.push({ kind: 'file', label: 'FESTIM mesh manifest', path: result.manifestPath });
        }
        const nextAction = nextActionFor(result.manifestPath);
        return {
            ok: true,
            message:
                'CAD mesh export completed. FESTIM import is a separate confirmed step: pass the returned handoff to nuke.festim.importCadMesh' +
                (result.manifestPath !== undefined ? `, or open ${result.manifestPath} in FESTIM Studio.` : '.'),
            data,
            artifacts,
            ...(result.warnings !== undefined ? { warnings: result.warnings } : {}),
            nextActions: [nextAction]
        };
    }
}
