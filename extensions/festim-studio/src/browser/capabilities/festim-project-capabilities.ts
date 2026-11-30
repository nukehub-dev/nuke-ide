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
 * FESTIM project creation, CAD mesh import, and CAD-to-project capabilities.
 *
 * All handlers are confirmation-gated writes. Paths, templates, and the
 * active-project guard are checked before any write; a saved project is
 * adopted only after the backend confirms the save, and an unsaved CAD
 * scaffold uses the dashboard's new-project path instead of claiming a save.
 *
 * `nuke.festim.createProjectFromCad` crosses into nuke-cad through the
 * `nuke.cad.meshForFestim` command id only. The mesh and the FESTIM save stay
 * two explicit steps: a mesh failure creates nothing, and a save failure after
 * a successful mesh reports the written handoff instead of claiming atomicity.
 *
 * @module festim-studio/browser/capabilities
 */

import * as path from 'path';
import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { ApplicationShell, WidgetManager } from '@theia/core/lib/browser';
import { CommandRegistry } from '@theia/core/lib/common/command';
import type { NukeCadMeshHandoff } from 'nuke-core/lib/common';
import { NUKE_CAD_MESH_FOR_FESTIM_COMMAND, isNukeCadMeshHandoff } from 'nuke-core/lib/common';
import type {
    NukeCapabilityContext,
    NukeCapabilityContribution,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeJsonSchema
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { deriveAnnotations } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { URI } from '@theia/core/lib/common/uri';
import { FileUri } from '@theia/core/lib/common/file-uri';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { buildFestimCadMeshProject } from '../../common/cad-mesh-import';
import { validateFestimState } from '../../common/festim-state-schema';
import { NewProjectRequest, buildNewProjectState } from '../../common/new-project';
import {
    FESTIM_PROJECT_TEMPLATE_DEFINITIONS,
    FestimProjectTemplateParameters,
    getFestimProjectTemplate,
    templateRequiresBundledMesh
} from '../../common/project-templates';
import {
    adoptSavedFestimProject,
    adoptUnsavedFestimProject,
    festimProjectCounts,
    festimValidationWarnings,
    materializeBundledFestimMesh,
    readFestimProjectTargetPath,
    readFestimWorkspaceFile,
    removeFestimMeshFiles,
    rewriteBundledMeshPaths,
    saveFestimProject,
    summarizeFestimValidation
} from '../festim-project-support';
import { FestimFrontendService } from '../festim-frontend-service';
import { FestimStateManager } from '../festim-state-manager';
import { FESTIM_DASHBOARD_WIDGET_ID } from '../widgets/festim-dashboard/dashboard-widget-id';
import { FestimActiveCase } from './festim-capabilities';

/** Write capability that creates a project from a template or blank state. */
export const CREATE_FESTIM_PROJECT = 'nuke.festim.createProject';

/**
 * Write capability that builds a scaffold from a CAD mesh handoff.
 *
 * The id also names the neutral `nuke.festim.importCadMesh` command in
 * `project-commands.ts`. They live in separate registries (capability vs
 * Theia command), so the same id intentionally describes the same operation
 * for chat and for nuke-cad's command-bus handoff.
 */
export const IMPORT_FESTIM_CAD_MESH = 'nuke.festim.importCadMesh';

/**
 * Confirmed write that meshes the active CAD document and creates the FESTIM
 * project in one capability.
 *
 * Internally this is the nuke-cad mesh step followed by the scaffold save; it
 * invokes `nuke.cad.meshForFestim` by command id and never imports nuke-cad.
 */
export const CREATE_FESTIM_PROJECT_FROM_CAD = 'nuke.festim.createProjectFromCad';

const VALIDATE_CASE = 'nuke.festim.validateCase';
const SUMMARIZE_CASE = 'nuke.festim.summarizeCase';

const TEMPLATE_IDS = ['blank', ...FESTIM_PROJECT_TEMPLATE_DEFINITIONS.map((template) => template.id)] as const;

const CREATE_PROJECT_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        name: { type: 'string', description: 'Project name stored in the project metadata.' },
        path: {
            type: 'string',
            description: 'Project file path ending in .nuke-festim; absolute or relative to the first workspace root.'
        },
        templateId: {
            type: 'string',
            enum: [...TEMPLATE_IDS],
            description: 'Template id, or blank for an empty schema state. Defaults to blank.'
        },
        parameters: {
            type: 'object',
            description: 'Finite numeric template parameter overrides keyed by parameter name.',
            additionalProperties: { type: 'number' }
        },
        replaceExisting: {
            type: 'boolean',
            description: 'Allow replacing a clean active project. A dirty project is always refused.'
        }
    },
    required: ['name', 'path'],
    additionalProperties: false
};

const CREATE_PROJECT_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        projectPath: { type: 'string', description: 'Absolute path of the saved project file.' },
        templateId: { type: 'string', description: 'Canonical template id used to build the project.' },
        counts: { type: 'object', description: 'Case input counts after creation.' },
        validation: {
            type: 'object',
            description: 'Schema validation counts for the created state.',
            properties: {
                valid: { type: 'boolean' },
                errors: { type: 'integer' },
                warnings: { type: 'integer' },
                info: { type: 'integer' }
            }
        },
        meshFiles: {
            type: 'object',
            description: 'Absolute bundled mesh paths for a template with a bundled mesh.',
            properties: {
                directory: { type: 'string' },
                volumeFile: { type: 'string' },
                facetFile: { type: 'string' }
            }
        }
    },
    required: ['projectPath', 'templateId', 'counts', 'validation']
};

const IMPORT_CAD_MESH_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        handoff: {
            type: 'object',
            description: 'NukeCadMeshHandoff payload returned by nuke-cad Mesh for FESTIM.'
        },
        manifestPath: {
            type: 'string',
            description: 'Absolute or workspace-relative <stem>.festim-mesh.json manifest path.'
        },
        projectPath: {
            type: 'string',
            description: 'Optional .nuke-festim target path. Omit to open an unsaved scaffold.'
        },
        replaceExisting: {
            type: 'boolean',
            description: 'Allow replacing a clean active project. A dirty project is always refused.'
        }
    },
    additionalProperties: false
};

const IMPORT_CAD_MESH_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        projectPath: { type: 'string', description: 'Saved project path; omitted for an unsaved scaffold.' },
        saved: { type: 'boolean', description: 'Whether the scaffold was written to projectPath.' },
        meshFiles: {
            type: 'object',
            properties: {
                volumeFile: { type: 'string' },
                facetFile: { type: 'string' }
            }
        },
        manifestPath: { type: 'string' },
        cadSource: { type: 'string', description: 'Display-only CAD source hint copied into the project.' },
        counts: { type: 'object' },
        validation: { type: 'object' }
    },
    required: ['saved', 'meshFiles', 'counts', 'validation']
};

const CREATE_PROJECT_FROM_CAD_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        projectPath: {
            type: 'string',
            description: 'Target .nuke-festim path; absolute or relative to the first workspace root.'
        },
        name: { type: 'string', description: 'Project name stored in the project metadata. Defaults to the CAD document stem.' },
        cadUri: { type: 'string', description: 'Saved CAD document path. Defaults to the active CAD document.' },
        meshOptions: {
            type: 'object',
            description:
                'Mesh density, order, and refinement options passed to nuke.cad.meshForFestim (meshSize, meshMinSize, meshMaxSize, meshOrder, regionMeshSizes).',
            additionalProperties: true
        },
        replaceExisting: {
            type: 'boolean',
            description: 'Allow replacing a clean active project. A dirty project is always refused.'
        },
        saveDirty: {
            type: 'boolean',
            description: 'Save a dirty saved CAD document before meshing. Defaults to false; no save dialog is opened.'
        }
    },
    required: ['projectPath'],
    additionalProperties: false
};

const CREATE_PROJECT_FROM_CAD_OUTPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        projectPath: { type: 'string', description: 'Target .nuke-festim path.' },
        saved: { type: 'boolean', description: 'Whether the project was saved and adopted.' },
        mesh: {
            type: 'object',
            description: 'CAD mesh step result. Paths are reported even when the later save fails.',
            properties: {
                handoff: { type: 'object', description: 'NukeCadMeshHandoff returned by nuke.cad.meshForFestim.' },
                manifestPath: { type: 'string' },
                volumeFile: { type: 'string' },
                facetFile: { type: 'string' },
                warnings: { type: 'array', items: { type: 'string' } },
                error: { type: 'string', description: 'Mesh step failure detail when success is false.' }
            }
        },
        counts: { type: 'object', description: 'Case input counts after the scaffold is built.' },
        validation: {
            type: 'object',
            properties: {
                valid: { type: 'boolean' },
                errors: { type: 'integer' },
                warnings: { type: 'integer' },
                info: { type: 'integer' }
            }
        },
        cadSource: { type: 'string', description: 'Display-only CAD source hint copied into the project.' }
    },
    required: ['projectPath', 'saved']
};

/** Dashboard method used to reveal the adopted project on the right tab. */
interface FestimTabHost {
    showTab(tabId: string): void;
}

/** Locally validated headless result of `nuke.cad.meshForFestim`. */
interface CadMeshStepSuccess {
    readonly handoff: NukeCadMeshHandoff;
    readonly manifestPath?: string;
    readonly volumeFile: string;
    readonly facetFile: string;
    readonly warnings: readonly string[];
}

/** Mesh-step failure with any paths the CAD step already wrote. */
interface CadMeshStepFailure {
    readonly message: string;
    readonly manifestPath?: string;
    readonly volumeFile?: string;
    readonly facetFile?: string;
    readonly warnings?: readonly string[];
}

/** Result of reading the cross-extension CAD mesh command result. */
type CadMeshStepResult = { ok: true; mesh: CadMeshStepSuccess } | ({ ok: false } & CadMeshStepFailure);

/** Read a structured capability input as a plain object. */
function readRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Extract a readable message from an unknown thrown value. */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Result of reading the optional numeric template parameters. */
type ParametersReadResult = { ok: true; parameters: FestimProjectTemplateParameters } | { ok: false; message: string };

/** Read the optional template parameters, rejecting non-finite values. */
function readParameters(value: unknown): ParametersReadResult {
    if (value === undefined) {
        return { ok: true, parameters: {} };
    }
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { ok: false, message: 'parameters must be an object of finite numeric template parameter values.' };
    }
    const parameters: Record<string, number> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (typeof entry !== 'number' || !Number.isFinite(entry)) {
            return { ok: false, message: `Template parameter "${key}" must be a finite number.` };
        }
        parameters[key] = entry;
    }
    return { ok: true, parameters };
}

/** Resolve the requested template id, defaulting to blank. */
function readTemplateId(record: Record<string, unknown>): { ok: true; templateId: string } | { ok: false; message: string } {
    const requested = typeof record.templateId === 'string' ? record.templateId.trim() : undefined;
    const templateId = requested && requested.length > 0 ? requested : 'blank';
    if (!(TEMPLATE_IDS as readonly string[]).includes(templateId)) {
        return { ok: false, message: `Unknown FESTIM template "${templateId}". Valid templates: ${TEMPLATE_IDS.join(', ')}.` };
    }
    if (templateId !== 'blank' && getFestimProjectTemplate(templateId) === undefined) {
        return { ok: false, message: `Unknown FESTIM template "${templateId}". Valid templates: ${TEMPLATE_IDS.join(', ')}.` };
    }
    return { ok: true, templateId };
}

/** Refuse a dirty active project and require an explicit replacement for a clean one. */
function activeProjectGuard(stateManager: FestimStateManager, replaceExisting: unknown): string | undefined {
    if (!stateManager.hasProject) {
        return undefined;
    }
    if (stateManager.isDirty) {
        return 'Save or discard the current FESTIM project first.';
    }
    if (replaceExisting !== true) {
        return 'A FESTIM project is already open. Set replaceExisting to true to replace it.';
    }
    return undefined;
}

/** Deduplicate warnings while preserving first-seen order. */
function dedupeWarnings(warnings: readonly string[]): string[] {
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const warning of warnings) {
        const trimmed = warning.trim();
        if (trimmed.length > 0 && !seen.has(trimmed)) {
            seen.add(trimmed);
            unique.push(trimmed);
        }
    }
    return unique;
}

/** Read the optional project name; when supplied it must not be blank. */
function readOptionalProjectName(value: unknown): { ok: true; name?: string } | { ok: false; message: string } {
    if (value === undefined) {
        return { ok: true };
    }
    if (typeof value !== 'string' || value.trim().length === 0) {
        return { ok: false, message: 'Project name must not be blank.' };
    }
    return { ok: true, name: value.trim() };
}

/** Resolve the saved CAD source from the neutral document or the legacy path. */
function activeCadSource(context: NukeCapabilityContext): string | undefined {
    const document = context.activeDocument;
    if (document?.kind === 'nuke-cad' && typeof document.path === 'string' && document.path.trim().length > 0) {
        return document.path.trim();
    }
    const legacy = context.activeCadDocument;
    return typeof legacy === 'string' && legacy.trim().length > 0 ? legacy.trim() : undefined;
}

/** Derive a default project name from the CAD document stem. */
function cadProjectName(cadSource: string | undefined): string {
    const base = cadSource?.split(/[\\/]/).pop()?.trim() ?? '';
    const stem = base.replace(/\.(nuke-cad|py|step|stp|brep)$/i, '').trim();
    return stem.length > 0 ? stem : 'CAD FESTIM project';
}

/** Read the warnings from a CAD mesh result without trusting its shape. */
function readCadMeshWarnings(value: unknown): string[] {
    if (!Array.isArray(value)) {
        return [];
    }
    return value
        .filter((warning): warning is string => typeof warning === 'string' && warning.trim().length > 0)
        .map((warning) => warning.trim());
}

/** Read a non-empty string field. */
function readNonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Validate the structured result of `nuke.cad.meshForFestim` locally.
 *
 * FESTIM knows only the command result contract, so a malformed or partial
 * payload is refused before any scaffold is built. A failed result still keeps
 * the paths and warnings the CAD step reported.
 */
function readCadMeshStepResult(value: unknown): CadMeshStepResult {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return { ok: false, message: 'The CAD mesh command did not return a result.' };
    }
    const record = value as Record<string, unknown>;
    const volumeFile = readNonEmptyString(record.volumeFile);
    const facetFile = readNonEmptyString(record.facetFile);
    const manifestPath = readNonEmptyString(record.manifestPath);
    const warnings = readCadMeshWarnings(record.warnings);
    const reportedPaths = {
        ...(manifestPath !== undefined ? { manifestPath } : {}),
        ...(volumeFile !== undefined ? { volumeFile } : {}),
        ...(facetFile !== undefined ? { facetFile } : {}),
        ...(warnings.length > 0 ? { warnings } : {})
    };
    if (record.success !== true) {
        return {
            ok: false,
            message: readNonEmptyString(record.error) ?? 'The CAD mesh step failed.',
            ...reportedPaths
        };
    }
    const handoff = record.handoff;
    if (!isNukeCadMeshHandoff(handoff)) {
        return { ok: false, message: 'The CAD mesh command did not return a complete handoff payload.', ...reportedPaths };
    }
    return {
        ok: true,
        mesh: {
            handoff,
            ...(manifestPath !== undefined ? { manifestPath } : {}),
            volumeFile: volumeFile ?? handoff.volumeFile,
            facetFile: facetFile ?? handoff.facetFile,
            warnings
        }
    };
}

/** True when a value exposes the dashboard's public tab switch. */
function isTabHost(value: unknown): value is FestimTabHost {
    return value !== null && typeof value === 'object' && typeof (value as { showTab?: unknown }).showTab === 'function';
}

/**
 * Register the project creation, CAD import, and CAD-to-project capabilities
 * with the nuke-core registry.
 */
@injectable()
export class FestimProjectCapabilities implements NukeCapabilityContribution {
    constructor(
        @inject(FestimStateManager) protected readonly stateManager: FestimStateManager,
        @inject(FestimFrontendService) protected readonly frontendService: FestimFrontendService,
        @inject(FileService) protected readonly fileService: FileService,
        @inject(FestimActiveCase) protected readonly activeCase: FestimActiveCase,
        @inject(CommandRegistry) protected readonly commands: CommandRegistry,
        @inject(WidgetManager) @optional() protected readonly widgetManager?: WidgetManager,
        @inject(ApplicationShell) @optional() protected readonly shell?: ApplicationShell
    ) {}

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        registry.register({
            id: CREATE_FESTIM_PROJECT,
            title: 'Create FESTIM project',
            description:
                'Create a blank or template .nuke-festim project at a workspace path, materialize the bundled mesh when needed, save it through the backend, and install it only after the save succeeds. Refuses a dirty project; existing files are never overwritten.',
            category: ['FESTIM', 'Project'],
            inputSchema: CREATE_PROJECT_INPUT_SCHEMA,
            outputSchema: CREATE_PROJECT_OUTPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: false,
            examples: [
                { description: 'Create a blank project at the workspace root.', input: { name: 'Pincell', path: 'pincell.nuke-festim' } },
                {
                    description: 'Create the first-wall benchmark with its bundled 3D mesh.',
                    input: { name: 'First wall', path: 'cases/first-wall.nuke-festim', templateId: 'first-wall-benchmark' }
                }
            ],
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.createProject(input, context)
        });

        registry.register({
            id: IMPORT_FESTIM_CAD_MESH,
            title: 'Import CAD mesh into FESTIM',
            description:
                'Build a FESTIM scaffold from a CAD mesh handoff payload or a .festim-mesh.json manifest. Saves and adopts a clean project when projectPath is supplied; otherwise opens an unsaved scaffold that still needs Save As. The scaffold intentionally reports its missing physics as warnings.',
            category: ['FESTIM', 'Project'],
            inputSchema: IMPORT_CAD_MESH_INPUT_SCHEMA,
            outputSchema: IMPORT_CAD_MESH_OUTPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: false,
            examples: [
                {
                    description: 'Import the handoff manifest written by Mesh for FESTIM into a saved project.',
                    input: { manifestPath: 'festim-meshes/component.festim-mesh.json', projectPath: 'component.nuke-festim' }
                },
                {
                    description: 'Open a CAD mesh as an unsaved scaffold to review first.',
                    input: { manifestPath: 'festim-meshes/component.festim-mesh.json' }
                }
            ],
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.importCadMesh(input, context)
        });

        registry.register({
            id: CREATE_FESTIM_PROJECT_FROM_CAD,
            title: 'Create FESTIM project from CAD',
            description:
                'Mesh the active saved CAD document with nuke.cad.meshForFestim, then build and save a tagged FESTIM scaffold at a workspace path. The mesh and the project save are two internal steps: a mesh failure creates nothing, and a save failure after a successful mesh reports the written handoff instead of claiming atomicity. Refuses a dirty FESTIM project and a dirty CAD document unless saveDirty is true; never opens a save dialog.',
            category: ['FESTIM', 'Project'],
            inputSchema: CREATE_PROJECT_FROM_CAD_INPUT_SCHEMA,
            outputSchema: CREATE_PROJECT_FROM_CAD_OUTPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: false,
            examples: [
                {
                    description: 'Mesh the active CAD document and create a saved FESTIM project from its handoff.',
                    input: { projectPath: 'cases/component.nuke-festim', meshOptions: { meshSize: 0.004, meshOrder: 1 } }
                },
                {
                    description: 'Mesh a specific saved CAD document and name the project explicitly.',
                    input: { projectPath: 'cases/armour.nuke-festim', cadUri: 'parts/armour.nuke-cad', name: 'Armour tile' }
                }
            ],
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.createProjectFromCad(input, context)
        });
    }

    /** Build, validate, save, and only then adopt a new project. */
    protected async createProject(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const name = typeof record.name === 'string' ? record.name.trim() : '';
        if (name.length === 0) {
            return { ok: false, message: 'Project name is required.' };
        }
        const template = readTemplateId(record);
        if (!template.ok) {
            return { ok: false, message: template.message };
        }
        const parameters = readParameters(record.parameters);
        if (!parameters.ok) {
            return { ok: false, message: parameters.message };
        }
        const target = await readFestimProjectTargetPath(record.path, context.workspaceRoots, this.fileService);
        if (!target.ok) {
            return { ok: false, message: target.message };
        }
        const guard = activeProjectGuard(this.stateManager, record.replaceExisting);
        if (guard !== undefined) {
            return { ok: false, message: guard };
        }

        const request: NewProjectRequest = {
            templateId: template.templateId as NewProjectRequest['templateId'],
            name,
            parameters: parameters.parameters
        };
        const state = buildNewProjectState(request);
        const warnings: string[] = [];
        let meshFiles: { directory: string; volumeFile: string; facetFile: string } | undefined;
        let createdFiles: readonly string[] = [];

        if (templateRequiresBundledMesh(template.templateId)) {
            const root = context.workspaceRoots[0];
            if (root === undefined) {
                return { ok: false, message: 'Creating a template with a bundled mesh needs an open workspace to copy it into.' };
            }
            const materialized = await materializeBundledFestimMesh(this.fileService, FileUri.create(root), template.templateId);
            if (!materialized.ok) {
                return { ok: false, message: materialized.message };
            }
            createdFiles = materialized.mesh.createdFiles;
            meshFiles = {
                directory: materialized.mesh.directory,
                volumeFile: materialized.mesh.volumeFile,
                facetFile: materialized.mesh.facetFile
            };
            rewriteBundledMeshPaths(state, materialized.mesh);
            if (materialized.mesh.reusedFiles.length > 0) {
                warnings.push(`Reused the bundled mesh already present in ${materialized.mesh.directory}.`);
            }
        }

        const validationResult = validateFestimState(state);
        const validation = summarizeFestimValidation(validationResult);
        warnings.push(...festimValidationWarnings(validationResult, 'The new project'));

        const saved = await saveFestimProject(this.frontendService, state, target.projectPath);
        if (!saved.success) {
            await removeFestimMeshFiles(this.fileService, createdFiles);
            return { ok: false, message: saved.message };
        }

        adoptSavedFestimProject(this.stateManager, this.activeCase, state, target.projectPath);
        await this.revealDashboard(template.templateId === 'blank' ? 'mesh' : 'results');

        return {
            ok: true,
            message: `Created ${name} from the ${template.templateId} template at ${target.projectPath}.`,
            ...(warnings.length > 0 ? { warnings } : {}),
            data: {
                projectPath: target.projectPath,
                templateId: template.templateId,
                counts: festimProjectCounts(state),
                validation,
                ...(meshFiles !== undefined ? { meshFiles } : {})
            },
            nextActions: [
                {
                    capability: VALIDATE_CASE,
                    reason: 'Validate the new case before adding physics or starting a run.'
                },
                {
                    capability: SUMMARIZE_CASE,
                    reason: 'Summarize the created case and its mesh settings.'
                }
            ]
        };
    }

    /** Build the scaffold from a handoff or manifest and save/adopt it. */
    protected async importCadMesh(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const source = await this.readHandoffSource(record, context);
        if (!source.ok) {
            return { ok: false, message: source.message };
        }
        const guard = activeProjectGuard(this.stateManager, record.replaceExisting);
        if (guard !== undefined) {
            return { ok: false, message: guard };
        }

        let projectPath: string | undefined;
        if (record.projectPath !== undefined) {
            const target = await readFestimProjectTargetPath(record.projectPath, context.workspaceRoots, this.fileService);
            if (!target.ok) {
                return { ok: false, message: target.message };
            }
            projectPath = target.projectPath;
        }

        const { state, warnings } = buildFestimCadMeshProject(source.handoff);
        const warningsOut = [...warnings];
        const validationResult = validateFestimState(state);
        const validation = summarizeFestimValidation(validationResult);
        warningsOut.push(...festimValidationWarnings(validationResult, 'The CAD scaffold'));

        if (projectPath !== undefined) {
            const saved = await saveFestimProject(this.frontendService, state, projectPath);
            if (!saved.success) {
                return { ok: false, message: saved.message };
            }
            adoptSavedFestimProject(this.stateManager, this.activeCase, state, projectPath);
        } else {
            adoptUnsavedFestimProject(this.stateManager, this.activeCase, state);
            warningsOut.push('The CAD scaffold is unsaved. Use Save As to choose a .nuke-festim project path before running.');
        }

        await this.revealDashboard('mesh');
        const saved = projectPath !== undefined;
        return {
            ok: true,
            message: saved
                ? `Imported the CAD mesh into ${projectPath}. Review the scaffold warnings before running.`
                : 'Opened the CAD mesh as an unsaved FESTIM scaffold. Review it, then Save As before running.',
            ...(warningsOut.length > 0 ? { warnings: warningsOut } : {}),
            data: {
                projectPath,
                saved,
                meshFiles: { volumeFile: source.handoff.volumeFile, facetFile: source.handoff.facetFile },
                ...(source.manifestPath !== undefined ? { manifestPath: source.manifestPath } : {}),
                ...(source.handoff.sourceDocument !== undefined ? { cadSource: source.handoff.sourceDocument } : {}),
                counts: festimProjectCounts(state),
                validation,
                warnings: warningsOut
            },
            nextActions: [
                {
                    capability: VALIDATE_CASE,
                    reason: 'Review the scaffold findings and assign the missing materials and boundary conditions.'
                },
                {
                    capability: SUMMARIZE_CASE,
                    reason: 'Summarize the imported mesh, subdomains, and materials.'
                }
            ]
        };
    }

    /**
     * Mesh the active saved CAD document and create the FESTIM project.
     *
     * The CAD step is resolved through the command id only; FESTIM never
     * imports nuke-cad. The mesh result is validated and its XDMF paths are
     * checked against the workspace before the scaffold is built, so a partial
     * or rogue result cannot make the project reference files outside it.
     */
    protected async createProjectFromCad(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        const record = readRecord(input);
        const name = readOptionalProjectName(record.name);
        if (!name.ok) {
            return { ok: false, message: name.message };
        }
        if (record.cadUri !== undefined && (typeof record.cadUri !== 'string' || record.cadUri.trim().length === 0)) {
            return { ok: false, message: 'cadUri must be a non-empty CAD document path.' };
        }
        if (
            record.meshOptions !== undefined &&
            (record.meshOptions === null || typeof record.meshOptions !== 'object' || Array.isArray(record.meshOptions))
        ) {
            return { ok: false, message: 'meshOptions must be an object.' };
        }
        if (record.saveDirty !== undefined && typeof record.saveDirty !== 'boolean') {
            return { ok: false, message: 'saveDirty must be a boolean.' };
        }

        const target = await readFestimProjectTargetPath(record.projectPath, context.workspaceRoots, this.fileService);
        if (!target.ok) {
            return { ok: false, message: target.message };
        }
        const guard = activeProjectGuard(this.stateManager, record.replaceExisting);
        if (guard !== undefined) {
            return { ok: false, message: guard };
        }
        if (this.commands.getCommand(NUKE_CAD_MESH_FOR_FESTIM_COMMAND) === undefined) {
            return {
                ok: false,
                message: 'CAD meshing is unavailable; export the handoff and import it from the Mesh tab.'
            };
        }

        const requestedCadUri = typeof record.cadUri === 'string' ? record.cadUri.trim() : undefined;
        const cadSource = requestedCadUri ?? activeCadSource(context);
        if (cadSource === undefined) {
            return {
                ok: false,
                message:
                    'No saved CAD document is active. Open a saved .nuke-cad document in nuke-cad, or pass cadUri, before creating a FESTIM project from CAD.'
            };
        }
        const cadFile = await readFestimWorkspaceFile(cadSource, 'CAD document path', context.workspaceRoots, this.fileService);
        if (!cadFile.ok) {
            return { ok: false, message: cadFile.message };
        }

        const saveDirty = record.saveDirty === true;
        const focusedCad = context.activeDocument?.kind === 'nuke-cad' ? context.activeDocument : undefined;
        if (focusedCad?.dirty === true) {
            if (focusedCad.path !== cadFile.filePath) {
                return {
                    ok: false,
                    message: 'The active CAD document has unsaved changes. Save it in nuke-cad before meshing a different CAD document.'
                };
            }
            if (!saveDirty) {
                return {
                    ok: false,
                    message:
                        'The active CAD document has unsaved changes. Save it in nuke-cad, or set saveDirty to true to save it before meshing.'
                };
            }
        }

        let raw: unknown;
        try {
            raw = await this.commands.executeCommand(NUKE_CAD_MESH_FOR_FESTIM_COMMAND, {
                uri: cadFile.filePath,
                ...(record.meshOptions !== undefined ? { options: record.meshOptions } : {}),
                saveDirty
            });
        } catch (error) {
            return this.cadMeshFailure(target.projectPath, errorMessage(error));
        }
        const step = readCadMeshStepResult(raw);
        if (!step.ok) {
            return this.cadMeshFailure(target.projectPath, step.message, step);
        }

        const volume = await readFestimWorkspaceFile(step.mesh.volumeFile, 'handoff.volumeFile', context.workspaceRoots, this.fileService);
        if (!volume.ok) {
            return this.cadMeshFailure(target.projectPath, volume.message, step.mesh);
        }
        const facet = await readFestimWorkspaceFile(step.mesh.facetFile, 'handoff.facetFile', context.workspaceRoots, this.fileService);
        if (!facet.ok) {
            return this.cadMeshFailure(target.projectPath, facet.message, step.mesh);
        }
        const handoff: NukeCadMeshHandoff = {
            ...step.mesh.handoff,
            volumeFile: volume.filePath,
            facetFile: facet.filePath
        };

        const { state, warnings: scaffoldWarnings } = buildFestimCadMeshProject(handoff);
        const projectName = name.name ?? cadProjectName(cadFile.filePath);
        state.metadata.name = projectName;
        if (state.mesh[0] !== undefined) {
            state.mesh[0].name = projectName;
        }
        if (state.cadSource === undefined) {
            state.cadSource = handoff.sourceDocument ?? cadFile.filePath;
        }
        const meshWarnings = dedupeWarnings([...step.mesh.warnings, ...(handoff.warnings ?? [])]);
        const validationResult = validateFestimState(state);
        const validation = summarizeFestimValidation(validationResult);
        const warningsOut = dedupeWarnings([
            ...meshWarnings,
            ...scaffoldWarnings,
            ...festimValidationWarnings(validationResult, 'The CAD scaffold')
        ]);
        const counts = festimProjectCounts(state);
        const cadSourceOut = state.cadSource;
        const mesh = {
            handoff,
            ...(step.mesh.manifestPath !== undefined ? { manifestPath: step.mesh.manifestPath } : {}),
            volumeFile: volume.filePath,
            facetFile: facet.filePath,
            ...(meshWarnings.length > 0 ? { warnings: meshWarnings } : {})
        };

        const saved = await saveFestimProject(this.frontendService, state, target.projectPath);
        if (!saved.success) {
            return {
                ok: false,
                message: `The CAD mesh and handoff were written, but the FESTIM project was not saved or adopted: ${saved.message} The previous FESTIM project is unchanged.`,
                warnings: dedupeWarnings([...warningsOut, 'The CAD mesh and handoff remain on disk; no FESTIM project was adopted.']),
                data: {
                    projectPath: target.projectPath,
                    saved: false,
                    mesh,
                    counts,
                    validation,
                    ...(cadSourceOut !== undefined ? { cadSource: cadSourceOut } : {})
                }
            };
        }

        adoptSavedFestimProject(this.stateManager, this.activeCase, state, target.projectPath);
        await this.revealDashboard('mesh');
        return {
            ok: true,
            message: `Created ${state.metadata.name} from the CAD mesh at ${target.projectPath}. Review the scaffold warnings before running.`,
            ...(warningsOut.length > 0 ? { warnings: warningsOut } : {}),
            data: {
                projectPath: target.projectPath,
                saved: true,
                mesh,
                counts,
                validation,
                ...(cadSourceOut !== undefined ? { cadSource: cadSourceOut } : {})
            },
            nextActions: [
                {
                    capability: VALIDATE_CASE,
                    reason: 'Review the scaffold findings and assign the missing materials and boundary conditions.'
                },
                {
                    capability: SUMMARIZE_CASE,
                    reason: 'Summarize the created mesh, subdomains, and materials.'
                }
            ]
        };
    }

    /** Report a mesh-step failure without creating or adopting a project. */
    protected cadMeshFailure(
        projectPath: string,
        message: string,
        written?: Pick<CadMeshStepFailure, 'manifestPath' | 'volumeFile' | 'facetFile' | 'warnings'>
    ): NukeCapabilityResult {
        const paths = [written?.manifestPath, written?.volumeFile, written?.facetFile].filter(
            (value): value is string => value !== undefined
        );
        const warnings = dedupeWarnings(written?.warnings ?? []);
        const pathNote = paths.length > 0 ? ` CAD files already written: ${paths.join(', ')}.` : '';
        return {
            ok: false,
            message: `The CAD mesh step failed: ${message}${pathNote} No FESTIM project was created or adopted.`,
            ...(warnings.length > 0 ? { warnings } : {}),
            data: {
                projectPath,
                saved: false,
                mesh: {
                    ...(written?.manifestPath !== undefined ? { manifestPath: written.manifestPath } : {}),
                    ...(written?.volumeFile !== undefined ? { volumeFile: written.volumeFile } : {}),
                    ...(written?.facetFile !== undefined ? { facetFile: written.facetFile } : {}),
                    ...(warnings.length > 0 ? { warnings } : {}),
                    error: message
                }
            }
        };
    }

    /**
     * Resolve exactly one input source: an inline handoff or a manifest file.
     * Geometry paths are workspace files; the payload shape is re-checked after
     * parsing so a malformed manifest never reaches the scaffold builder.
     */
    protected async readHandoffSource(
        record: Record<string, unknown>,
        context: NukeCapabilityContext
    ): Promise<{ ok: true; handoff: NukeCadMeshHandoff; manifestPath?: string } | { ok: false; message: string }> {
        const hasHandoff = record.handoff !== undefined;
        const hasManifest = record.manifestPath !== undefined;
        if (hasHandoff && hasManifest) {
            return { ok: false, message: 'Provide either handoff or manifestPath, not both.' };
        }
        if (!hasHandoff && !hasManifest) {
            return { ok: false, message: 'Provide a CAD mesh handoff payload or a manifestPath.' };
        }

        let handoff: NukeCadMeshHandoff;
        let manifestPath: string | undefined;
        if (hasHandoff) {
            if (!isNukeCadMeshHandoff(record.handoff)) {
                return {
                    ok: false,
                    message: 'The CAD mesh handoff is incomplete. Mesh the CAD document again with "Mesh for FESTIM".'
                };
            }
            handoff = record.handoff;
        } else {
            const manifest = await readFestimWorkspaceFile(record.manifestPath, 'manifestPath', context.workspaceRoots, this.fileService);
            if (!manifest.ok) {
                return { ok: false, message: manifest.message };
            }
            manifestPath = manifest.filePath;
            try {
                const content = await this.fileService.readFile(new URI(manifest.filePath));
                const parsed: unknown = JSON.parse(content.value.toString());
                if (!isNukeCadMeshHandoff(parsed)) {
                    return { ok: false, message: `${path.basename(manifest.filePath)} is not a FESTIM mesh handoff manifest.` };
                }
                handoff = parsed;
            } catch (error) {
                return { ok: false, message: `Failed to read the CAD mesh manifest: ${errorMessage(error)}` };
            }
        }

        const volume = await readFestimWorkspaceFile(handoff.volumeFile, 'handoff.volumeFile', context.workspaceRoots, this.fileService);
        if (!volume.ok) {
            return { ok: false, message: volume.message };
        }
        const facet = await readFestimWorkspaceFile(handoff.facetFile, 'handoff.facetFile', context.workspaceRoots, this.fileService);
        if (!facet.ok) {
            return { ok: false, message: facet.message };
        }
        return {
            ok: true,
            handoff: { ...handoff, volumeFile: volume.filePath, facetFile: facet.filePath },
            ...(manifestPath !== undefined ? { manifestPath } : {})
        };
    }

    /** Reveal the dashboard on the requested tab after a successful adoption. */
    protected async revealDashboard(tab: 'mesh' | 'results'): Promise<void> {
        const widgetManager = this.widgetManager;
        const shell = this.shell;
        if (widgetManager === undefined || shell === undefined) {
            return;
        }
        try {
            const widget = await widgetManager.getOrCreateWidget(FESTIM_DASHBOARD_WIDGET_ID);
            await shell.addWidget(widget, { area: 'main' });
            await shell.activateWidget(widget.id);
            if (isTabHost(widget)) {
                widget.showTab(tab);
            }
        } catch {
            // Adoption already succeeded; revealing the dashboard is best-effort.
        }
    }
}
