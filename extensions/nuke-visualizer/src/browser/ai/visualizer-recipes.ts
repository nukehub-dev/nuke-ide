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
 * Visualizer view recipes.
 *
 * A recipe is a sequence of UI actions for the active 3D view, never a schema
 * change: color-by, camera, clip, probe, and analysis are read-only view steps;
 * opening, comparing, and capturing are write-like UI actions that need
 * confirmation. This module only validates and previews recipes. It never
 * executes a step, opens a file, or claims that a capture happened.
 *
 * Pure functions and types only; no Theia, DOM, three.js, AI, or viewer
 * imports.
 *
 * @module nuke-visualizer/browser/ai
 */

import * as path from 'path';
import { isWithinWorkspace } from 'nuke-core/lib/browser/capabilities/nuke-capability-registry';

/** Maximum number of steps in one recipe. */
export const VIZ_RECIPE_MAX_STEPS = 24;

/** Minimum number of files in a comparison step. */
export const VIZ_RECIPE_MIN_COMPARE_FILES = 2;

/** Maximum number of files in a comparison step. */
export const VIZ_RECIPE_MAX_COMPARE_FILES = 4;

/** Maximum path length accepted in a recipe step. */
export const VIZ_RECIPE_MAX_PATH = 512;

/** Maximum field or palette name length. */
export const VIZ_RECIPE_MAX_NAME = 200;

/** Maximum capture caption length. */
export const VIZ_RECIPE_MAX_CAPTION = 280;

/** Accepted camera presets (the viewer nav cluster). */
export const VIZ_RECIPE_CAMERA_PRESETS = ['iso', 'top', 'front', 'right'] as const;
export type VizCameraPreset = (typeof VIZ_RECIPE_CAMERA_PRESETS)[number];

/** Accepted clip axes. */
export const VIZ_RECIPE_CLIP_AXES = ['x', 'y', 'z'] as const;
export type VizClipAxis = (typeof VIZ_RECIPE_CLIP_AXES)[number];

/** Accepted probe modes. */
export const VIZ_RECIPE_PROBE_MODES = ['point', 'line'] as const;
export type VizProbeMode = (typeof VIZ_RECIPE_PROBE_MODES)[number];

/** Accepted comparison layouts. */
export const VIZ_RECIPE_COMPARE_LAYOUTS = ['2x2', 'side-by-side'] as const;
export type VizCompareLayout = (typeof VIZ_RECIPE_COMPARE_LAYOUTS)[number];

/** Accepted capture formats (the DAGMC viewport capture formats). */
export const VIZ_RECIPE_CAPTURE_FORMATS = ['png', 'webp'] as const;
export type VizCaptureFormat = (typeof VIZ_RECIPE_CAPTURE_FORMATS)[number];

/** Accepted analysis modes. */
export const VIZ_RECIPE_ANALYZE_MODES = ['series', 'statepoint'] as const;
export type VizAnalyzeMode = (typeof VIZ_RECIPE_ANALYZE_MODES)[number];

/** One visualizer view step. */
export type VizRecipeStep =
    | { readonly kind: 'open'; readonly filePath: string }
    | { readonly kind: 'colorBy'; readonly field: string; readonly palette?: string }
    | { readonly kind: 'camera'; readonly preset?: VizCameraPreset; readonly fit?: boolean }
    | { readonly kind: 'clip'; readonly axis: VizClipAxis; readonly position: number; readonly invert?: boolean }
    | { readonly kind: 'probe'; readonly point?: readonly [number, number, number]; readonly mode?: VizProbeMode }
    | { readonly kind: 'compare'; readonly files: readonly string[]; readonly layout?: VizCompareLayout }
    | { readonly kind: 'capture'; readonly format?: VizCaptureFormat; readonly caption?: string }
    | { readonly kind: 'analyze'; readonly mode: VizAnalyzeMode; readonly metric?: string };

/** Step kind names in declaration order. */
export type VizRecipeStepKind = VizRecipeStep['kind'];

/** A validated recipe. */
export interface VizRecipe {
    readonly steps: readonly VizRecipeStep[];
}

/**
 * Risk of one step. View steps are `read`; actions that load, arrange, or
 * capture a surface are `confirmed-write` even when the underlying capability
 * returns a preview without touching the file system.
 */
export type VizRecipeRisk = 'read' | 'confirmed-write';

/** Validation options; file steps require workspace roots. */
export interface VizRecipeValidationOptions {
    readonly workspaceRoots?: readonly string[];
}

/** Validation result for a recipe. */
export interface VizRecipeValidation {
    readonly ok: boolean;
    readonly errors: readonly string[];
    readonly warnings: readonly string[];
}

/** One preview row in a recipe's step list. */
export interface VizRecipeStepPreview {
    /** Zero-based step index. */
    readonly index: number;
    readonly kind: VizRecipeStepKind;
    readonly risk: VizRecipeRisk;
    readonly label: string;
    readonly files?: readonly string[];
    readonly fields?: readonly string[];
    readonly limitations: readonly string[];
}

/** Pure preview of a recipe; safe to render without applying anything. */
export interface VizRecipePreview extends VizRecipeValidation {
    readonly steps: readonly VizRecipeStepPreview[];
    readonly readStepCount: number;
    readonly writeStepCount: number;
    readonly hasWrites: boolean;
    /** Sanitized recipe, present only when validation passed. */
    readonly recipe?: VizRecipe;
}

const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** Risk of one well-formed step. */
export function vizRecipeStepRisk(step: VizRecipeStep): VizRecipeRisk {
    switch (step.kind) {
        case 'open':
        case 'compare':
        case 'capture':
            return 'confirmed-write';
        default:
            return 'read';
    }
}

/** Whether a step needs explicit confirmation before it may apply. */
export function isVizRecipeWriteStep(step: VizRecipeStep): boolean {
    return vizRecipeStepRisk(step) === 'confirmed-write';
}

/**
 * Validate a recipe shape and bounds.
 *
 * Errors cover malformed steps, empty recipes, unsafe/relative/outside-
 * workspace paths, duplicate comparison files, layout/file-count mismatches,
 * non-finite/fraction clip positions, unknown axes/presets/formats/modes, and
 * oversized fields, captions, and metrics.
 */
export function validateVizRecipe(input: unknown, options: VizRecipeValidationOptions = {}): VizRecipeValidation {
    const normalized = normalizeRecipe(input, options);
    return {
        ok: normalized.errors.length === 0,
        errors: normalized.errors,
        warnings: normalized.warnings
    };
}

/**
 * Build a step-list preview without applying anything.
 *
 * Valid steps are summarized even when the recipe as a whole is invalid, so a
 * caller can show both the structural errors and the understood steps.
 */
export function previewVizRecipe(input: unknown, options: VizRecipeValidationOptions = {}): VizRecipePreview {
    const normalized = normalizeRecipe(input, options);
    const steps = normalized.steps.map((step, index) => summarizeStep(step, index));
    const readStepCount = steps.filter((step) => step.risk === 'read').length;
    const writeStepCount = steps.length - readStepCount;
    return {
        ok: normalized.errors.length === 0,
        errors: normalized.errors,
        warnings: normalized.warnings,
        steps,
        readStepCount,
        writeStepCount,
        hasWrites: writeStepCount > 0,
        recipe: normalized.errors.length === 0 ? { steps: normalized.steps } : undefined
    };
}

/** Human-readable step list used by confirmation with a bounded size. */
export function formatVizRecipePreview(preview: VizRecipePreview): string {
    const lines: string[] = [];
    if (!preview.ok) {
        lines.push('Visualizer recipe is invalid.');
        for (const error of preview.errors) {
            lines.push(`- ${error}`);
        }
    } else {
        lines.push(
            `Visualizer recipe: ${preview.steps.length} step${preview.steps.length === 1 ? '' : 's'} ` +
                `(${preview.readStepCount} read, ${preview.writeStepCount} confirmed write${preview.writeStepCount === 1 ? '' : 's'}).`
        );
    }
    for (const step of preview.steps) {
        lines.push(`${step.index + 1}. [${step.risk === 'read' ? 'read' : 'write'}] ${step.label}`);
        if (step.files !== undefined && step.files.length > 0) {
            lines.push(`   files: ${step.files.join(', ')}`);
        }
        if (step.fields !== undefined && step.fields.length > 0) {
            lines.push(`   fields: ${step.fields.join(', ')}`);
        }
        for (const limitation of step.limitations) {
            lines.push(`   note: ${limitation}`);
        }
    }
    for (const warning of preview.warnings) {
        lines.push(`warning: ${warning}`);
    }
    return lines.join('\n');
}

interface NormalizedRecipe {
    readonly steps: readonly VizRecipeStep[];
    readonly errors: readonly string[];
    readonly warnings: readonly string[];
}

function normalizeRecipe(input: unknown, options: VizRecipeValidationOptions): NormalizedRecipe {
    const errors: string[] = [];
    const warnings: string[] = [];
    const record = asRecord(input);
    const rawSteps = record.steps;
    if (!Array.isArray(rawSteps)) {
        return {
            steps: [],
            errors: ['steps must be an array.'],
            warnings
        };
    }
    if (rawSteps.length === 0) {
        errors.push('steps must contain at least one step.');
    } else if (rawSteps.length > VIZ_RECIPE_MAX_STEPS) {
        errors.push(`steps must contain at most ${VIZ_RECIPE_MAX_STEPS} steps.`);
    }
    const roots = readRoots(options.workspaceRoots);
    const steps: VizRecipeStep[] = [];
    for (let index = 0; index < rawSteps.length && index < VIZ_RECIPE_MAX_STEPS; index++) {
        const step = normalizeStep(rawSteps[index], index, roots, errors, warnings);
        if (step !== undefined) {
            steps.push(step);
        }
    }
    return { steps, errors, warnings };
}

function normalizeStep(
    value: unknown,
    index: number,
    roots: readonly string[],
    errors: string[],
    warnings: string[]
): VizRecipeStep | undefined {
    const prefix = `steps[${index}]`;
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        errors.push(`${prefix} must be an object.`);
        return undefined;
    }
    const record = value as Record<string, unknown>;
    switch (record.kind) {
        case 'open': {
            const filePath = readPath(record.filePath, `${prefix}.filePath`, roots, errors);
            return filePath === undefined ? undefined : { kind: 'open', filePath };
        }
        case 'colorBy': {
            const field = readName(record.field, `${prefix}.field`, errors);
            const palette = record.palette === undefined ? undefined : readName(record.palette, `${prefix}.palette`, errors);
            if (field === undefined) {
                return undefined;
            }
            return palette === undefined ? { kind: 'colorBy', field } : { kind: 'colorBy', field, palette };
        }
        case 'camera': {
            const preset = readEnum(record.preset, VIZ_RECIPE_CAMERA_PRESETS, `${prefix}.preset`, errors);
            if (record.fit !== undefined && typeof record.fit !== 'boolean') {
                errors.push(`${prefix}.fit must be a boolean.`);
            }
            const fit = record.fit === true ? true : undefined;
            if (preset === undefined && fit !== true) {
                errors.push(`${prefix} needs a preset or fit: true.`);
                return undefined;
            }
            return fit === true ? { kind: 'camera', preset, fit } : { kind: 'camera', preset };
        }
        case 'clip': {
            const axis = readEnum(record.axis, VIZ_RECIPE_CLIP_AXES, `${prefix}.axis`, errors, true);
            const position = record.position;
            if (typeof position !== 'number' || !Number.isFinite(position) || position < 0 || position > 1) {
                errors.push(`${prefix}.position must be a finite fraction between 0 and 1 across the dataset bounds.`);
            }
            if (record.invert !== undefined && typeof record.invert !== 'boolean') {
                errors.push(`${prefix}.invert must be a boolean.`);
            }
            if (axis === undefined || typeof position !== 'number' || !Number.isFinite(position) || position < 0 || position > 1) {
                return undefined;
            }
            return record.invert === true ? { kind: 'clip', axis, position, invert: true } : { kind: 'clip', axis, position };
        }
        case 'probe': {
            const mode = readEnum(record.mode, VIZ_RECIPE_PROBE_MODES, `${prefix}.mode`, errors);
            let point: readonly [number, number, number] | undefined;
            if (record.point !== undefined) {
                point = readPoint(record.point, `${prefix}.point`, errors);
            }
            if (mode === 'line') {
                warnings.push(`${prefix}: programmatic line profiles are not supported; the executor will report the step as unsupported.`);
            } else if (point !== undefined) {
                warnings.push(
                    `${prefix}: programmatic point probes are not supported yet; the executor will report the step as unsupported.`
                );
            } else {
                warnings.push(`${prefix}: a probe without a point opens the probe tool instead of sampling a value.`);
            }
            const step = {
                kind: 'probe' as const,
                ...(point !== undefined ? { point } : {}),
                ...(mode !== undefined ? { mode } : {})
            };
            return step;
        }
        case 'compare': {
            const files = Array.isArray(record.files)
                ? record.files
                      .map((file, fileIndex) => readPath(file, `${prefix}.files[${fileIndex}]`, roots, errors))
                      .filter((file): file is string => file !== undefined)
                : undefined;
            if (files === undefined) {
                errors.push(`${prefix}.files must be an array of workspace paths.`);
                return undefined;
            }
            if (files.length < VIZ_RECIPE_MIN_COMPARE_FILES || files.length > VIZ_RECIPE_MAX_COMPARE_FILES) {
                errors.push(
                    `${prefix}.files must contain between ${VIZ_RECIPE_MIN_COMPARE_FILES} and ${VIZ_RECIPE_MAX_COMPARE_FILES} paths.`
                );
            }
            if (new Set(files).size !== files.length) {
                errors.push(`${prefix}.files must be distinct paths.`);
            }
            const layout = readEnum(record.layout, VIZ_RECIPE_COMPARE_LAYOUTS, `${prefix}.layout`, errors);
            if (layout === '2x2' && files.length !== 4) {
                errors.push(`${prefix}.layout 2x2 needs exactly four files.`);
            }
            if (layout === 'side-by-side' && files.length > 3) {
                errors.push(`${prefix}.layout side-by-side supports two or three files; four panes use 2x2.`);
            }
            for (const file of files) {
                if (isHdf5Path(file)) {
                    warnings.push(
                        `${prefix}: ${path.basename(file)} is a statepoint-like HDF5 file; comparison panes need renderable 3D files. ` +
                            'Use nuke.viz.compareStatepoints for statepoint metadata.'
                    );
                }
            }
            if (files.length < VIZ_RECIPE_MIN_COMPARE_FILES || files.length > VIZ_RECIPE_MAX_COMPARE_FILES) {
                return undefined;
            }
            return layout === undefined ? { kind: 'compare', files } : { kind: 'compare', files, layout };
        }
        case 'capture': {
            const format = readEnum(record.format, VIZ_RECIPE_CAPTURE_FORMATS, `${prefix}.format`, errors);
            const caption =
                record.caption === undefined
                    ? undefined
                    : readBoundedString(record.caption, `${prefix}.caption`, VIZ_RECIPE_MAX_CAPTION, errors);
            if (record.caption !== undefined && caption === undefined) {
                return undefined;
            }
            return format === undefined && caption === undefined
                ? { kind: 'capture' }
                : format === undefined
                  ? { kind: 'capture', caption }
                  : caption === undefined
                    ? { kind: 'capture', format }
                    : { kind: 'capture', format, caption };
        }
        case 'analyze': {
            const mode = readEnum(record.mode, VIZ_RECIPE_ANALYZE_MODES, `${prefix}.mode`, errors);
            const metric = record.metric === undefined ? undefined : readName(record.metric, `${prefix}.metric`, errors);
            if (mode === undefined) {
                return undefined;
            }
            if (mode === 'series') {
                warnings.push(
                    `${prefix}: tally-series analysis uses the loaded statepoint and selected tally when no explicit series inputs are supplied.`
                );
            }
            return metric === undefined ? { kind: 'analyze', mode } : { kind: 'analyze', mode, metric };
        }
        default:
            errors.push(`${prefix}.kind must be one of open, colorBy, camera, clip, probe, compare, capture, or analyze.`);
            return undefined;
    }
}

function summarizeStep(step: VizRecipeStep, index: number): VizRecipeStepPreview {
    const risk = vizRecipeStepRisk(step);
    switch (step.kind) {
        case 'open':
            return {
                index,
                kind: step.kind,
                risk,
                label: `Open statepoint ${path.basename(step.filePath)}`,
                files: [step.filePath],
                limitations: [
                    'Requires confirmation.',
                    'Loads the statepoint into the OpenMC viewer and replaces the currently loaded dataset.'
                ]
            };
        case 'colorBy':
            return {
                index,
                kind: step.kind,
                risk,
                label: `Color by ${step.field}${step.palette === undefined ? '' : ` (${step.palette})`}`,
                fields: [step.field],
                limitations: ['Applies only when the active 3D viewer has this field and color-by support.']
            };
        case 'camera':
            return {
                index,
                kind: step.kind,
                risk,
                label: step.preset === undefined ? 'Fit camera' : `Camera ${step.preset}${step.fit ? ' and fit' : ''}`,
                limitations: ['Changes the active viewer camera only; the saved-view schema is not modified.']
            };
        case 'clip':
            return {
                index,
                kind: step.kind,
                risk,
                label: `Clip ${step.axis.toUpperCase()} at ${step.position.toFixed(3)}${step.invert ? ' (inverted)' : ''}`,
                limitations: ['Position is a fraction between 0 and 1 across the active dataset bounds.']
            };
        case 'probe':
            return {
                index,
                kind: step.kind,
                risk,
                label:
                    step.point === undefined
                        ? `Probe ${step.mode ?? 'point'} (open probe tool)`
                        : `Probe ${step.mode ?? 'point'} at ${step.point.map((value) => value.toFixed(3)).join(', ')}`,
                limitations: [
                    step.point === undefined
                        ? 'Opens the probe tool; no value is sampled until the user picks a point.'
                        : 'Programmatic probe points are not supported by the viewer yet.'
                ]
            };
        case 'compare':
            return {
                index,
                kind: step.kind,
                risk,
                label: `Compare ${step.files.length} views${step.layout === undefined ? '' : ` (${step.layout})`}`,
                files: [...step.files],
                limitations: [
                    'Requires confirmation.',
                    'Panes need renderable 3D files; statepoints use nuke.viz.compareStatepoints for metadata comparison.'
                ]
            };
        case 'capture':
            return {
                index,
                kind: step.kind,
                risk,
                label: `Capture view${step.format === undefined ? '' : ` as ${step.format.toUpperCase()}`}${step.caption === undefined ? '' : `: ${step.caption}`}`,
                limitations: ['Requires confirmation.', 'Returns the visible viewport preview; no file is written by the recipe executor.']
            };
        case 'analyze':
            return {
                index,
                kind: step.kind,
                risk,
                label: step.mode === 'statepoint' ? 'Analyze the loaded statepoint' : 'Analyze a tally series',
                fields: step.metric === undefined ? undefined : [step.metric],
                limitations:
                    step.mode === 'statepoint'
                        ? ['Reads loaded statepoint metadata only; no tally arrays or statepoint mutation.']
                        : ['Tally-series analysis needs explicit files and a tally id.']
            };
    }
}

function readRoots(value: readonly string[] | undefined): readonly string[] {
    return Array.isArray(value) ? value.filter((root) => typeof root === 'string' && path.isAbsolute(root)) : [];
}

function readPath(value: unknown, label: string, roots: readonly string[], errors: string[]): string | undefined {
    const candidate = readBoundedString(value, label, VIZ_RECIPE_MAX_PATH, errors);
    if (candidate === undefined) {
        return undefined;
    }
    if (!path.isAbsolute(candidate)) {
        errors.push(`${label} must be an absolute path.`);
        return undefined;
    }
    if (roots.length === 0) {
        errors.push(`${label} requires an open workspace.`);
        return undefined;
    }
    if (!isWithinWorkspace(candidate, roots)) {
        errors.push(`${label} must be inside the workspace.`);
        return undefined;
    }
    return path.normalize(candidate);
}

function readName(value: unknown, label: string, errors: string[]): string | undefined {
    return readBoundedString(value, label, VIZ_RECIPE_MAX_NAME, errors);
}

function readBoundedString(value: unknown, label: string, max: number, errors: string[]): string | undefined {
    if (typeof value !== 'string') {
        errors.push(`${label} must be a non-empty string.`);
        return undefined;
    }
    const trimmed = value.trim();
    if (trimmed.length === 0) {
        errors.push(`${label} must be a non-empty string.`);
        return undefined;
    }
    if (trimmed.length > max) {
        errors.push(`${label} must be at most ${max} characters.`);
        return undefined;
    }
    if (CONTROL_CHARACTERS.test(trimmed)) {
        errors.push(`${label} must not contain control characters.`);
        return undefined;
    }
    return trimmed;
}

function readEnum<T extends string>(
    value: unknown,
    allowed: readonly T[],
    label: string,
    errors: string[],
    lowercase = false
): T | undefined {
    if (value === undefined) {
        return undefined;
    }
    if (typeof value !== 'string') {
        errors.push(`${label} must be one of ${allowed.join(', ')}.`);
        return undefined;
    }
    const candidate = lowercase ? value.toLowerCase() : value;
    if (!(allowed as readonly string[]).includes(candidate)) {
        errors.push(`${label} must be one of ${allowed.join(', ')}.`);
        return undefined;
    }
    return candidate as T;
}

function readPoint(value: unknown, label: string, errors: string[]): readonly [number, number, number] | undefined {
    if (!Array.isArray(value) || value.length !== 3 || !value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) {
        errors.push(`${label} must be three finite numbers.`);
        return undefined;
    }
    return [value[0], value[1], value[2]];
}

function isHdf5Path(filePath: string): boolean {
    const extension = path.extname(filePath).toLowerCase();
    return extension === '.h5' || extension === '.hdf5';
}

function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
