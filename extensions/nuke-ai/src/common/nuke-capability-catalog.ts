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
 * Nuke Capability Catalog
 *
 * The static, reviewable description of every capability the AI surfaces
 * advertise: the NukeAI chat prompt and tool list, the read-only Nuke
 * Diagnostics tool list, and the external MCP allowlist. The live registry in
 * `nuke-core` still decides which entries are enabled at runtime; this catalog
 * only decides how each entry is advertised and which boundary may call it.
 *
 * @module nuke-ai/common
 */

/**
 * Domain that owns a cataloged capability. The known domains keep
 * autocomplete, while a new extension can add its own id without editing this
 * union.
 */
export type NukeCapabilityDomain = 'cad' | 'openmc' | 'visualizer' | (string & {});

/** Weakest accurate action risk for a cataloged capability. */
export type NukeCapabilityRisk = 'read' | 'write' | 'execute' | 'destructive';

/** One AI-facing capability and the consumers allowed to advertise it. */
export interface NukeCapabilityCatalogEntry {
    /** Stable dotted registry identifier, for example `nuke.cad.summarizeDocument`. */
    readonly id: string;
    /** Sanitized `nuke_*` name registered by the capability tool bridge. */
    readonly toolName: string;
    /** Short human label rendered in the system prompt. */
    readonly title: string;
    /** One concise line describing inputs, outputs, and side effects. */
    readonly summary: string;
    /** Owning domain extension. */
    readonly domain: NukeCapabilityDomain;
    /** Weakest accurate action risk. */
    readonly risk: NukeCapabilityRisk;
    /** True when NukeAI may advertise and call the tool. */
    readonly chat: boolean;
    /** Explicit external MCP allowlist entry; only `risk: 'read'` may set it. */
    readonly mcpReadOnly?: boolean;
    /** Stable position in the external MCP tool list; required when `mcpReadOnly` is true. */
    readonly mcpOrder?: number;
    /** Available to the read-only Nuke Diagnostics agent; only `risk: 'read'` may set it. */
    readonly diagnostics?: boolean;
}

/**
 * Every capability the AI surfaces know about. Chat entries stay in workflow
 * order; diagnostics-only entries follow them with `chat: false`.
 */
export const NUKE_CAPABILITY_CATALOG: readonly NukeCapabilityCatalogEntry[] = [
    {
        id: 'nuke.cad.summarizeDocument',
        toolName: 'nuke_cad_summarizeDocument',
        title: 'CAD document summary',
        summary:
            'Returns the active path, build success, solid/face/triangle counts, bounding box, warnings, selection, and manifest; pass `{ "includeSolids": true }` only for per-solid detail.',
        domain: 'cad',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 1,
        diagnostics: true
    },
    {
        id: 'nuke.cad.inspectSelection',
        toolName: 'nuke_cad_inspectSelection',
        title: 'CAD selection inspection',
        summary: 'Returns the primary solid, every selected solid, and hidden solid ids; pass no arguments.',
        domain: 'cad',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 2,
        diagnostics: true
    },
    {
        id: 'nuke.cad.diagnoseModel',
        toolName: 'nuke_cad_diagnoseModel',
        title: 'CAD model diagnosis',
        summary: 'Returns read-only build findings for the active document.',
        domain: 'cad',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 3,
        diagnostics: true
    },
    {
        id: 'nuke.cad.previewFeatureChange',
        toolName: 'nuke_cad_previewFeatureChange',
        title: 'CAD feature preview',
        summary:
            'Proposes scalar parameter edits (pad/pocket length, revolve/groove angle, fillet radius, chamfer distance, draft angle, pattern spacing/angle, shell thickness, blind-hole diameter/depth) on a saved document, validates them with a real build, and writes nothing.',
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.applyFeatureChange',
        toolName: 'nuke_cad_applyFeatureChange',
        title: 'CAD feature apply',
        summary:
            'Applies a previewed feature proposal by id, schedules the rebuild, and returns an undo token; requires explicit confirmation.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.listSketchDimensions',
        toolName: 'nuke_cad_listSketchDimensions',
        title: 'CAD sketch dimension list',
        summary: 'Returns the document path, document parameters, and per-sketch ids, names, datums, consumers, and dimensions.',
        domain: 'cad',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 31
    },
    {
        id: 'nuke.cad.previewSketchChange',
        toolName: 'nuke_cad_previewSketchChange',
        title: 'CAD sketch preview',
        summary:
            'Proposes one to eight edits to existing driving dimensions or document parameters referenced by one sketch, runs a real build, returns a proposal id, diff, and impact, and writes nothing.',
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.applySketchChange',
        toolName: 'nuke_cad_applySketchChange',
        title: 'CAD sketch apply',
        summary:
            'Applies a previewed sketch proposal by id in one atomic commit, rebuilds, and returns an undo token; requires explicit confirmation.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.previewTopologyChange',
        toolName: 'nuke_cad_previewTopologyChange',
        title: 'CAD topology preview',
        summary:
            'Proposes one to eight hole blind/through or pattern-count changes on existing features, runs a real build, and reports solid, face, triangle, added/removed/changed solid, named-region, and saved-OpenMC reference impact.',
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.applyTopologyChange',
        toolName: 'nuke_cad_applyTopologyChange',
        title: 'CAD topology apply',
        summary:
            'Applies a previewed topology proposal with `{ "proposalId", "acknowledgeRegionChanges": true }`, rebuilds, and returns an undo token; requires explicit confirmation and region acknowledgement.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.inspectImportSource',
        toolName: 'nuke_cad_inspectImportSource',
        title: 'CAD import source inspection',
        summary:
            "The user chooses the STEP/STP, IGES/IGS, or BREP file; a path is only a hint and an arbitrary workspace path opens the native picker unless it is in the document's own `<stem>.parts/` folder. Returns format, size, hash, units, and solids; rejects outside-root, symlink, unsupported-extension, and over-256-MiB sources.",
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.previewImportBodies',
        toolName: 'nuke_cad_previewImportBodies',
        title: 'CAD import body preview',
        summary:
            'Takes `{ sourcePath, strategy: "single" | "perSolid", label, solidIndexes, sourceUnit?, material? }` and creates a plan-only import proposal and CAD Edit Review panel; it never builds geometry, shows a ghost, or mutates the document.',
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.applyImportBodies',
        toolName: 'nuke_cad_applyImportBodies',
        title: 'CAD import body apply',
        summary:
            'Takes only `{ "proposalId" }`, re-inspects the same source, rejects a stale hash, size, selection, or plan, writes a backup, makes one `addImportBodies` commit, rebuilds, and returns an undo token; requires explicit confirmation.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.summarizeAssembly',
        toolName: 'nuke_cad_summarizeAssembly',
        title: 'CAD assembly summary',
        summary:
            'Returns the active document, grounded instances, part sources, placements, connectors, mates, selector solid ids, BOM quantities, and the overlap policy; use it before any assembly change and never guess an instance, part, or body id.',
        domain: 'cad',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 32
    },
    {
        id: 'nuke.cad.previewAssemblyChange',
        toolName: 'nuke_cad_previewAssemblyChange',
        title: 'CAD assembly preview',
        summary:
            'Proposes one to sixteen instance add, remove, or placement actions on an existing grounded assembly, runs a real candidate build, and reports placement rows, BOM count delta, exact overlap warnings, and whether `overlapCheck` is disabled.',
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.applyAssemblyChange',
        toolName: 'nuke_cad_applyAssemblyChange',
        title: 'CAD assembly apply',
        summary:
            'Takes only `{ "proposalId", "acknowledgeRegionChanges"? }`, re-runs the planner, rejects a stale proposal, writes a backup, commits one store batch, rebuilds, and returns an undo token; requires explicit confirmation and, only when the preview requested it, region acknowledgement.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.summarizeDrawing',
        toolName: 'nuke_cad_summarizeDrawing',
        title: 'CAD drawing summary',
        summary:
            'Returns the document path, drawing version, every sheet with its size and views, and every dimension with its view, visibility, and stale state; the title block is fixed and read-only.',
        domain: 'cad',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 33
    },
    {
        id: 'nuke.cad.previewDrawingChange',
        toolName: 'nuke_cad_previewDrawingChange',
        title: 'CAD drawing preview',
        summary:
            'Plans one to sixteen sheet-size, view display, or dimension-visibility actions on one existing sheet and writes nothing; it never builds geometry or shows a ghost.',
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.applyDrawingChange',
        toolName: 'nuke_cad_applyDrawingChange',
        title: 'CAD drawing apply',
        summary:
            'Takes only `{ "proposalId" }`, applies the stored drawing plan in one `applyDrawingChanges` commit, backs up, refreshes the Drawing Sheet, and returns an undo token; it never schedules a geometry rebuild. Requires explicit confirmation.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.listDocumentTemplates',
        toolName: 'nuke_cad_listDocumentTemplates',
        title: 'CAD document templates',
        summary: 'Lists the shipped document templates read-only and ungated.',
        domain: 'cad',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 34
    },
    {
        id: 'nuke.cad.prepareDocumentCreation',
        toolName: 'nuke_cad_prepareDocumentCreation',
        title: 'CAD document creation preview',
        summary:
            'Resolves typed template parameters, re-solves affected sketches, and real-builds a private candidate without installing it.',
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.createDocumentFromTemplate',
        toolName: 'nuke_cad_createDocumentFromTemplate',
        title: 'CAD document creation',
        summary:
            'Creates a fresh `.nuke-cad` at a workspace path from a prepared template; requires explicit confirmation, is undoable and card-only, and never overwrites an existing file.',
        domain: 'cad',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.cad.inspectScriptSource',
        toolName: 'nuke_cad_inspectScriptSource',
        title: 'CAD script source inspection',
        summary:
            'Returns the active saved `.py` path, bounded text and hash, imports, and whether a top-level `model` is assigned; it asks for confirmation because the script text is sent to the configured model provider.',
        domain: 'cad',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.cad.previewScriptChange',
        toolName: 'nuke_cad_previewScriptChange',
        title: 'CAD script preview',
        summary:
            'Requires the exact `baseScriptHash` and the full `proposedScript`; runs a bubblewrap + libseccomp sandbox build with no network or workspace access, returns a bounded diff and audit id, publishes no ghost, and never writes the source. The chat card has no Apply action.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.applyScriptChange',
        toolName: 'nuke_cad_applyScriptChange',
        title: 'CAD script apply',
        summary:
            'The model must direct the user to the CAD Edit Review panel, which holds the approval nonce, and must never claim it can apply a script from chat.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.exportDagmc',
        toolName: 'nuke_cad_exportDagmc',
        title: 'CAD DAGMC export',
        summary:
            'Rebuilds geometry and writes STEP, DAGMC, cache, and manifest files; summarize the active document first and use this only after an explicit export request.',
        domain: 'cad',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.cad.meshForFestim',
        toolName: 'nuke_cad_meshForFestim',
        title: 'CAD mesh for FESTIM',
        summary:
            'Meshes the active saved CAD document or script model into a FEM volume/facet XDMF pair and writes a `.festim-mesh.json` handoff; confirmed write, not undoable, never imports FESTIM or uses MCP.',
        domain: 'cad',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.summarizeProject',
        toolName: 'nuke_openmc_summarizeProject',
        title: 'OpenMC project summary',
        summary: 'Returns the project path, name, entity counts, and run settings without contacting the backend.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 4,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.summarizeSettings',
        toolName: 'nuke_openmc_summarizeSettings',
        title: 'OpenMC settings summary',
        summary:
            'Returns the run mode and the current value of every NukeAI-editable OpenMC settings path (null when unset); read it before previewing a settings change.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 15,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.summarizeSources',
        toolName: 'nuke_openmc_summarizeSources',
        title: 'OpenMC source inventory',
        summary:
            'Returns the run mode, fixed-source flag, and up to 50 read-only source rows with index, type, spatial/angle/time summaries, energy type, particle, and editability; resolve every index before previewing a source change.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 16,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.previewProjectMetadata',
        toolName: 'nuke_openmc_previewProjectMetadata',
        title: 'OpenMC project metadata preview',
        summary:
            'Validates proposed project name, description, and author edits and returns a `changeSet` diff without writing; preview before every metadata change.',
        domain: 'openmc',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openmc.summarizeMaterials',
        toolName: 'nuke_openmc_summarizeMaterials',
        title: 'OpenMC material inventory',
        summary:
            'Returns read-only material ids and types; material rows omit the nuclide list. Resolve every id before previewing an edit.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 5
    },
    {
        id: 'nuke.openmc.summarizeTallies',
        toolName: 'nuke_openmc_summarizeTallies',
        title: 'OpenMC tally inventory',
        summary: 'Returns read-only tally ids, names, scores, and filters; resolve every id before previewing an edit.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 6
    },
    {
        id: 'nuke.openmc.summarizeGeometry',
        toolName: 'nuke_openmc_summarizeGeometry',
        title: 'OpenMC geometry inventory',
        summary:
            'Returns read-only CSG surfaces/cells/universes/lattices and DAGMC volumes with material assignments plus geometry issues; resolve every id before previewing an edit.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 7
    },
    {
        id: 'nuke.openmc.validateProject',
        toolName: 'nuke_openmc_validateProject',
        title: 'OpenMC project validation',
        summary: 'Validates geometry, materials, settings, and tallies and reports issues by severity.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 8,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.diagnoseProject',
        toolName: 'nuke_openmc_diagnoseProject',
        title: 'OpenMC project diagnosis',
        summary: 'Adds read-only environment, cross-section, and DAGMC findings to validation.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 10,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.importCad',
        toolName: 'nuke_openmc_importCad',
        title: 'OpenMC CAD import',
        summary:
            'Imports a DAGMC model and region manifest into the active OpenMC project; requires an explicit import request and absolute workspace paths.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.createProject',
        toolName: 'nuke_openmc_createProject',
        title: 'OpenMC project creation',
        summary: 'Creates a project from a template; requires explicit confirmation and must not overwrite.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.previewSourceChange',
        toolName: 'nuke_openmc_previewSourceChange',
        title: 'OpenMC source preview',
        summary:
            'Validates independent fixed-source add/update/remove actions on a fixed-source run and returns a `changeSet` diff without writing; summarize first and never guess indexes.',
        domain: 'openmc',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openmc.applySourceChange',
        toolName: 'nuke_openmc_applySourceChange',
        title: 'OpenMC source apply',
        summary:
            'Applies a previewed source proposal by id, writes only `settings.sources`, and returns an undo token; requires explicit confirmation.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.applyProjectMetadata',
        toolName: 'nuke_openmc_applyProjectMetadata',
        title: 'OpenMC project metadata apply',
        summary:
            'Applies a previewed project metadata proposal by id; requires explicit confirmation and the id from the preview `changeSet`.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.exportPython',
        toolName: 'nuke_openmc_exportPython',
        title: 'OpenMC Python export',
        summary: 'Writes the model as Python; requires explicit confirmation and must not overwrite.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.previewSettings',
        toolName: 'nuke_openmc_previewSettings',
        title: 'OpenMC settings preview',
        summary:
            'Validates proposed run setting edits and returns a `changeSet` diff without writing; preview before every settings change.',
        domain: 'openmc',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openmc.applySettings',
        toolName: 'nuke_openmc_applySettings',
        title: 'OpenMC settings apply',
        summary: 'Applies a previewed settings proposal by id; requires an explicit apply request and the id from the preview `changeSet`.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.previewMaterialChange',
        toolName: 'nuke_openmc_previewMaterialChange',
        title: 'OpenMC material preview',
        summary: 'Validates material add/update/remove actions and returns a `changeSet` diff without writing.',
        domain: 'openmc',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openmc.applyMaterialChange',
        toolName: 'nuke_openmc_applyMaterialChange',
        title: 'OpenMC material apply',
        summary: 'Applies a previewed material proposal by id; requires explicit confirmation and the id from the preview `changeSet`.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.previewTallyChange',
        toolName: 'nuke_openmc_previewTallyChange',
        title: 'OpenMC tally preview',
        summary: 'Validates tally add/update/remove actions and returns a `changeSet` diff without writing.',
        domain: 'openmc',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openmc.applyTallyChange',
        toolName: 'nuke_openmc_applyTallyChange',
        title: 'OpenMC tally apply',
        summary: 'Applies a previewed tally proposal by id; requires explicit confirmation and the id from the preview `changeSet`.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.previewGeometryChange',
        toolName: 'nuke_openmc_previewGeometryChange',
        title: 'OpenMC geometry preview',
        summary:
            'Validates CSG surface/cell/universe/lattice actions and returns a `changeSet` without writing; summarize first and never guess ids.',
        domain: 'openmc',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openmc.applyGeometryChange',
        toolName: 'nuke_openmc_applyGeometryChange',
        title: 'OpenMC geometry apply',
        summary: 'Applies a previewed CSG proposal by id; requires explicit confirmation.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.previewDagmcChange',
        toolName: 'nuke_openmc_previewDagmcChange',
        title: 'OpenMC DAGMC preview',
        summary:
            'Validates DAGMC volume-material assignments and returns a `changeSet` without writing; summarize first and never guess ids.',
        domain: 'openmc',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openmc.applyDagmcChange',
        toolName: 'nuke_openmc_applyDagmcChange',
        title: 'OpenMC DAGMC apply',
        summary: 'Applies a previewed DAGMC proposal by id; requires explicit confirmation.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.runSimulation',
        toolName: 'nuke_openmc_runSimulation',
        title: 'OpenMC simulation run',
        summary:
            'Validates the project and starts an OpenMC run; requires an explicit run request and a valid environment, and never starts while validation reports errors.',
        domain: 'openmc',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.openmc.getRunStatus',
        toolName: 'nuke_openmc_getRunStatus',
        title: 'OpenMC run status',
        summary:
            'Reports whether a run is active and returns the log tail; never start, cancel, or restart a run while answering a status question.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 9,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.diagnoseRun',
        toolName: 'nuke_openmc_diagnoseRun',
        title: 'OpenMC run diagnosis',
        summary: "Triages the active run's log tail into read-only findings.",
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 11,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.explainRun',
        toolName: 'nuke_openmc_explainRun',
        title: 'OpenMC run explanation',
        summary:
            'Returns bounded, basename-redacted evidence from the active project latest statepoint: run status, k-effective with uncertainty and batch trend, entropy trend, active/inactive generations, capped tally results with relative errors, and warnings; read-only and never starts a run.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 35
    },
    {
        id: 'nuke.openmc.explainFinding',
        toolName: 'nuke_openmc_explainFinding',
        title: 'OpenMC finding explanation',
        summary:
            'Returns the matching project-validation or run-log finding with its cause, scope, affected count, available codes, and suggested fix; it re-reads diagnostics and never changes state.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 26,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.suggestFindingFix',
        toolName: 'nuke_openmc_suggestFindingFix',
        title: 'OpenMC finding-fix preview',
        summary:
            'Validates model-proposed schema edits for one OpenMC finding, scoped to its category, and returns a before/after changeSet with validation provenance; run-log, depletion, environment, and `dagmc-missing` findings are refused and it writes nothing.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 27
    },
    {
        id: 'nuke.openmc.applyFindingFix',
        toolName: 'nuke_openmc_applyFindingFix',
        title: 'OpenMC finding-fix apply',
        summary:
            'Applies a previewed OpenMC finding fix by proposal id, rejects stale and cross-scope proposals, and returns an undo token; requires explicit confirmation and is never exposed through MCP.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openmc.previewSetupPlan',
        toolName: 'nuke_openmc_previewSetupPlan',
        title: 'OpenMC setup plan preview',
        summary:
            'Plans settings, sources, materials, and tallies as one grouped changeSet, validates the full candidate once, and returns a plan id with per-scope steps; geometry, DAGMC, metadata, runs, creation, import, and export are refused and it writes nothing.',
        domain: 'openmc',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 28,
        diagnostics: true
    },
    {
        id: 'nuke.openmc.applySetupPlan',
        toolName: 'nuke_openmc_applySetupPlan',
        title: 'OpenMC setup plan apply',
        summary:
            'Applies a previewed OpenMC setup plan by plan id after confirmation, re-checks drift and validation, delegates each scope to its apply capability, and returns one plan-level undo token only on full success; partial and rolled-back steps are reported.',
        domain: 'openmc',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.viz.summarizeStatepoint',
        toolName: 'nuke_viz_summarizeStatepoint',
        title: 'Statepoint summary',
        summary: 'Returns batches, k-effective when present, and the tallies with their scores, nuclides, and mesh status.',
        domain: 'visualizer',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 12,
        diagnostics: true
    },
    {
        id: 'nuke.viz.diagnoseStatepoint',
        toolName: 'nuke_viz_diagnoseStatepoint',
        title: 'Statepoint diagnosis',
        summary: 'Triages loaded statepoint metadata (k-effective uncertainty, batches, tally coverage) without reading raw tally values.',
        domain: 'visualizer',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 13,
        diagnostics: true
    },
    {
        id: 'nuke.viz.openStatepoint',
        toolName: 'nuke_viz_openStatepoint',
        title: 'Statepoint viewer',
        summary: 'Opens or activates a statepoint viewer; requires an explicit open request and an absolute workspace path.',
        domain: 'visualizer',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.viz.captureView',
        toolName: 'nuke_viz_captureView',
        title: 'DAGMC viewport capture',
        summary:
            'Captures the active DAGMC viewer as a truthful image preview; describe what the preview shows and state its limitations, and do not claim the view represents data that was not captured.',
        domain: 'visualizer',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 14
    },
    {
        id: 'nuke.viz.compareStatepoints',
        toolName: 'nuke_viz_compareStatepoints',
        title: 'Statepoint comparison',
        summary:
            'Compares two absolute workspace statepoints by metadata (batches, generations, k-effective with uncertainty, tally ids) without loading either into the viewer.',
        domain: 'visualizer',
        risk: 'read',
        chat: false,
        diagnostics: true
    },
    {
        id: 'nuke.viz.analyzeTallySeries',
        toolName: 'nuke_viz_analyzeTallySeries',
        title: 'Tally series analysis',
        summary:
            'Aggregates one tally and score across one to fifty absolute workspace statepoints and reports per-step values, standard deviations, bin counts, and uncertainty findings; aggregate steps only.',
        domain: 'visualizer',
        risk: 'read',
        chat: false,
        diagnostics: true
    },
    {
        id: 'nuke.festim.createProject',
        toolName: 'nuke_festim_createProject',
        title: 'FESTIM project creation',
        summary:
            'Creates a blank or template .nuke-festim project at a workspace path, materializes the bundled 3D mesh, saves it, and adopts it only after the save; confirmed write, not undoable.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.importCadMesh',
        toolName: 'nuke_festim_importCadMesh',
        title: 'FESTIM CAD mesh import',
        summary:
            'Builds a FESTIM scaffold from a CAD mesh handoff or .festim-mesh.json manifest, saved when projectPath is supplied and otherwise unsaved until Save As; confirmed write.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.createProjectFromCad',
        toolName: 'nuke_festim_createProjectFromCad',
        title: 'FESTIM project from CAD',
        summary:
            'Meshes a saved CAD document and builds, saves, and adopts a tagged .nuke-festim scaffold in two internal steps; confirmed write, reports partial state, not undoable, and never MCP.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.summarizeCase',
        toolName: 'nuke_festim_summarizeCase',
        title: 'FESTIM case summary',
        summary:
            'Returns the active .nuke-festim path, input counts, and mesh and solver settings; pass an absolute workspace casePath to use another file.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 17,
        diagnostics: true
    },
    {
        id: 'nuke.festim.validateCase',
        toolName: 'nuke_festim_validateCase',
        title: 'FESTIM case validation',
        summary: 'Validates the active FESTIM case and reports schema and semantic findings with severity codes and fixes.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 18,
        diagnostics: true
    },
    {
        id: 'nuke.festim.getRunStatus',
        toolName: 'nuke_festim_getRunStatus',
        title: 'FESTIM run status',
        summary: 'Reports the run state for the case directory and returns a bounded log tail; never starts, cancels, or restarts a run.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 19
    },
    {
        id: 'nuke.festim.diagnoseRun',
        toolName: 'nuke_festim_diagnoseRun',
        title: 'FESTIM run diagnosis',
        summary: 'Triages the active run log tail into read-only, severity-coded findings with evidence.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 20,
        diagnostics: true
    },
    {
        id: 'nuke.festim.explainFinding',
        toolName: 'nuke_festim_explainFinding',
        title: 'FESTIM finding explanation',
        summary:
            'Returns the matching validation or run-log finding with its cause, suggested fix, and relevant state slice; never changes the case.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 23,
        diagnostics: true
    },
    {
        id: 'nuke.festim.summarizeRun',
        toolName: 'nuke_festim_summarizeRun',
        title: 'FESTIM run summary',
        summary:
            'Returns recorded run history, the latest CSV export summary, and a bounded log tail with triage findings; never starts, cancels, or changes a run.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 24,
        diagnostics: true
    },
    {
        id: 'nuke.festim.compareRuns',
        toolName: 'nuke_festim_compareRuns',
        title: 'FESTIM run comparison',
        summary:
            'Compares two recorded runs per export with deltas, relative change, missing rows, and a 5% tolerance flag; never changes state.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 25,
        diagnostics: true
    },
    {
        id: 'nuke.festim.explainCfdImport',
        toolName: 'nuke_festim_explainCfdImport',
        title: 'FESTIM CFD import explanation',
        summary:
            'Returns bounded evidence from the active CFD handoff preview (field ranges, D_eff derivation, patch mapping, same-mesh verification, findings) for explanation; never writes or imports.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 36
    },
    {
        id: 'nuke.festim.explainCadImport',
        toolName: 'nuke_festim_explainCadImport',
        title: 'FESTIM CAD import explanation',
        summary:
            'Returns bounded evidence from the last CAD mesh import (source document, region/surface tags with materials and roles, mesh quality, planned scaffold, warnings) for explanation; never meshes or writes.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 37
    },
    {
        id: 'nuke.festim.previewFestimChange',
        toolName: 'nuke_festim_previewFestimChange',
        title: 'FESTIM change preview',
        summary:
            'Validates proposed materials, species, boundary-condition, or settings edits and returns a changeSet without writing; never authors raw model.py or shell.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applyFestimChange',
        toolName: 'nuke_festim_applyFestimChange',
        title: 'FESTIM change apply',
        summary: 'Applies a previewed FESTIM change by proposal id and returns an undo token; requires explicit confirmation.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewMaterialChange',
        toolName: 'nuke_festim_previewMaterialChange',
        title: 'FESTIM material preview',
        summary: 'Validates material add/update/remove actions and returns a changeSet diff without writing; summarize first.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applyMaterialChange',
        toolName: 'nuke_festim_applyMaterialChange',
        title: 'FESTIM material apply',
        summary: 'Applies a previewed material proposal by id and returns an undo token; requires explicit confirmation.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewSpeciesChange',
        toolName: 'nuke_festim_previewSpeciesChange',
        title: 'FESTIM species preview',
        summary: 'Validates species add/update/remove actions and returns a changeSet diff without writing; summarize first.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applySpeciesChange',
        toolName: 'nuke_festim_applySpeciesChange',
        title: 'FESTIM species apply',
        summary: 'Applies a previewed species proposal by id and returns an undo token; requires explicit confirmation.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewBcChange',
        toolName: 'nuke_festim_previewBcChange',
        title: 'FESTIM boundary-condition preview',
        summary: 'Validates boundary-condition add/update/remove actions and returns a changeSet diff without writing; summarize first.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applyBcChange',
        toolName: 'nuke_festim_applyBcChange',
        title: 'FESTIM boundary-condition apply',
        summary: 'Applies a previewed boundary-condition proposal by id and returns an undo token; requires explicit confirmation.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewSettingsChange',
        toolName: 'nuke_festim_previewSettingsChange',
        title: 'FESTIM settings preview',
        summary: 'Validates solver settings edits and returns a changeSet diff without writing; preview before every settings change.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applySettingsChange',
        toolName: 'nuke_festim_applySettingsChange',
        title: 'FESTIM settings apply',
        summary: 'Applies a previewed settings proposal by id and returns an undo token; requires explicit confirmation.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewMeshChange',
        toolName: 'nuke_festim_previewMeshChange',
        title: 'FESTIM mesh preview',
        summary:
            'Validates mesh kind, XDMF files, tag names, vertices, graded refinement, and coordinate-system edits and returns a changeSet diff without writing; summarize first.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applyMeshChange',
        toolName: 'nuke_festim_applyMeshChange',
        title: 'FESTIM mesh apply',
        summary: 'Applies a previewed mesh proposal by id and returns an undo token; requires explicit confirmation.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewEnclosureChange',
        toolName: 'nuke_festim_previewEnclosureChange',
        title: 'FESTIM enclosure preview',
        summary:
            'Validates enclosure volume, gas species, temperature, surfaces, openings, and gas-constant edits and returns a changeSet diff without writing; summarize first.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applyEnclosureChange',
        toolName: 'nuke_festim_applyEnclosureChange',
        title: 'FESTIM enclosure apply',
        summary: 'Applies a previewed enclosure proposal by id and returns an undo token; requires explicit confirmation.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.suggestFindingFix',
        toolName: 'nuke_festim_suggestFindingFix',
        title: 'FESTIM finding-fix preview',
        summary:
            'Validates model-proposed schema edits for one validation finding, scoped to the finding category, and returns a before/after changeSet without writing; never authors raw model.py or shell.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 22
    },
    {
        id: 'nuke.festim.applyFindingFix',
        toolName: 'nuke_festim_applyFindingFix',
        title: 'FESTIM finding-fix apply',
        summary:
            'Applies a previewed finding fix by proposal id, rejects stale or cross-domain proposals, and returns an undo token; requires explicit confirmation.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewOpenMcHandoff',
        toolName: 'nuke_festim_previewOpenMcHandoff',
        title: 'OpenMC handoff preview',
        summary:
            'Maps OpenMC tallies from a workspace .nuke-openmc project or statepoint onto uniform-per-volume FESTIM sources, plans a same-mesh checkpoint temperature, and returns the descriptor table and model.py patch without writing.',
        domain: 'festim',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 21
    },
    {
        id: 'nuke.festim.applyOpenMcHandoff',
        toolName: 'nuke_festim_applyOpenMcHandoff',
        title: 'OpenMC handoff apply',
        summary:
            'Applies a previewed OpenMC handoff by proposal id: writes model.py and a patched .nuke-festim copy, adopts the returned case state, and returns an undo token; requires explicit confirmation and is never exposed through MCP.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewScopedChange',
        toolName: 'nuke_festim_previewScopedChange',
        title: 'FESTIM scoped-change preview',
        summary:
            'Validates one scope of sources, initial conditions, temperature, heat/coupled problems, drift, interfaces, manifolds, or exports and returns a before/after changeSet without writing; never authors raw model.py or shell.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applyScopedChange',
        toolName: 'nuke_festim_applyScopedChange',
        title: 'FESTIM scoped change applied',
        summary:
            'Applies a previewed scoped change by proposal id, rejects stale or cross-domain proposals, and returns an undo token; requires explicit confirmation and is never exposed through MCP.',
        domain: 'festim',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.festim.previewRunPlan',
        toolName: 'nuke_festim_previewRunPlan',
        title: 'FESTIM run-plan preview',
        summary:
            'Plans one local run or a bounded scalar sweep with processes, hosts, save behavior, environment, guards, and artifacts, returning a changeSet without writing or starting a solver.',
        domain: 'festim',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.festim.applyRunPlan',
        toolName: 'nuke_festim_applyRunPlan',
        title: 'FESTIM run-plan apply',
        summary:
            'Re-checks a previewed run or sweep plan and starts it through the existing Results queue after confirmation, where it stays visible and cancellable; confirmed execute, not undoable, never MCP, and refuses when the environment or guards fail.',
        domain: 'festim',
        risk: 'execute',
        chat: true
    },
    {
        id: 'nuke.openfoam.summarizeCase',
        toolName: 'nuke_openfoam_summarizeCase',
        title: 'OpenFOAM case summary',
        summary:
            'Summarizes the active .nuke-openfoam template, path, solver, mesh, run settings, nuclear-data zone names and group counts, and environment readiness without returning cross-section vectors.',
        domain: 'openfoam',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 38
    },
    {
        id: 'nuke.openfoam.validateCase',
        toolName: 'nuke_openfoam_validateCase',
        title: 'OpenFOAM case validation',
        summary:
            'Validates the active .nuke-openfoam draft or template parameters and returns stable openfoam.* findings with severity and counts.',
        domain: 'openfoam',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 39
    },
    {
        id: 'nuke.openfoam.getEnvironmentStatus',
        toolName: 'nuke_openfoam_getEnvironmentStatus',
        title: 'OpenFOAM environment status',
        summary:
            'Reports the last foamForNuclear toolchain probe: whether it ran, readiness, missing labels, and bounded findings; it never starts a probe.',
        domain: 'openfoam',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 40
    },
    {
        id: 'nuke.openfoam.getRunStatus',
        toolName: 'nuke_openfoam_getRunStatus',
        title: 'OpenFOAM run status',
        summary:
            'Reports the current or latest run state, phase, k-eff, power, residual count, start time, and a bounded log tail; never starts, cancels, or changes a run.',
        domain: 'openfoam',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 41
    },
    {
        id: 'nuke.openfoam.explainRun',
        toolName: 'nuke_openfoam_explainRun',
        title: 'OpenFOAM run explanation',
        summary: 'Explains the current run or an exact saved attempt or measurement using the evidenceId supplied by Results.',
        domain: 'openfoam',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 42
    },
    {
        id: 'nuke.openfoam.diagnoseRun',
        toolName: 'nuke_openfoam_diagnoseRun',
        title: 'OpenFOAM run diagnosis',
        summary:
            'Checks the run and log with severity-coded findings. Pass the evidenceId supplied by Results to diagnose a saved attempt.',
        domain: 'openfoam',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 43
    },
    {
        id: 'nuke.openfoam.readReview',
        toolName: 'nuke_openfoam_readReview',
        title: 'OpenFOAM review read',
        summary:
            'Returns one captured draft or saved-attempt review with stable finding ids, assessments, exact writes, and owned links; pass evidenceId and optional findingId.',
        domain: 'openfoam',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openfoam.readStudy',
        toolName: 'nuke_openfoam_readStudy',
        title: 'OpenFOAM study read',
        summary:
            'Returns one captured benchmark, sweep, or mesh-convergence study with bounded rows, units, exact write, criterion, method, and deterministic verdict; missing evidence stays unavailable.',
        domain: 'openfoam',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openfoam.previewRunPlan',
        toolName: 'nuke_openfoam_previewRunPlan',
        title: 'OpenFOAM run-plan preview',
        summary:
            'Returns an in-memory before/after run plan with target, blockers, candidate controls, scoped revision, and a Review in Studio link; writes nothing and never launches.',
        domain: 'openfoam',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openfoam.previewViewRecipe',
        toolName: 'nuke_openfoam_previewViewRecipe',
        title: 'OpenFOAM view-recipe preview',
        summary:
            'Validates an exact saved write, region, field/component, and clip, comparison, or chart view; returns a readable recipe and unavailable reasons with no viewer side effects.',
        domain: 'openfoam',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openfoam.previewTemplateParameters',
        toolName: 'nuke_openfoam_previewTemplateParameters',
        title: 'OpenFOAM parameter preview',
        summary:
            'Previews template and custom inputs, confirmed named boundary roles, or an unsaved blank draft with a change set and remaining findings.',
        domain: 'openfoam',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.openfoam.applyTemplateParameters',
        toolName: 'nuke_openfoam_applyTemplateParameters',
        title: 'OpenFOAM parameter apply',
        summary:
            'Applies a previewed OpenFOAM parameter edit by proposal id, rejects a stale preview, marks the project dirty, and returns a one-shot undo token; requires explicit confirmation.',
        domain: 'openfoam',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openfoam.createProject',
        toolName: 'nuke_openfoam_createProject',
        title: 'OpenFOAM project creation',
        summary:
            'Creates an unsaved .nuke-openfoam project from a buildable template, name, and parameter overrides; rejects reference-only templates, never builds or runs, and returns a one-shot undo token; requires explicit confirmation.',
        domain: 'openfoam',
        risk: 'write',
        chat: true
    },
    {
        id: 'nuke.openfoam.readSweep',
        toolName: 'nuke_openfoam_readSweep',
        title: 'OpenFOAM sweep summary',
        summary:
            'Returns the bounded saved-sweep plan, per-variant outcomes and metrics, counts, and saved verification definition for the active project; read-only and never measures or runs.',
        domain: 'openfoam',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 44
    },
    {
        id: 'nuke.openfoam.previewReadinessFixes',
        toolName: 'nuke_openfoam_previewReadinessFixes',
        title: 'OpenFOAM readiness-fix preview',
        summary:
            'Previews parameter fixes for current readiness findings (process caps, MPI fallbacks, time-step bounds) through the existing parameter-edit flow and returns manual guidance for toolchain issues; writes nothing.',
        domain: 'openfoam',
        risk: 'read',
        chat: true
    },
    {
        id: 'nuke.docs.search',
        toolName: 'nuke_docs_search',
        title: 'Documentation search',
        summary:
            'Searches the in-IDE docs for the current build and returns ranked title, docs path, bounded snippet, and score; read-only and never opens a page.',
        domain: 'docs',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 29,
        diagnostics: true
    },
    {
        id: 'nuke.docs.read',
        toolName: 'nuke_docs_read',
        title: 'Documentation read',
        summary:
            'Reads one `.md` docs route with an optional section and returns headings and bounded content; rejects paths outside the docs roots and never writes or opens a page.',
        domain: 'docs',
        risk: 'read',
        chat: true,
        mcpReadOnly: true,
        mcpOrder: 30,
        diagnostics: true
    }
] satisfies readonly NukeCapabilityCatalogEntry[];

/** All entries NukeAI may advertise, in workflow order. */
export const NUKE_CAPABILITY_TOOL_NAMES: readonly string[] = NUKE_CAPABILITY_CATALOG.filter((entry) => entry.chat).map(
    (entry) => entry.toolName
);

/** Stable dotted ids for the NukeAI tool list, in the same order as the tool names. */
export const NUKE_CAPABILITY_IDS: readonly string[] = NUKE_CAPABILITY_CATALOG.filter((entry) => entry.chat).map((entry) => entry.id);

/** Read-only capabilities explicitly available to the Nuke Diagnostics agent. */
export const NUKE_DIAGNOSTICS_CAPABILITY_IDS: readonly string[] = NUKE_CAPABILITY_CATALOG.filter((entry) => entry.diagnostics === true).map(
    (entry) => entry.id
);

/** Sanitized tool names for the Nuke Diagnostics agent, in catalog order. */
export const NUKE_DIAGNOSTICS_TOOL_NAMES: readonly string[] = NUKE_CAPABILITY_CATALOG.filter((entry) => entry.diagnostics === true).map(
    (entry) => entry.toolName
);

/** External MCP allowlist; only explicit `read` entries can cross the endpoint. */
export const MCP_READ_ONLY_CAPABILITY_IDS: readonly string[] = NUKE_CAPABILITY_CATALOG.filter(
    (entry) => entry.mcpReadOnly === true && entry.risk === 'read'
)
    .sort((left, right) => (left.mcpOrder ?? Number.MAX_SAFE_INTEGER) - (right.mcpOrder ?? Number.MAX_SAFE_INTEGER))
    .map((entry) => entry.id);

/** Entries grouped by action risk, preserving catalog order inside each group. */
export type NukeCapabilitiesByRisk = Record<NukeCapabilityRisk, readonly NukeCapabilityCatalogEntry[]>;

/** Group catalog entries by risk; diagnostics-only entries are included when present. */
export function groupNukeCapabilitiesByRisk(
    entries: readonly NukeCapabilityCatalogEntry[] = NUKE_CAPABILITY_CATALOG
): NukeCapabilitiesByRisk {
    const groups: Record<NukeCapabilityRisk, NukeCapabilityCatalogEntry[]> = {
        read: [],
        write: [],
        execute: [],
        destructive: []
    };
    for (const entry of entries) {
        groups[entry.risk].push(entry);
    }
    return groups;
}

/**
 * Validate catalog invariants that the derived lists rely on. Returns one
 * message per violation so tests can report every drift at once.
 */
export function validateNukeCapabilityCatalog(entries: readonly NukeCapabilityCatalogEntry[]): string[] {
    const errors: string[] = [];
    const ids = new Set<string>();
    const toolNames = new Set<string>();
    for (const entry of entries) {
        if (ids.has(entry.id)) {
            errors.push(`Duplicate capability id ${entry.id}.`);
        }
        ids.add(entry.id);
        if (toolNames.has(entry.toolName)) {
            errors.push(`Duplicate tool name ${entry.toolName}.`);
        }
        toolNames.add(entry.toolName);
        const expectedToolName = toNukeCapabilityToolName(entry.id);
        if (entry.toolName !== expectedToolName) {
            errors.push(`Tool name ${entry.toolName} must be the sanitized form of ${entry.id} (${expectedToolName}).`);
        }
        if (entry.mcpReadOnly === true && entry.risk !== 'read') {
            errors.push(`MCP allowlist entry ${entry.id} must be risk read, not ${entry.risk}.`);
        }
        if (entry.mcpReadOnly === true && entry.mcpOrder === undefined) {
            errors.push(`MCP allowlist entry ${entry.id} must declare an mcpOrder.`);
        }
        if (entry.mcpReadOnly !== true && entry.mcpOrder !== undefined) {
            errors.push(`Capability ${entry.id} declares mcpOrder without mcpReadOnly.`);
        }
        if (entry.diagnostics === true && entry.risk !== 'read') {
            errors.push(`Diagnostics entry ${entry.id} must be risk read, not ${entry.risk}.`);
        }
        if (entry.diagnostics === true && !entry.chat && entry.mcpReadOnly === true) {
            errors.push(`Diagnostics-only entry ${entry.id} must not be MCP allowlisted.`);
        }
    }
    return errors;
}

/** Convert a capability id to the provider-safe tool name registered by the bridge. */
export function toNukeCapabilityToolName(capabilityId: string): string {
    return capabilityId
        .replace(/[^A-Za-z0-9_-]+/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 128)
        .replace(/_+$/g, '');
}
