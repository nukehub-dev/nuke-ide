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
 * Visualizer recipe executor.
 *
 * Read-only view steps apply through the active viewer's existing Viewer
 * Settings/camera/probe surface. `open`, `compare`, and `capture` are
 * confirmation-gated in the caller and delegate to the existing
 * `nuke.viz.openStatepoint`, comparison workspace, and `nuke.viz.captureView`
 * contracts instead of touching files directly.
 *
 * The executor never mutates a statepoint, never runs a solver, and never puts
 * raw arrays or matrices into a result. Missing surfaces and unsupported
 * actions return explicit limitations instead of a fabricated success.
 *
 * @module nuke-visualizer/browser/ai
 */

import type { ApplicationShell, Widget } from '@theia/core/lib/browser';
import * as path from 'path';
import type {
    NukeCapabilityContext,
    NukeCapabilityRegistry,
    NukeCapabilityResult,
    NukeCapabilityContextService,
    NukePreview
} from 'nuke-core/lib/common/nuke-capability-protocol';
import { standardViewDirection } from '../viewer-core/orbit-controls';
import type { ClipAxis, ClipPlanesState } from '../viewer-core/clip-plane';
import type { ViewerSettingsSnapshot } from '../viewer-settings/viewer-settings-model';
import { isVisualizerViewSurface, type VisualizerViewSurface } from '../services/visualizer-ui-surface';
import {
    isVizRecipeWriteStep,
    previewVizRecipe,
    type VizCompareLayout,
    type VizRecipePreview,
    type VizRecipeStep,
    type VizRecipeStepPreview
} from './visualizer-recipes';

/** Execution status of one recipe step. */
export type VizRecipeStepStatus = 'applied' | 'skipped' | 'needs-confirmation' | 'unsupported' | 'failed';

/** One truthful step result. */
export interface VizRecipeStepResult {
    readonly index: number;
    readonly kind: VizRecipeStep['kind'];
    readonly status: VizRecipeStepStatus;
    readonly message: string;
    readonly limitations?: readonly string[];
    /** Truthful image preview for a capture step; never raw data arrays. */
    readonly preview?: NukePreview;
}

/** Complete execution result. */
export interface VizRecipeExecutionResult {
    readonly ok: boolean;
    readonly preview: VizRecipePreview;
    readonly steps: readonly VizRecipeStepResult[];
    readonly message: string;
}

/** One write-step confirmation request shown by the caller before applying. */
export interface VizWriteConfirmationRequest {
    readonly index: number;
    readonly step: VizRecipeStep;
    readonly summary: VizRecipeStepPreview;
}

/** Caller-owned confirmation; returning false skips the step. */
export type VizWriteConfirmation = (request: VizWriteConfirmationRequest) => boolean | Promise<boolean>;

/** Explicit inputs for tally-series analysis (the recipe step carries only a mode/metric). */
export interface VizSeriesAnalysisRequest {
    readonly files: readonly string[];
    readonly tallyId: number;
    readonly score?: string;
    readonly nuclide?: string;
    readonly statistic?: 'total' | 'mean' | 'max';
}

/** Execution options. Writes are never applied without `confirmWrite`. */
export interface VizRecipeExecutionOptions {
    readonly confirmWrite?: VizWriteConfirmation;
    readonly context?: NukeCapabilityContext;
    readonly seriesAnalysis?: VizSeriesAnalysisRequest;
}

/** Structural comparison-workspace surface used by the recipe executor. */
export interface VizRecipeComparisonResult {
    readonly ok: boolean;
    readonly paneCount: number;
    readonly message: string;
}

export interface VizRecipeComparisonHost {
    compareRecipeFiles(files: readonly string[], layout?: VizCompareLayout): Promise<VizRecipeComparisonResult>;
}

const OPEN_STATEPOINT = 'nuke.viz.openStatepoint';
const CAPTURE_VIEW = 'nuke.viz.captureView';
const DIAGNOSE_STATEPOINT = 'nuke.viz.diagnoseStatepoint';
const ANALYZE_TALLY_SERIES = 'nuke.viz.analyzeTallySeries';

/**
 * Apply a recipe against the active viewer.
 *
 * Validation runs first. Write steps require `options.confirmWrite`; without
 * it they are reported as `needs-confirmation` and nothing runs. The caller
 * owns the dialog and can return false to skip a step.
 */
export class VisualizerRecipeExecutor {
    constructor(
        protected readonly shell: ApplicationShell,
        protected readonly capabilities: NukeCapabilityRegistry,
        protected readonly contextService?: NukeCapabilityContextService,
        protected readonly comparison?: VizRecipeComparisonHost
    ) {}

    async execute(recipeInput: unknown, options: VizRecipeExecutionOptions = {}): Promise<VizRecipeExecutionResult> {
        const context = options.context ?? (await this.readContext());
        const preview = previewVizRecipe(recipeInput, { workspaceRoots: context.workspaceRoots });
        if (!preview.ok || preview.recipe === undefined) {
            return {
                ok: false,
                preview,
                steps: [],
                message: `Recipe is invalid: ${preview.errors[0] ?? 'unknown validation error'}`
            };
        }

        const steps: VizRecipeStepResult[] = [];
        for (let index = 0; index < preview.recipe.steps.length; index++) {
            const step = preview.recipe.steps[index];
            const summary = preview.steps[index];
            if (isVizRecipeWriteStep(step)) {
                if (options.confirmWrite === undefined) {
                    steps.push(needsConfirmation(step, index, 'Confirmation is required before this step can run.'));
                    continue;
                }
                let confirmed = false;
                try {
                    confirmed = await options.confirmWrite({ index, step, summary });
                } catch {
                    confirmed = false;
                }
                if (!confirmed) {
                    steps.push({
                        index,
                        kind: step.kind,
                        status: 'skipped',
                        message: 'Confirmation was declined; nothing was executed for this step.'
                    });
                    continue;
                }
            }
            steps.push(await this.executeStep(step, index, context, options));
        }

        const ok = steps.every((step) => step.status === 'applied' || step.status === 'skipped');
        const applied = steps.filter((step) => step.status === 'applied').length;
        return {
            ok,
            preview,
            steps,
            message: `Recipe finished: ${applied} of ${steps.length} step${steps.length === 1 ? '' : 's'} applied.`
        };
    }

    protected async executeStep(
        step: VizRecipeStep,
        index: number,
        context: NukeCapabilityContext,
        options: VizRecipeExecutionOptions
    ): Promise<VizRecipeStepResult> {
        switch (step.kind) {
            case 'open':
                return this.openStatepoint(step, index, context);
            case 'colorBy':
                return this.applyColorBy(step, index);
            case 'camera':
                return this.applyCamera(step, index);
            case 'clip':
                return this.applyClip(step, index);
            case 'probe':
                return this.applyProbe(step, index);
            case 'compare':
                return this.compareStatepoints(step, index);
            case 'capture':
                return this.captureView(step, index, context);
            case 'analyze':
                return this.analyze(step, index, context, options);
        }
    }

    protected async openStatepoint(
        step: Extract<VizRecipeStep, { kind: 'open' }>,
        index: number,
        context: NukeCapabilityContext
    ): Promise<VizRecipeStepResult> {
        const capability = await this.capability(OPEN_STATEPOINT);
        if (capability === undefined) {
            return unsupported(index, step.kind, `${OPEN_STATEPOINT} is not registered in this build.`);
        }
        const result = await this.invoke(capability, { filePath: step.filePath }, context);
        if (!result.ok) {
            return failed(index, step.kind, result.message ?? `Failed to open ${step.filePath}.`);
        }
        return {
            index,
            kind: step.kind,
            status: 'applied',
            message: `Opened ${path.basename(step.filePath)} through ${OPEN_STATEPOINT}.`,
            limitations: boundedLimitations(result.warnings)
        };
    }

    protected async applyColorBy(step: Extract<VizRecipeStep, { kind: 'colorBy' }>, index: number): Promise<VizRecipeStepResult> {
        const viewer = this.activeViewer();
        if (viewer === undefined) {
            return failed(index, step.kind, 'Open a 3D viewer before applying a color-by step.');
        }
        const snapshot = this.snapshot(viewer);
        if (snapshot === undefined) {
            return unsupported(index, step.kind, 'The active surface does not expose viewer settings.');
        }
        if (!snapshot.hasDataset) {
            return failed(index, step.kind, 'Load a dataset in the active viewer before applying a color-by step.');
        }
        if (snapshot.colorBy === undefined) {
            return unsupported(index, step.kind, 'The active viewer does not support color-by.');
        }
        const colorBy = resolveColorBy(snapshot.colorBy.options, step.field);
        if (colorBy === undefined) {
            const available = snapshot.colorBy.options
                .map((option) => option.value)
                .filter((value) => value !== 'Solid Color')
                .slice(0, 8)
                .join(', ');
            return failed(
                index,
                step.kind,
                `Field '${step.field}' is not available in the active viewer.${available.length > 0 ? ` Available: ${available}.` : ''}`
            );
        }
        let palette: string | undefined;
        if (step.palette !== undefined) {
            if (snapshot.colormap === undefined || snapshot.colormap.disabled) {
                return unsupported(index, step.kind, 'The active viewer does not support a colormap for this field.');
            }
            palette = snapshot.colormap.options.find((option) => option === step.palette);
            if (palette === undefined) {
                return failed(index, step.kind, `Palette '${step.palette}' is not available in the active viewer.`);
            }
        }
        try {
            viewer.applyViewerSettings(palette === undefined ? { colorBy } : { colorBy, colormap: palette });
        } catch (error) {
            return failed(index, step.kind, errorMessage(error));
        }
        return {
            index,
            kind: step.kind,
            status: 'applied',
            message: `Colored the active view by ${colorBy}${palette === undefined ? '' : ` using ${palette}`}.`,
            limitations: ['View state only; no dataset or file was modified.']
        };
    }

    protected applyCamera(step: Extract<VizRecipeStep, { kind: 'camera' }>, index: number): VizRecipeStepResult {
        const viewer = this.activeViewer();
        if (viewer === undefined) {
            return failed(index, step.kind, 'Open a 3D viewer before applying a camera step.');
        }
        const snapshot = this.snapshot(viewer);
        if (snapshot === undefined || !snapshot.hasDataset) {
            return failed(index, step.kind, 'Load a dataset in the active viewer before applying a camera step.');
        }
        if (step.preset !== undefined && viewer.snapViewerTo === undefined) {
            return unsupported(index, step.kind, 'The active viewer does not expose camera presets.');
        }
        if (step.fit && viewer.fitView === undefined) {
            return unsupported(index, step.kind, 'The active viewer does not expose a fit-camera action.');
        }
        try {
            if (step.fit) {
                viewer.fitView?.();
            }
            if (step.preset !== undefined) {
                viewer.snapViewerTo?.(standardViewDirection(step.preset));
            }
        } catch (error) {
            return failed(index, step.kind, errorMessage(error));
        }
        const label = step.preset === undefined ? 'Fit the camera' : `Moved the camera to ${step.preset}`;
        return {
            index,
            kind: step.kind,
            status: 'applied',
            message: `${label}${step.fit && step.preset !== undefined ? ' and fit the dataset' : ''}.`,
            limitations: ['Camera-only change; saved views and files are untouched.']
        };
    }

    protected applyClip(step: Extract<VizRecipeStep, { kind: 'clip' }>, index: number): VizRecipeStepResult {
        const viewer = this.activeViewer();
        if (viewer === undefined) {
            return failed(index, step.kind, 'Open a 3D viewer before applying a clip step.');
        }
        const snapshot = this.snapshot(viewer);
        if (snapshot === undefined) {
            return unsupported(index, step.kind, 'The active surface does not expose viewer settings.');
        }
        if (!snapshot.hasDataset) {
            return failed(index, step.kind, 'Load a dataset in the active viewer before applying a clip step.');
        }
        if (snapshot.clip === undefined) {
            return unsupported(index, step.kind, 'The active viewer does not support clipping.');
        }
        const axis = step.axis.toUpperCase() as ClipAxis;
        const next: ClipPlanesState = {
            X: { ...snapshot.clip.state.X },
            Y: { ...snapshot.clip.state.Y },
            Z: { ...snapshot.clip.state.Z },
            [axis]: { enabled: true, fraction: step.position, invert: step.invert === true }
        };
        try {
            viewer.applyViewerSettings({ clip: next, clipTab: axis });
        } catch (error) {
            return failed(index, step.kind, errorMessage(error));
        }
        return {
            index,
            kind: step.kind,
            status: 'applied',
            message: `Clipped the ${axis} axis at ${step.position.toFixed(3)}${step.invert ? ' (inverted)' : ''}.`,
            limitations: ['View state only; the dataset and any saved view schema are unchanged.']
        };
    }

    protected applyProbe(step: Extract<VizRecipeStep, { kind: 'probe' }>, index: number): VizRecipeStepResult {
        if (step.point !== undefined || step.mode === 'line') {
            return unsupported(
                index,
                step.kind,
                'Programmatic point and line probes are not supported by the viewer yet; open the probe tool and sample the canvas.'
            );
        }
        const viewer = this.activeViewer();
        if (viewer === undefined) {
            return failed(index, step.kind, 'Open a 3D viewer before opening the probe tool.');
        }
        const snapshot = this.snapshot(viewer);
        if (snapshot === undefined || !snapshot.hasDataset) {
            return failed(index, step.kind, 'Load a dataset in the active viewer before opening the probe tool.');
        }
        if (viewer.openProbeTool === undefined) {
            return unsupported(index, step.kind, 'The active viewer does not expose a probe tool.');
        }
        try {
            viewer.openProbeTool();
        } catch (error) {
            return failed(index, step.kind, errorMessage(error));
        }
        return {
            index,
            kind: step.kind,
            status: 'applied',
            message: 'Opened the probe tool.',
            limitations: ['No value is sampled until a point is picked on the canvas.']
        };
    }

    protected async compareStatepoints(step: Extract<VizRecipeStep, { kind: 'compare' }>, index: number): Promise<VizRecipeStepResult> {
        if (this.comparison === undefined) {
            return unsupported(index, step.kind, 'The comparison workspace is not available in this build.');
        }
        let result: VizRecipeComparisonResult;
        try {
            result = await this.comparison.compareRecipeFiles(step.files, step.layout);
        } catch (error) {
            return failed(index, step.kind, errorMessage(error));
        }
        if (!result.ok) {
            return failed(index, step.kind, result.message);
        }
        return {
            index,
            kind: step.kind,
            status: 'applied',
            message: result.message,
            limitations: ['Comparison arranges open 3D panes; no source file is modified.']
        };
    }

    protected async captureView(
        step: Extract<VizRecipeStep, { kind: 'capture' }>,
        index: number,
        context: NukeCapabilityContext
    ): Promise<VizRecipeStepResult> {
        const capability = await this.capability(CAPTURE_VIEW);
        if (capability === undefined) {
            return unsupported(index, step.kind, `${CAPTURE_VIEW} is not registered in this build.`);
        }
        const result = await this.invoke(capability, { format: step.format ?? 'png', caption: step.caption ?? 'Visualizer view' }, context);
        if (!result.ok) {
            return failed(index, step.kind, result.message ?? 'Capture failed.');
        }
        if (result.preview === undefined) {
            return failed(index, step.kind, 'Capture did not return an image preview.');
        }
        return {
            index,
            kind: step.kind,
            status: 'applied',
            message: result.message ?? 'Captured the active viewport.',
            limitations: boundedLimitations(result.preview.limitations),
            preview: result.preview
        };
    }

    protected async analyze(
        step: Extract<VizRecipeStep, { kind: 'analyze' }>,
        index: number,
        context: NukeCapabilityContext,
        options: VizRecipeExecutionOptions
    ): Promise<VizRecipeStepResult> {
        if (step.mode === 'statepoint') {
            const capability = await this.capability(DIAGNOSE_STATEPOINT);
            if (capability === undefined) {
                return unsupported(index, step.kind, `${DIAGNOSE_STATEPOINT} is not registered in this build.`);
            }
            const result = await this.invoke(capability, {}, context);
            if (!result.ok) {
                return failed(index, step.kind, result.message ?? 'Statepoint diagnosis failed.');
            }
            return {
                index,
                kind: step.kind,
                status: 'applied',
                message: diagnoseSummary(result.data),
                limitations: ['Reads loaded statepoint metadata only; no tally arrays are returned and the statepoint is not mutated.']
            };
        }

        const series = options.seriesAnalysis ?? seriesFromContext(context, step.metric);
        if (series === undefined) {
            return unsupported(
                index,
                step.kind,
                'Tally-series analysis needs a loaded statepoint and a selected tally, or explicit files and a tally id.'
            );
        }
        if (!Array.isArray(series.files) || series.files.length === 0 || !Number.isInteger(series.tallyId)) {
            return failed(index, step.kind, 'Tally-series analysis needs at least one file and an integer tally id.');
        }
        const capability = await this.capability(ANALYZE_TALLY_SERIES);
        if (capability === undefined) {
            return unsupported(index, step.kind, `${ANALYZE_TALLY_SERIES} is not registered in this build.`);
        }
        const input: Record<string, unknown> = { files: [...series.files], tallyId: series.tallyId };
        if (series.score !== undefined) {
            input.score = series.score;
        }
        if (series.nuclide !== undefined) {
            input.nuclide = series.nuclide;
        }
        if (series.statistic !== undefined) {
            input.statistic = series.statistic;
        }
        const result = await this.invoke(capability, input, context);
        if (!result.ok) {
            return failed(index, step.kind, result.message ?? 'Tally-series analysis failed.');
        }
        return {
            index,
            kind: step.kind,
            status: 'applied',
            message: seriesSummary(result.data, series.tallyId),
            limitations: ['Reports aggregate series steps only; per-bin detail stays in the viewer.']
        };
    }

    protected activeViewer(): VisualizerViewSurface | undefined {
        const candidates: (Widget | undefined)[] = [this.shell.activeWidget, this.shell.currentWidget, ...this.shell.getWidgets('main')];
        for (const candidate of candidates) {
            if (candidate !== undefined && !candidate.isDisposed && isVisualizerViewSurface(candidate)) {
                return candidate;
            }
        }
        return undefined;
    }

    protected snapshot(viewer: VisualizerViewSurface): ViewerSettingsSnapshot | undefined {
        try {
            return viewer.getViewerSettingsSnapshot?.();
        } catch {
            return undefined;
        }
    }

    protected async readContext(): Promise<NukeCapabilityContext> {
        if (this.contextService === undefined) {
            return { workspaceRoots: [] };
        }
        try {
            return await this.contextService.getContext();
        } catch {
            return { workspaceRoots: [] };
        }
    }

    protected async capability(id: string) {
        try {
            await this.capabilities.ready;
        } catch {
            // The registry ready promise never rejects; keep the lookup safe anyway.
        }
        return this.capabilities.get(id);
    }

    protected async invoke(
        capability: { invoke(input: unknown, context: NukeCapabilityContext): Promise<NukeCapabilityResult> },
        input: unknown,
        context: NukeCapabilityContext
    ): Promise<NukeCapabilityResult> {
        try {
            return await capability.invoke(input, context);
        } catch (error) {
            return { ok: false, message: errorMessage(error) };
        }
    }
}

function resolveColorBy(options: ReadonlyArray<{ readonly value: string; readonly label: string }>, field: string): string | undefined {
    const trimmed = field.trim();
    if (trimmed.length === 0 || trimmed === 'Solid Color') {
        return undefined;
    }
    const exact = options.find((option) => option.value === trimmed);
    if (exact !== undefined) {
        return exact.value;
    }
    const point = `Point: ${trimmed}`;
    const cell = `Cell: ${trimmed}`;
    const prefixed = options.find((option) => option.value === point || option.value === cell);
    if (prefixed !== undefined) {
        return prefixed.value;
    }
    return options.find((option) => option.label === trimmed)?.value;
}

function needsConfirmation(step: VizRecipeStep, index: number, message: string): VizRecipeStepResult {
    return { index, kind: step.kind, status: 'needs-confirmation', message };
}

function unsupported(index: number, kind: VizRecipeStep['kind'], message: string): VizRecipeStepResult {
    return { index, kind, status: 'unsupported', message };
}

function failed(index: number, kind: VizRecipeStep['kind'], message: string): VizRecipeStepResult {
    return { index, kind, status: 'failed', message };
}

function boundedLimitations(value: readonly string[] | undefined): readonly string[] | undefined {
    if (!Array.isArray(value) || value.length === 0) {
        return undefined;
    }
    return value.slice(0, 4);
}

function diagnoseSummary(data: unknown): string {
    const record = asRecord(data);
    const file = typeof record.file === 'string' ? path.basename(record.file) : 'loaded statepoint';
    const tallies = typeof record.nTallies === 'number' ? record.nTallies : undefined;
    const issues = Array.isArray(record.issues) ? record.issues.length : undefined;
    const parts = [file];
    if (tallies !== undefined) {
        parts.push(`${tallies} ${tallies === 1 ? 'tally' : 'tallies'}`);
    }
    if (issues !== undefined) {
        parts.push(`${issues} finding${issues === 1 ? '' : 's'}`);
    }
    return `Diagnosed ${parts.join('; ')}.`;
}

/**
 * Build a series request from the ambient visualizer context: the loaded
 * statepoint plus the tally/score selected in the statepoint viewer. `metric`
 * doubles as the score hint when no score entry is selected.
 */
function seriesFromContext(context: NukeCapabilityContext, metric: string | undefined): VizSeriesAnalysisRequest | undefined {
    const dataset = typeof context.activeDataset === 'string' ? context.activeDataset.trim() : '';
    if (dataset.length === 0) {
        return undefined;
    }
    const selection = context.selection ?? [];
    const tally = selection.find((entry) => entry.kind === 'tally' && typeof entry.id === 'number');
    if (tally === undefined || typeof tally.id !== 'number' || !Number.isInteger(tally.id)) {
        return undefined;
    }
    const scoreEntry = selection.find((entry) => entry.kind === 'score' && typeof entry.id === 'string');
    const nuclideEntry = selection.find((entry) => entry.kind === 'nuclide' && typeof entry.id === 'string');
    const score = typeof scoreEntry?.id === 'string' ? scoreEntry.id : metric;
    const nuclide = typeof nuclideEntry?.id === 'string' ? nuclideEntry.id : undefined;
    return {
        files: [dataset],
        tallyId: tally.id,
        ...(score !== undefined && score.trim().length > 0 ? { score } : {}),
        ...(nuclide !== undefined && nuclide.trim().length > 0 ? { nuclide } : {})
    };
}

function seriesSummary(data: unknown, tallyId: number): string {
    const record = asRecord(data);
    const steps = Array.isArray(record.steps) ? record.steps.length : undefined;
    const warnings = Array.isArray(record.warnings) ? record.warnings.length : undefined;
    const name = typeof record.tallyName === 'string' && record.tallyName.length > 0 ? record.tallyName : `tally ${tallyId}`;
    return `Analyzed ${name}${steps === undefined ? '' : ` across ${steps} step${steps === 1 ? '' : 's'}`}${
        warnings === undefined || warnings === 0 ? '' : ` with ${warnings} warning${warnings === 1 ? '' : 's'}`
    }.`;
}

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
