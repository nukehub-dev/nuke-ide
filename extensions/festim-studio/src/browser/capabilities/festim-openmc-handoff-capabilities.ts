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
 * FESTIM OpenMC handoff capabilities.
 *
 * The read capability previews a handoff against the loaded case and returns a
 * change set for the descriptor/temperature edits; the write capability applies
 * the stored plan, adopts the returned state, and registers an in-memory undo.
 * Both never author raw `model.py` or shell commands, and the write capability
 * is never exposed through MCP.
 *
 * @module festim-studio/browser/capabilities
 */

import * as path from 'path';
import { injectable, inject, optional } from '@theia/core/shared/inversify';
import type {
    NukeCapabilityContext,
    NukeCapabilityContribution,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeChange,
    NukeJsonSchema,
    NukeJsonSchemaProperty
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { deriveAnnotations, isWithinWorkspace } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';
import { NukeUndoService } from 'nuke-core/lib/browser/capabilities/nuke-undo-service';
import type { FestimState } from '../../common/festim-state-schema';
import type {
    OpenMcHandoffApplyRequest,
    OpenMcHandoffCheckpoint,
    OpenMcHandoffMode,
    OpenMcHandoffPreviewRequest,
    OpenMcHandoffPreviewResult,
    OpenMcHandoffSpatialOptions,
    OpenMcHandoffTallyFilter
} from '../../common/festim-protocol';
import { FestimStateManager } from '../festim-state-manager';
import { FestimFrontendService } from '../festim-frontend-service';
import { FestimHandoffProposalService } from './festim-handoff-proposal-service';

/** Read capability id. */
export const PREVIEW_OPENMC_HANDOFF = 'nuke.festim.previewOpenMcHandoff';
/** Write capability id. */
export const APPLY_OPENMC_HANDOFF = 'nuke.festim.applyOpenMcHandoff';

const NO_CASE_MESSAGE = 'No FESTIM case loaded';
const PREVIEW_MISSING = 'This OpenMC handoff preview is missing or has expired. Preview again.';
const MAX_TALLY_FILTERS = 20;
const RAW_FILE_MESSAGE = 'Raw model.py and shell commands cannot be authored; preview a handoff from OpenMC data instead.';
const APPLY_CAPABILITY = APPLY_OPENMC_HANDOFF;

const TALLY_FILTER_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        tallyId: { type: 'integer', description: 'OpenMC tally id (omit for a synthetic value row).' },
        score: { type: 'string', description: 'Tally score; heating maps to a heat source, flux/absorption/fission/MT to particles.' },
        value: { type: 'number', description: 'Per-volume mean for a synthetic tally (omit to read the statepoint/project).' },
        volumeId: { type: 'integer', description: 'Target volume subdomain id (defaults to the first volume).' },
        speciesId: { type: 'integer', description: 'Target species id for particle sources (defaults to the first species).' },
        name: { type: 'string', description: 'Human-readable tally name.' }
    },
    additionalProperties: false
};

const CHECKPOINT_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        filename: { type: 'string', description: 'Project-relative FESTIM checkpoint file (.bp or .h5).' },
        name: { type: 'string', description: 'Stored function name (f for the heat solution).' },
        timestamp: { type: 'number', description: 'Stored checkpoint timestamp.' },
        backend: { type: 'string', enum: ['adios2', 'h5py'], description: 'Checkpoint storage backend.' },
        family: { type: 'string', description: 'Function-space family matching the written space.' },
        order: { type: 'integer', description: 'Function-space order matching the written space.' },
        meshId: { type: 'integer', description: 'Checkpoint mesh id; must equal the case mesh id for the same-mesh rule.' }
    },
    required: ['filename'],
    additionalProperties: false
};

const SPATIAL_SCHEMA: NukeJsonSchemaProperty = {
    type: 'object',
    properties: {
        tallyId: { type: 'integer', description: 'Mesh-filter tally id (defaults to the only detected mesh tally).' },
        score: { type: 'string', description: 'Tally score to map (defaults to the only score on the tally).' },
        speciesId: { type: 'integer', description: 'Target species id for particle sources (defaults to the first species).' },
        volumeId: { type: 'integer', description: 'Target volume subdomain id (defaults to the first volume).' },
        sourceRate: { type: 'number', description: 'OpenMC source rate in source particles per second (default 1).' },
        scale: {
            type: 'number',
            description: 'Explicit multiplier from tally-score units to the target field unit (default 1).'
        },
        perVolume: {
            type: 'boolean',
            description: 'Divide the tally score by each mesh element volume (OpenMC cm^3 -> m^3).'
        },
        unit: { type: 'string', description: 'Resulting source unit shown in the preview (required).' },
        meshTolerance: {
            type: 'number',
            description: 'Relative centroid tolerance for the same-mesh proof (default 1e-6).'
        },
        checkpointFilename: {
            type: 'string',
            description: 'Project-relative checkpoint file name (default openmc_source_<tally>_<score>.h5).'
        },
        checkpointName: { type: 'string', description: 'Stored DG0 function name (default openmc_source_<tally>).' },
        checkpointTimestamp: { type: 'number', description: 'Stored checkpoint timestamp (default 0).' },
        backend: { type: 'string', enum: ['adios2', 'h5py'], description: 'io4dolfinx checkpoint backend.' }
    },
    required: ['unit'],
    additionalProperties: false
};

const PREVIEW_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        mode: {
            type: 'string',
            enum: ['uniform', 'spatial'],
            description: 'Uniform per-volume means (default) or a same-mesh DG0 checkpoint field.'
        },
        spatial: SPATIAL_SCHEMA,
        openmcProjectPath: {
            type: 'string',
            description: 'Absolute path to an OpenMC .nuke-openmc project whose tally definitions are mapped.'
        },
        openmcStatepointPath: {
            type: 'string',
            description: 'Absolute path to an OpenMC statepoint .h5; reading it requires the openmc package.'
        },
        tallyFilter: {
            type: 'array',
            description: 'One to twenty tally selectors or synthetic per-volume values; omit to map every tally from the source.',
            maxItems: MAX_TALLY_FILTERS,
            items: TALLY_FILTER_SCHEMA
        },
        checkpoint: CHECKPOINT_SCHEMA,
        includeTritiumPreset: {
            type: 'boolean',
            description: 'Add the tritium generation preset (default true; spatial mode skips it).',
            default: true
        },
        workingDirectory: {
            type: 'string',
            description: 'Absolute workspace directory for the eventual apply; preview only plans paths.'
        }
    },
    additionalProperties: false
};

const APPLY_INPUT_SCHEMA: NukeJsonSchema = {
    type: 'object',
    properties: {
        proposalId: { type: 'string', description: 'Proposal id returned by nuke.festim.previewOpenMcHandoff.' },
        workingDirectory: {
            type: 'string',
            description: 'Absolute workspace directory that receives model.py and the patched project copy.'
        }
    },
    required: ['proposalId'],
    additionalProperties: false
};

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readNonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value);
}

/** Validate one workspace-scoped absolute path. */
function validateWorkspacePath(field: string, value: string | undefined, context: NukeCapabilityContext): string | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (!path.isAbsolute(value)) {
        return `${field} must be absolute.`;
    }
    if (!isWithinWorkspace(value, context.workspaceRoots)) {
        return `${field} must be inside the workspace.`;
    }
    return undefined;
}

/** Reject raw-file and shell inputs on a preview request. */
function rawFileError(record: Record<string, unknown>): string | undefined {
    if (record['state'] !== undefined) {
        return 'The active case is the handoff state; do not pass a state object.';
    }
    for (const key of ['modelPy', 'model_py', 'script', 'shell', 'command', 'exec']) {
        if (record[key] !== undefined) {
            return RAW_FILE_MESSAGE;
        }
    }
    return undefined;
}

/** Parse and validate one tally selector. */
function parseTallyFilter(value: unknown): OpenMcHandoffTallyFilter {
    const record = asRecord(value);
    if (Object.keys(record).length === 0) {
        throw new Error('Every tallyFilter entry must be an object with a tally id, value, or score.');
    }
    const filter: OpenMcHandoffTallyFilter = {};
    if (record['tallyId'] !== undefined) {
        if (!isPositiveInteger(record['tallyId'])) {
            throw new Error('tallyFilter.tallyId must be a positive integer.');
        }
        filter.tallyId = record['tallyId'];
    }
    if (record['score'] !== undefined) {
        const score = readNonEmptyString(record['score']);
        if (score === undefined) {
            throw new Error('tallyFilter.score must be a non-empty string.');
        }
        filter.score = score;
    }
    if (record['value'] !== undefined) {
        if (!isFiniteNumber(record['value'])) {
            throw new Error('tallyFilter.value must be a finite number.');
        }
        filter.value = record['value'];
    }
    if (record['volumeId'] !== undefined) {
        if (!isPositiveInteger(record['volumeId'])) {
            throw new Error('tallyFilter.volumeId must be a positive integer.');
        }
        filter.volumeId = record['volumeId'];
    }
    if (record['speciesId'] !== undefined) {
        if (!isPositiveInteger(record['speciesId'])) {
            throw new Error('tallyFilter.speciesId must be a positive integer.');
        }
        filter.speciesId = record['speciesId'];
    }
    if (record['name'] !== undefined) {
        const name = readNonEmptyString(record['name']);
        if (name === undefined) {
            throw new Error('tallyFilter.name must be a non-empty string.');
        }
        filter.name = name;
    }
    return filter;
}

/** Parse the optional checkpoint block. */
function parseCheckpoint(value: unknown): OpenMcHandoffCheckpoint {
    const record = asRecord(value);
    const filename = readNonEmptyString(record['filename']);
    if (filename === undefined) {
        throw new Error('checkpoint.filename is required.');
    }
    const checkpoint: OpenMcHandoffCheckpoint = { filename };
    if (record['name'] !== undefined) {
        const name = readNonEmptyString(record['name']);
        if (name === undefined) {
            throw new Error('checkpoint.name must be a non-empty string.');
        }
        checkpoint.name = name;
    }
    if (record['timestamp'] !== undefined) {
        if (!isFiniteNumber(record['timestamp']) || record['timestamp'] < 0) {
            throw new Error('checkpoint.timestamp must be a finite non-negative number.');
        }
        checkpoint.timestamp = record['timestamp'];
    }
    if (record['backend'] !== undefined) {
        if (record['backend'] !== 'adios2' && record['backend'] !== 'h5py') {
            throw new Error('checkpoint.backend must be adios2 or h5py.');
        }
        checkpoint.backend = record['backend'];
    }
    if (record['family'] !== undefined) {
        const family = readNonEmptyString(record['family']);
        if (family === undefined) {
            throw new Error('checkpoint.family must be a non-empty string.');
        }
        checkpoint.family = family;
    }
    if (record['order'] !== undefined) {
        if (!isFiniteNumber(record['order']) || !Number.isInteger(record['order']) || record['order'] < 0) {
            throw new Error('checkpoint.order must be a non-negative integer.');
        }
        checkpoint.order = record['order'];
    }
    if (record['meshId'] !== undefined) {
        if (!isPositiveInteger(record['meshId'])) {
            throw new Error('checkpoint.meshId must be a positive integer.');
        }
        checkpoint.meshId = record['meshId'];
    }
    return checkpoint;
}

/** Parse and validate the explicit spatial normalization block. */
function parseSpatial(value: unknown): OpenMcHandoffSpatialOptions {
    const record = asRecord(value);
    if (Object.keys(record).length === 0) {
        throw new Error('spatial must be an object with an explicit unit.');
    }
    const spatial: OpenMcHandoffSpatialOptions = {};
    for (const field of ['tallyId', 'speciesId', 'volumeId'] as const) {
        if (record[field] !== undefined) {
            if (!isPositiveInteger(record[field])) {
                throw new Error(`spatial.${field} must be a positive integer.`);
            }
            spatial[field] = record[field];
        }
    }
    if (record['score'] !== undefined) {
        const score = readNonEmptyString(record['score']);
        if (score === undefined) {
            throw new Error('spatial.score must be a non-empty string.');
        }
        spatial.score = score;
    }
    for (const field of ['sourceRate', 'scale', 'meshTolerance'] as const) {
        if (record[field] !== undefined) {
            if (!isFiniteNumber(record[field]) || record[field] <= 0) {
                throw new Error(`spatial.${field} must be a finite positive number.`);
            }
            spatial[field] = record[field];
        }
    }
    if (record['perVolume'] !== undefined) {
        if (typeof record['perVolume'] !== 'boolean') {
            throw new Error('spatial.perVolume must be a boolean.');
        }
        spatial.perVolume = record['perVolume'];
    }
    const unit = readNonEmptyString(record['unit']);
    if (unit === undefined) {
        throw new Error('spatial.unit is required; the handoff never guesses the result unit.');
    }
    spatial.unit = unit;
    if (record['checkpointFilename'] !== undefined) {
        const filename = readNonEmptyString(record['checkpointFilename']);
        if (filename === undefined) {
            throw new Error('spatial.checkpointFilename must be a non-empty string.');
        }
        spatial.checkpointFilename = filename;
    }
    if (record['checkpointName'] !== undefined) {
        const name = readNonEmptyString(record['checkpointName']);
        if (name === undefined) {
            throw new Error('spatial.checkpointName must be a non-empty string.');
        }
        spatial.checkpointName = name;
    }
    if (record['checkpointTimestamp'] !== undefined) {
        if (!isFiniteNumber(record['checkpointTimestamp']) || record['checkpointTimestamp'] < 0) {
            throw new Error('spatial.checkpointTimestamp must be a finite non-negative number.');
        }
        spatial.checkpointTimestamp = record['checkpointTimestamp'];
    }
    if (record['backend'] !== undefined) {
        if (record['backend'] !== 'adios2' && record['backend'] !== 'h5py') {
            throw new Error('spatial.backend must be adios2 or h5py.');
        }
        spatial.backend = record['backend'];
    }
    return spatial;
}

/** Build a validated preview request from capability input. */
export function buildHandoffCapabilityRequest(
    input: unknown,
    state: FestimState,
    context: NukeCapabilityContext
): { request: OpenMcHandoffPreviewRequest; workingDirectory?: string } {
    const record = asRecord(input);
    const rawError = rawFileError(record);
    if (rawError !== undefined) {
        throw new Error(rawError);
    }
    const openmcProjectPath = readNonEmptyString(record['openmcProjectPath']);
    const openmcStatepointPath = readNonEmptyString(record['openmcStatepointPath']);
    const workingDirectory = readNonEmptyString(record['workingDirectory']);
    for (const [field, value] of [
        ['openmcProjectPath', openmcProjectPath],
        ['openmcStatepointPath', openmcStatepointPath],
        ['workingDirectory', workingDirectory]
    ] as const) {
        const pathError = validateWorkspacePath(field, value, context);
        if (pathError !== undefined) {
            throw new Error(pathError);
        }
    }
    let tallyFilter: OpenMcHandoffTallyFilter | OpenMcHandoffTallyFilter[] | undefined;
    if (record['tallyFilter'] !== undefined) {
        const raw = record['tallyFilter'];
        const entries = Array.isArray(raw) ? raw : [raw];
        if (entries.length === 0 || entries.length > MAX_TALLY_FILTERS) {
            throw new Error(`tallyFilter must contain between 1 and ${MAX_TALLY_FILTERS} entries.`);
        }
        const parsed = entries.map(parseTallyFilter);
        tallyFilter = parsed;
    }
    const checkpoint = record['checkpoint'] !== undefined ? parseCheckpoint(record['checkpoint']) : undefined;
    const includeTritiumPreset = record['includeTritiumPreset'];
    if (includeTritiumPreset !== undefined && typeof includeTritiumPreset !== 'boolean') {
        throw new Error('includeTritiumPreset must be a boolean.');
    }
    let mode: OpenMcHandoffMode = 'uniform';
    if (record['mode'] !== undefined) {
        if (record['mode'] !== 'uniform' && record['mode'] !== 'spatial') {
            throw new Error('mode must be uniform or spatial.');
        }
        mode = record['mode'];
    }
    const spatial = record['spatial'] !== undefined ? parseSpatial(record['spatial']) : undefined;
    if (mode === 'spatial' && spatial === undefined) {
        throw new Error('spatial mode needs a spatial normalization object with an explicit unit.');
    }
    const request: OpenMcHandoffPreviewRequest = {
        state,
        mode,
        ...(openmcProjectPath !== undefined ? { openmcProjectPath } : {}),
        ...(openmcStatepointPath !== undefined ? { openmcStatepointPath } : {}),
        ...(tallyFilter !== undefined ? { tallyFilter } : {}),
        ...(checkpoint !== undefined ? { checkpoint } : {}),
        ...(spatial !== undefined ? { spatial } : {}),
        includeTritiumPreset: includeTritiumPreset ?? (mode === 'spatial' ? false : true),
        ...(workingDirectory !== undefined ? { workingDirectory } : {})
    };
    return { request, ...(workingDirectory !== undefined ? { workingDirectory } : {}) };
}

/** Build the preview change rows for the result card. */
function previewChanges(preview: OpenMcHandoffPreviewResult): NukeChange[] {
    const changes: NukeChange[] = [];
    for (const descriptor of preview.sourceDescriptors ?? []) {
        const kindLabel = descriptor.kind === 'heat' ? 'Heat source' : 'Particle source';
        const provenance =
            descriptor.source === 'tritium-preset'
                ? 'tritium preset'
                : descriptor.spatial === 'checkpoint-field'
                  ? `mesh-tally field ${descriptor.tallyId ?? '?'}${descriptor.score ? ` (${descriptor.score})` : ''}`
                  : `tally ${descriptor.tallyId ?? '?'}${descriptor.score ? ` (${descriptor.score})` : ''}`;
        changes.push({
            path: `sources.${descriptor.id}`,
            label: `${kindLabel} from ${provenance}`,
            kind: 'add',
            after: descriptor
        });
    }
    if (preview.temperaturePatch !== undefined) {
        changes.push({
            path: 'temperature',
            label: `Checkpoint temperature from ${String(preview.temperaturePatch['filename'] ?? 'the checkpoint')}`,
            kind: 'update',
            after: preview.temperaturePatch
        });
    }
    return changes;
}

/** One-line summary of the previewed work. */
function previewSummary(preview: OpenMcHandoffPreviewResult): string {
    const descriptors = preview.sourceDescriptors?.length ?? 0;
    const checkpoint = preview.temperaturePatch !== undefined ? ' and a checkpoint temperature' : '';
    if (preview.mode === 'spatial') {
        const elements = preview.spatial?.field?.elementCount ?? 0;
        return `${descriptors} spatial source field(s) across ${elements} mesh element(s)${checkpoint}`;
    }
    return `${descriptors} source descriptor(s)${checkpoint}`;
}

/**
 * Register the OpenMC handoff preview/apply capabilities.
 *
 * The preview is read-only and MCP-allowlisted; apply is a confirmed write and
 * is never MCP-allowlisted.
 */
@injectable()
export class FestimOpenMcHandoffCapabilities implements NukeCapabilityContribution {
    constructor(
        @inject(FestimStateManager) @optional() protected readonly stateManager?: FestimStateManager,
        @inject(FestimFrontendService) @optional() protected readonly frontendService?: FestimFrontendService,
        @inject(FestimHandoffProposalService) @optional() proposalService?: FestimHandoffProposalService,
        @inject(NukeUndoService) @optional() protected readonly undoService?: NukeUndoService
    ) {
        this.proposals = proposalService ?? new FestimHandoffProposalService();
    }

    private readonly proposals: FestimHandoffProposalService;

    registerCapabilities(registry: NukeCapabilityRegistry): void {
        registry.register({
            id: PREVIEW_OPENMC_HANDOFF,
            title: 'Preview OpenMC handoff',
            description:
                'Map OpenMC tallies from a workspace .nuke-openmc project or statepoint onto uniform-per-volume FESTIM ParticleSource/HeatSource descriptors, or a same-mesh unstructured mesh tally onto a DG0 checkpoint source field with explicit source rate, scale, and units. Plan a same-mesh checkpoint temperature and return the descriptor table and model.py patch without writing. Call this before the apply capability.',
            category: ['FESTIM', 'Sources'],
            inputSchema: PREVIEW_INPUT_SCHEMA,
            risk: 'read',
            annotations: deriveAnnotations('read'),
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.preview(input, context)
        });

        registry.register({
            id: APPLY_OPENMC_HANDOFF,
            title: 'Apply OpenMC handoff',
            description:
                'Apply a previewed OpenMC handoff by proposal id: write model.py and a patched .nuke-festim copy in the workspace, adopt the returned case state, and register an in-memory undo. Requires explicit confirmation.',
            category: ['FESTIM', 'Sources'],
            inputSchema: APPLY_INPUT_SCHEMA,
            risk: 'write',
            annotations: deriveAnnotations('write'),
            requiresConfirmation: true,
            undoable: true,
            when: (context) => context.workspaceRoots.length > 0,
            invoke: (input, context) => this.apply(input, context)
        });
    }

    protected async preview(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            if (context.workspaceRoots.length === 0) {
                return { ok: false, message: 'No workspace is open.' };
            }
            if (this.stateManager === undefined || this.frontendService === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            if (!this.stateManager.hasProject) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const state = this.stateManager.getState();
            const { request, workingDirectory } = buildHandoffCapabilityRequest(input, state, context);
            if (this.stateManager.projectPath !== undefined) {
                request.projectPath = this.stateManager.projectPath;
            }
            const preview = await this.frontendService.previewOpenMcHandoff(request);
            const descriptors = preview.sourceDescriptors ?? [];
            if (!preview.success) {
                const firstError = preview.findings.find((finding) => finding.severity === 'error');
                return {
                    ok: false,
                    message: preview.error ?? firstError?.message ?? 'The OpenMC handoff preview failed.',
                    data: { preview, findings: preview.findings }
                };
            }
            if (preview.findings.some((finding) => finding.severity === 'error')) {
                const firstError = preview.findings.find((finding) => finding.severity === 'error');
                return {
                    ok: false,
                    message: firstError?.message ?? 'The OpenMC handoff preview reported an error.',
                    data: { preview, findings: preview.findings }
                };
            }
            if (descriptors.length === 0 && preview.temperaturePatch === undefined) {
                return {
                    ok: false,
                    message: 'The preview mapped no sources and no checkpoint temperature. Add tally data or enable the tritium preset.',
                    data: { preview, findings: preview.findings }
                };
            }
            const changes = previewChanges(preview);
            const summary = previewSummary(preview);
            const proposal = this.proposals.create({
                request,
                state,
                preview,
                ...(workingDirectory !== undefined ? { workingDirectory } : {})
            });
            return {
                ok: true,
                message: `Previewed ${summary}.`,
                data: {
                    proposalId: proposal.id,
                    mode: preview.mode ?? 'uniform',
                    descriptors,
                    meshTallies: preview.meshTallies,
                    spatial: preview.spatial,
                    modelPyPatch: preview.modelPyPatch,
                    temperaturePatch: preview.temperaturePatch,
                    findings: preview.findings
                },
                changeSet: {
                    id: proposal.id,
                    title: 'OpenMC handoff',
                    summary,
                    changes,
                    applyCapability: APPLY_CAPABILITY
                },
                nextActions: [{ capability: APPLY_CAPABILITY, reason: 'Apply the previewed handoff after explicit confirmation.' }]
            };
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }

    protected async apply(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> {
        try {
            if (context.workspaceRoots.length === 0) {
                return { ok: false, message: 'No workspace is open.' };
            }
            if (this.stateManager === undefined || this.frontendService === undefined) {
                return { ok: false, message: NO_CASE_MESSAGE };
            }
            const record = asRecord(input);
            const proposalId = readNonEmptyString(record['proposalId']);
            if (proposalId === undefined) {
                return { ok: false, message: 'proposalId is required.' };
            }
            const proposal = this.proposals.get(proposalId);
            if (proposal === undefined) {
                return { ok: false, message: PREVIEW_MISSING };
            }
            const explicitDirectory = readNonEmptyString(record['workingDirectory']);
            const pathError = validateWorkspacePath('workingDirectory', explicitDirectory, context);
            if (pathError !== undefined) {
                return { ok: false, message: pathError };
            }
            const workingDirectory =
                explicitDirectory ??
                proposal.workingDirectory ??
                (this.stateManager.projectPath !== undefined ? path.dirname(this.stateManager.projectPath) : undefined);
            if (workingDirectory === undefined) {
                return {
                    ok: false,
                    message: 'Save the FESTIM case first or provide a workingDirectory inside the workspace.'
                };
            }
            const defaultPathError = validateWorkspacePath('workingDirectory', workingDirectory, context);
            if (defaultPathError !== undefined) {
                return { ok: false, message: defaultPathError };
            }
            const currentState = this.stateManager.getState();
            if (JSON.stringify(currentState) !== JSON.stringify(proposal.state)) {
                this.proposals.remove(proposal.id);
                return { ok: false, message: 'The FESTIM case changed since the preview; preview the handoff again.' };
            }
            const request: OpenMcHandoffApplyRequest = {
                ...proposal.request,
                workingDirectory,
                overwrite: true
            };
            const result = await this.frontendService.applyOpenMcHandoff(request);
            if (!result.success) {
                return {
                    ok: false,
                    message: result.error ?? 'The OpenMC handoff apply failed.',
                    data: { changedPaths: result.changedPaths, findings: result.findings }
                };
            }
            const stateApplied = result.state !== undefined;
            const stateManager = this.stateManager;
            if (result.state !== undefined) {
                stateManager.setState(result.state);
            }
            this.proposals.remove(proposal.id);
            const warnings = stateApplied
                ? []
                : ['The handoff wrote its files but did not return the updated case; open the patched copy.'];
            let undoToken: string | undefined;
            if (stateApplied && this.undoService !== undefined) {
                undoToken = this.undoService.register({
                    title: 'Undo OpenMC handoff',
                    undo: async () => {
                        stateManager.setState(proposal.state);
                        return { ok: true, message: 'Restored the FESTIM case before the OpenMC handoff.' };
                    }
                });
            }
            const artifacts = result.changedPaths.map((changedPath) => ({
                kind: 'file' as const,
                label: path.basename(changedPath),
                path: changedPath
            }));
            const response: NukeCapabilityResult = {
                ok: true,
                message: `Applied the OpenMC handoff: ${result.sourceDescriptors?.length ?? 0} source descriptor(s).`,
                data: {
                    proposalId: proposal.id,
                    mode: result.mode ?? 'uniform',
                    changedPaths: result.changedPaths,
                    sourceDescriptors: result.sourceDescriptors,
                    spatial: result.spatial,
                    stateApplied
                },
                warnings,
                artifacts,
                changeSet: {
                    id: proposal.id,
                    title: 'OpenMC handoff',
                    summary: previewSummary(proposal.preview),
                    changes: previewChanges(proposal.preview)
                },
                nextActions: [{ capability: 'nuke.festim.validateCase', reason: 'Validate the case after adopting the handoff state.' }]
            };
            return undoToken !== undefined ? { ...response, undoToken } : response;
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }
}
