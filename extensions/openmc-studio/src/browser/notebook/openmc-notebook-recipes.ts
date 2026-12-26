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
 * Reviewed OpenMC statepoint analysis recipes and the explicit
 * `nuke.openmc.analyzeStatepoint` command.
 *
 * The preview uses real metadata only when the selected statepoint is already
 * loaded in the OpenMC viewer (or published by the read-only Visualizer
 * summary capability for the active dataset); otherwise it emits runtime
 * discovery code that reads the file with `openmc.StatePoint` inside a context
 * manager. It never invents normalization, runs OpenMC, installs packages, or
 * copies absolute machine paths into generated cells.
 *
 * @module openmc-studio/browser/notebook
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Command, CommandContribution, CommandRegistry } from '@theia/core/lib/common/command';
import { MessageService } from '@theia/core/lib/common/message-service';
import { QuickPickItem, QuickPickService } from '@theia/core/lib/common/quick-pick-service';
import { URI } from '@theia/core/lib/common/uri';
import { FileDialogService } from '@theia/filesystem/lib/browser/file-dialog';
import { FileService } from '@theia/filesystem/lib/browser/file-service';
import { WorkspaceService } from '@theia/workspace/lib/browser';
import type {
    NukeAnalysisArtifact,
    NukeAnalysisArtifactSelection,
    NukeAnalysisRecipe,
    NukeAnalysisRecipeCell,
    NukeAnalysisRecipeContribution,
    NukeAnalysisRecipePreview,
    NukeAnalysisRecipePreviewRequest,
    NukeAnalysisRecipeRegistry
} from 'nuke-core/lib/common/nuke-analysis-recipe-protocol';
import { NukeCapabilityContextService, NukeCapabilityRegistry } from 'nuke-core/lib/common/nuke-capability-protocol';
import { OpenMCService } from 'nuke-visualizer/lib/browser/plugins/openmc/openmc-service';

/** Stable recipe id registered with Core's analysis recipe registry. */
export const OPENMC_STATEPOINT_RECIPE_ID = 'openmc.statepoint';
/** Stable recipe version written into previews and provenance. */
export const OPENMC_STATEPOINT_RECIPE_VERSION = '1.0.0';
/** Stable artifact kind accepted by the recipe and emitted by the command. */
export const OPENMC_STATEPOINT_ARTIFACT_KIND = 'openmc.statepoint';
/** Command id for the explicit Analyze Statepoint in Notebook action. */
export const OPENMC_ANALYZE_STATEPOINT_COMMAND_ID = 'nuke.openmc.analyzeStatepoint';
/** Verified Visualizer artifact-open command offered after insertion. */
export const OPENMC_VERIFIED_ARTIFACT_OPEN_COMMAND_ID = 'nuke.viz.openVerifiedArtifact';
/** Nuke Notebook's neutral insertion command; OpenMC Studio never imports nuke-notebook. */
const NOTEBOOK_INSERT_ANALYSIS_COMMAND = 'nuke.notebook.insertAnalysis';
const OPENMC_SELECTION_SCHEME_MESSAGE = 'Choose a workspace statepoint file for OpenMC analysis.';

interface ValueQuickPickItem<T> extends QuickPickItem {
    readonly value: T;
}

interface StatLike {
    readonly isFile?: boolean;
    readonly isDirectory?: boolean;
    readonly isSymbolicLink?: boolean;
    readonly size?: number;
    readonly mtime?: number;
    readonly etag?: string;
}

interface PreviewTallyFilter {
    readonly type: string;
    readonly bins?: number;
    readonly meshDimensions?: readonly number[];
}

interface PreviewTally {
    readonly id: number;
    readonly name?: string;
    readonly scores: readonly string[];
    readonly nuclides: readonly string[];
    readonly filters: readonly PreviewTallyFilter[];
    readonly hasMesh: boolean;
}

interface StatepointPreviewMetadata {
    readonly source: 'loaded' | 'capability';
    readonly runMode?: string;
    readonly batches?: number;
    readonly inactiveBatches?: number;
    readonly generationsPerBatch?: number;
    readonly particles?: number;
    readonly energyMode?: string;
    readonly version?: string;
    readonly kEff?: number;
    readonly kEffStd?: number;
    readonly tallies: readonly PreviewTally[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizePathString(path: string): string {
    const replaced = path.replace(/\\/g, '/');
    const parts: string[] = [];
    for (const segment of replaced.split('/')) {
        if (!segment || segment === '.') {
            continue;
        }
        if (segment === '..') {
            parts.pop();
        } else {
            parts.push(segment);
        }
    }
    return `/${parts.join('/')}`;
}

function pathOfArtifactUri(uri: string): string | undefined {
    const raw = typeof uri === 'string' ? uri.trim() : '';
    if (!raw) {
        return undefined;
    }
    try {
        const parsed = new URI(raw);
        if (parsed.scheme === 'file') {
            return normalizePathString(parsed.path.toString());
        }
        if (parsed.scheme) {
            return undefined;
        }
    } catch {
        // fall through to absolute path handling
    }
    if (raw.startsWith('/') && !raw.startsWith('//')) {
        return normalizePathString(raw);
    }
    return undefined;
}

function basename(path: string): string {
    const normalized = normalizePathString(path);
    const index = normalized.lastIndexOf('/');
    return index >= 0 ? normalized.slice(index + 1) : normalized;
}

function isPathContained(target: string, root: string): boolean {
    const normalizedTarget = normalizePathString(target);
    const normalizedRoot = normalizePathString(root);
    if (normalizedRoot === '/') {
        return normalizedTarget.startsWith('/');
    }
    return normalizedTarget === normalizedRoot || normalizedTarget.startsWith(`${normalizedRoot}/`);
}

function isStatepointExtension(path: string): boolean {
    const lower = path.toLowerCase();
    return lower.endsWith('.h5') || lower.endsWith('.hdf5');
}

/** Workspace-relative path for an artifact, or its basename when outside the root. */
export function workspaceRelativeArtifactPath(artifactUri: string, workspaceRoot?: string): string {
    const artifactPath = pathOfArtifactUri(artifactUri);
    if (!artifactPath) {
        return artifactUri.split(/[\\/]/).pop() ?? 'statepoint.h5';
    }
    if (!workspaceRoot) {
        return basename(artifactPath);
    }
    const normalizedRoot = normalizePathString(workspaceRoot);
    if (!isPathContained(artifactPath, normalizedRoot)) {
        return basename(artifactPath);
    }
    return normalizedRoot === '/' ? artifactPath.replace(/^\/+/, '') : artifactPath.slice(normalizedRoot.length).replace(/^\/+/, '');
}

function relativePathBetween(fromDirectory: string, target: string): string {
    const fromParts = normalizePathString(fromDirectory).split('/').filter(Boolean);
    const targetParts = normalizePathString(target).split('/').filter(Boolean);
    let common = 0;
    while (common < fromParts.length && common < targetParts.length && fromParts[common] === targetParts[common]) {
        common += 1;
    }
    const up = new Array(fromParts.length - common).fill('..');
    return [...up, ...targetParts.slice(common)].join('/') || '.';
}

/** Compute a portable notebook-relative path and warn when the notebook is unsaved. */
export function notebookRelativeArtifactPath(
    artifactUri: string,
    workspaceRoot?: string,
    notebookUri?: string
): { relativePath: string; warning?: string } {
    const artifactPath = pathOfArtifactUri(artifactUri);
    if (!artifactPath) {
        return {
            relativePath: workspaceRelativeArtifactPath(artifactUri, workspaceRoot),
            warning: 'The artifact path could not be resolved; review the generated SP_PATH before running the cell.'
        };
    }
    if (notebookUri) {
        try {
            const notebook = new URI(notebookUri);
            if (notebook.scheme === 'file') {
                const notebookPath = normalizePathString(notebook.path.toString());
                const parent = notebookPath.slice(0, Math.max(0, notebookPath.lastIndexOf('/'))) || '/';
                const relative = relativePathBetween(parent, artifactPath);
                if (relative !== '.') {
                    return { relativePath: relative };
                }
            }
        } catch {
            // fall through to workspace-relative placeholder below
        }
    }
    return {
        relativePath: workspaceRelativeArtifactPath(artifactUri, workspaceRoot),
        warning:
            'The target notebook is unsaved. The generated cell uses the path relative to the workspace root as a placeholder; save the notebook and adjust SP_PATH if the notebook lives in another folder.'
    };
}

/** Derive a stable revision token from a Theia file stat. */
export function openmcArtifactRevision(stat: unknown): string | undefined {
    if (!isPlainObject(stat)) {
        return undefined;
    }
    const size = stat.size;
    const mtime = stat.mtime;
    const etag = stat.etag;
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) {
        return undefined;
    }
    const safeMtime = typeof mtime === 'number' && Number.isFinite(mtime) && mtime >= 0 ? Math.trunc(mtime) : 0;
    return `${Math.trunc(size)}:${safeMtime}:${typeof etag === 'string' ? etag : ''}`;
}

async function buildOpenMcStatepointArtifact(selectedUri: URI, fileService: FileService | undefined): Promise<NukeAnalysisArtifact> {
    if (selectedUri.scheme !== 'file') {
        throw new Error(OPENMC_SELECTION_SCHEME_MESSAGE);
    }
    const normalizedUri = selectedUri.normalizePath();
    const selectedPath = normalizePathString(normalizedUri.path.toString());
    if (!isStatepointExtension(selectedPath)) {
        throw new Error('OpenMC statepoint analysis accepts .h5 or .hdf5 statepoint artifacts only (not .h5m geometry files).');
    }
    if (!fileService) {
        throw new Error('Workspace file access is unavailable; the selected statepoint file cannot be resolved.');
    }
    let stat: StatLike;
    try {
        stat = (await fileService.resolve(normalizedUri, { resolveMetadata: true })) as unknown as StatLike;
    } catch {
        throw new Error('The selected statepoint file could not be found in the workspace.');
    }
    if (!stat || stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
        throw new Error('The selected statepoint must be a regular workspace file.');
    }
    const revision = openmcArtifactRevision(stat);
    return {
        uri: normalizedUri.toString(),
        kind: OPENMC_STATEPOINT_ARTIFACT_KIND,
        displayName: normalizedUri.path.base,
        ...(typeof stat.size === 'number' && Number.isFinite(stat.size) ? { size: stat.size } : {}),
        ...(revision ? { revision } : {})
    };
}

function pythonString(value: string): string {
    return JSON.stringify(value)
        .replace(/\u2028/g, '\\u2028')
        .replace(/\u2029/g, '\\u2029');
}

function finiteNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function mapTally(raw: unknown): PreviewTally | undefined {
    if (!isPlainObject(raw) || typeof raw.id !== 'number' || !Number.isFinite(raw.id)) {
        return undefined;
    }
    const scores = Array.isArray(raw.scores) ? raw.scores.filter((entry): entry is string => typeof entry === 'string') : [];
    const nuclides = Array.isArray(raw.nuclides) ? raw.nuclides.filter((entry): entry is string => typeof entry === 'string') : [];
    const filters: PreviewTallyFilter[] = [];
    if (Array.isArray(raw.filters)) {
        for (const entry of raw.filters) {
            if (!isPlainObject(entry) || typeof entry.type !== 'string') {
                continue;
            }
            const bins = finiteNumber(entry.bins) ?? finiteNumber(entry.nBins);
            const meshDimensions = Array.isArray(entry.meshDimensions)
                ? entry.meshDimensions.filter((value): value is number => typeof value === 'number' && Number.isFinite(value))
                : undefined;
            filters.push({
                type: entry.type,
                ...(bins !== undefined ? { bins } : {}),
                ...(meshDimensions && meshDimensions.length > 0 ? { meshDimensions } : {})
            });
        }
    }
    const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim() : undefined;
    return {
        id: Math.trunc(raw.id),
        ...(name ? { name } : {}),
        scores,
        nuclides,
        filters,
        hasMesh: raw.hasMesh === true || filters.some((filter) => filter.type.toLowerCase() === 'mesh')
    };
}

function mapLoadedMetadata(service: OpenMCService, artifactPath: string): StatepointPreviewMetadata | undefined {
    let info: unknown;
    try {
        info = service.getCurrentStatepoint?.();
    } catch {
        return undefined;
    }
    if (!isPlainObject(info) || typeof info.file !== 'string') {
        return undefined;
    }
    if (normalizePathString(info.file) !== artifactPath) {
        return undefined;
    }
    let full: unknown;
    try {
        full = service.getCurrentStatepointFull?.();
    } catch {
        full = undefined;
    }
    let talliesRaw: unknown;
    try {
        talliesRaw = service.getCurrentTallies?.();
    } catch {
        talliesRaw = undefined;
    }
    const fullRecord = isPlainObject(full) ? full : undefined;
    const fullFileMatches =
        fullRecord !== undefined && (typeof fullRecord.file !== 'string' || normalizePathString(fullRecord.file) === artifactPath);
    const fullTallies = fullFileMatches && Array.isArray(fullRecord?.tallies) ? fullRecord.tallies : undefined;
    const rawTallies = Array.isArray(talliesRaw) && talliesRaw.length > 0 ? talliesRaw : fullTallies;
    const tallies: PreviewTally[] = [];
    if (Array.isArray(rawTallies)) {
        for (const entry of rawTallies) {
            const mapped = mapTally(entry);
            if (mapped && !tallies.some((existing) => existing.id === mapped.id)) {
                tallies.push(mapped);
            }
        }
    }
    tallies.sort((left, right) => left.id - right.id);
    const runModeRaw = fullRecord?.runMode;
    const runMode =
        typeof runModeRaw === 'string' && runModeRaw.trim().length > 0 && runModeRaw !== 'unknown' ? runModeRaw.trim() : undefined;
    const kCombined = fullRecord && Array.isArray(fullRecord.kCombined) ? fullRecord.kCombined : undefined;
    const kEff = finiteNumber(kCombined?.[0]) ?? finiteNumber(info.kEff);
    const kEffStd = finiteNumber(kCombined?.[1]) ?? finiteNumber(info.kEffStd);
    const batches = finiteNumber(fullRecord?.nBatches) ?? finiteNumber(info.batches);
    const generationsPerBatch = finiteNumber(fullRecord?.generationsPerBatch) ?? finiteNumber(info.generationsPerBatch);
    const inactiveBatches = finiteNumber(fullRecord?.nInactive);
    const particles = finiteNumber(fullRecord?.nParticles);
    const energyMode =
        typeof fullRecord?.energyMode === 'string' && fullRecord.energyMode.trim().length > 0 ? fullRecord.energyMode.trim() : undefined;
    const version = typeof fullRecord?.version === 'string' && fullRecord.version.trim().length > 0 ? fullRecord.version.trim() : undefined;
    return {
        source: 'loaded',
        ...(runMode ? { runMode } : {}),
        ...(batches !== undefined ? { batches: Math.trunc(batches) } : {}),
        ...(inactiveBatches !== undefined ? { inactiveBatches: Math.trunc(inactiveBatches) } : {}),
        ...(generationsPerBatch !== undefined ? { generationsPerBatch: Math.trunc(generationsPerBatch) } : {}),
        ...(particles !== undefined ? { particles: Math.trunc(particles) } : {}),
        ...(energyMode ? { energyMode } : {}),
        ...(version ? { version } : {}),
        ...(kEff !== undefined ? { kEff } : {}),
        ...(kEffStd !== undefined ? { kEffStd } : {}),
        tallies
    };
}

function mapCapabilitySummary(data: unknown, artifactPath: string): StatepointPreviewMetadata | undefined {
    if (!isPlainObject(data)) {
        return undefined;
    }
    if (typeof data.file === 'string' && normalizePathString(data.file) !== artifactPath) {
        return undefined;
    }
    const tallies: PreviewTally[] = [];
    if (Array.isArray(data.tallies)) {
        for (const entry of data.tallies) {
            const mapped = mapTally(entry);
            if (mapped && !tallies.some((existing) => existing.id === mapped.id)) {
                tallies.push(mapped);
            }
        }
    }
    tallies.sort((left, right) => left.id - right.id);
    const batches = finiteNumber(data.batches);
    const generationsPerBatch = finiteNumber(data.generationsPerBatch);
    const kEff = finiteNumber(data.kEff);
    const kEffStd = finiteNumber(data.kEffStd);
    const runMode = typeof data.runMode === 'string' && data.runMode.trim().length > 0 ? data.runMode.trim() : undefined;
    return {
        source: 'capability',
        ...(runMode ? { runMode } : {}),
        ...(batches !== undefined ? { batches: Math.trunc(batches) } : {}),
        ...(generationsPerBatch !== undefined ? { generationsPerBatch: Math.trunc(generationsPerBatch) } : {}),
        ...(kEff !== undefined ? { kEff } : {}),
        ...(kEffStd !== undefined ? { kEffStd } : {}),
        tallies
    };
}

function formatMetadataMarkdown(metadata: StatepointPreviewMetadata | undefined): string[] {
    if (!metadata) {
        return [
            '## Statepoint metadata',
            '',
            'The preview could not read statepoint metadata before insertion (the selected file was not the loaded OpenMC statepoint). The input-check and discovery cells below read the statepoint at runtime; they do not assume eigenvalue mode, a normalization, or any tally names.',
            ''
        ];
    }
    const lines: string[] = ['## Statepoint metadata (from the loaded OpenMC viewer state)', ''];
    if (metadata.runMode) {
        lines.push(`- Run mode: \`${metadata.runMode}\``);
    }
    if (metadata.batches !== undefined) {
        lines.push(`- Batches: ${metadata.batches}`);
    }
    if (metadata.inactiveBatches !== undefined) {
        lines.push(`- Inactive batches: ${metadata.inactiveBatches}`);
    }
    if (metadata.generationsPerBatch !== undefined) {
        lines.push(`- Generations per batch: ${metadata.generationsPerBatch}`);
    }
    if (metadata.particles !== undefined) {
        lines.push(`- Particles per batch: ${metadata.particles}`);
    }
    if (metadata.energyMode) {
        lines.push(`- Energy mode: \`${metadata.energyMode}\``);
    }
    if (metadata.version) {
        lines.push(`- OpenMC version read from the file: ${metadata.version}`);
    }
    if (metadata.kEff !== undefined) {
        lines.push(
            `- k-effective: ${metadata.kEff}${metadata.kEffStd !== undefined ? ` ± ${metadata.kEffStd}` : ''} (as stored; no rounding or combination applied)`
        );
    } else {
        lines.push('- k-effective: not reported by the loaded statepoint metadata (fixed-source or unavailable).');
    }
    lines.push(`- Tallies (${metadata.tallies.length}):`);
    if (metadata.tallies.length === 0) {
        lines.push('  - none reported in the loaded metadata');
    } else {
        for (const tally of metadata.tallies) {
            const name = tally.name ? ` (${tally.name})` : '';
            const scores = tally.scores.length > 0 ? tally.scores.join(', ') : 'none';
            const nuclides = tally.nuclides.length > 0 ? tally.nuclides.join(', ') : 'none';
            const filters =
                tally.filters.length > 0
                    ? tally.filters
                          .map((filter) => {
                              const bins = filter.bins !== undefined ? `, bins=${filter.bins}` : '';
                              const dims =
                                  filter.meshDimensions && filter.meshDimensions.length > 0
                                      ? `, dims=${filter.meshDimensions.join('x')}`
                                      : '';
                              return `${filter.type}${bins}${dims}`;
                          })
                          .join('; ')
                    : 'none';
            lines.push(`  - Tally ${tally.id}${name}: scores=[${scores}], nuclides=[${nuclides}], filters=[${filters}]`);
        }
    }
    lines.push('');
    lines.push(
        "Units are not stored in the statepoint metadata used for this preview; tally values stay in OpenMC's stored normalization and units. No normalization, scaling, or unit conversion is applied."
    );
    lines.push('');
    return lines;
}

function selectPlotTally(metadata: StatepointPreviewMetadata | undefined): PreviewTally | undefined {
    if (!metadata) {
        return undefined;
    }
    return metadata.tallies.find((tally) => !tally.hasMesh && tally.scores.length > 0);
}

function buildOriginMarkdown(
    relativePath: string,
    artifact: NukeAnalysisArtifact,
    metadata: StatepointPreviewMetadata | undefined,
    unsaved: boolean
): string {
    const lines: string[] = [];
    lines.push('# OpenMC Statepoint Analysis');
    lines.push('');
    lines.push(`- **Artifact:** \`${relativePath}\` (selected workspace statepoint)`);
    lines.push(`- **Display name:** ${artifact.displayName ?? basename(relativePath)}`);
    lines.push('- **Kind:** OpenMC statepoint (HDF5 `.h5`/`.hdf5`), opened read-only with `openmc.StatePoint`.');
    lines.push(
        '- **Origin:** explicitly selected completed OpenMC statepoint. This notebook does not run OpenMC, modify the statepoint, or change the project.'
    );
    lines.push(
        '- **Static vs rerunnable:** The metadata summary below is a snapshot from preview time. The code cells re-open the current file at the relative path whenever you run them; results change if the file changes. Nothing executes automatically.'
    );
    lines.push('');
    lines.push(...formatMetadataMarkdown(metadata));
    if (metadata === undefined) {
        lines.push('## Preview warnings');
        lines.push('');
        lines.push('- The preview could not use loaded statepoint metadata; the generated code performs runtime discovery.');
        lines.push('- The selected notebook environment must provide the `openmc` Python package; insertion never installs dependencies.');
    }
    if (unsaved) {
        lines.push('');
        lines.push('> The notebook was unsaved at preview time; verify `SP_PATH` after choosing a save location.');
    }
    return lines.join('\n');
}

function buildInputCheckCell(relativePath: string): string {
    return [
        '# Input and dependency check. This cell only inspects workspace state and imports.',
        'from pathlib import Path',
        'import sys',
        '',
        `SP_PATH = Path(${pythonString(relativePath)})`,
        'if not SP_PATH.is_file():',
        '    raise FileNotFoundError(f"OpenMC statepoint not found: {SP_PATH}")',
        'try:',
        '    import openmc',
        'except ImportError as error:',
        '    raise ImportError("The openmc package is required in the selected notebook environment. Install it explicitly; this notebook does not install packages.") from error',
        'print(f"Python: {sys.version.split()[0]}")',
        'print(f"Statepoint: {SP_PATH}")',
        "print(f\"OpenMC: {getattr(openmc, '__version__', 'unknown')}\")",
        ''
    ].join('\n');
}

function buildDiscoveryCell(relativePath: string): string {
    return [
        '# Editable read-only discovery cell. openmc.StatePoint is a context manager so the file closes.',
        '# It prints the attributes that actually exist; it does not assume eigenvalue mode or normalization.',
        'from pathlib import Path',
        'import openmc',
        '',
        `SP_PATH = Path(${pythonString(relativePath)})`,
        'with openmc.StatePoint(str(SP_PATH)) as sp:',
        '    run_mode = getattr(sp, "run_mode", None)',
        '    print("run_mode:", run_mode)',
        '    print("batches:", getattr(sp, "n_batches", None))',
        '    print("inactive_batches:", getattr(sp, "n_inactive", None))',
        '    print("generations_per_batch:", getattr(sp, "generations_per_batch", None))',
        '    print("particles:", getattr(sp, "n_particles", None))',
        '    print("energy_mode:", getattr(sp, "energy_mode", None))',
        '    k_eff = None',
        '    if run_mode == "eigenvalue":',
        '        k_eff = getattr(sp, "k_combined", None) or getattr(sp, "keff", None)',
        '    if k_eff is None:',
        '        print("k-effective: not present (fixed-source or unavailable)")',
        '    else:',
        '        mean = getattr(k_eff, "nominal_value", None)',
        '        std = getattr(k_eff, "std_dev", None)',
        '        if mean is None:',
        '            try:',
        '                mean = float(k_eff[0])',
        '                std = float(k_eff[1]) if len(k_eff) > 1 else std',
        '            except Exception:',
        '                mean = float(k_eff)',
        '        print("k-effective:", float(mean), "std_dev:", None if std is None else float(std))',
        '    tallies = getattr(sp, "tallies", {}) or {}',
        '    print("tally_count:", len(tallies))',
        '    for tally_id, tally in sorted(tallies.items(), key=lambda item: int(item[0])):',
        '        scores = [str(score) for score in getattr(tally, "scores", [])]',
        '        nuclides = [str(nuclide) for nuclide in getattr(tally, "nuclides", [])]',
        '        print(f"tally {tally_id}: name={getattr(tally, \'name\', None)!r} scores={scores} nuclides={nuclides}")',
        ''
    ].join('\n');
}

function buildSummaryCell(relativePath: string, metadata: StatepointPreviewMetadata | undefined): string {
    const lines: string[] = [
        '# Compact tally summary. Values are read as stored; no normalization or unit conversion is applied.',
        'from pathlib import Path',
        'import numpy as np',
        'import openmc',
        ''
    ];
    if (metadata && metadata.tallies.length > 0) {
        lines.push('# Tally metadata observed at preview time:');
        for (const tally of metadata.tallies) {
            lines.push(
                `# - tally ${tally.id}: scores=${JSON.stringify(tally.scores)} nuclides=${JSON.stringify(tally.nuclides)} filters=${JSON.stringify(tally.filters)} mesh=${tally.hasMesh}`
            );
        }
        lines.push('');
    } else {
        lines.push('# No tally metadata was loaded at preview time; this cell prints what the file contains.');
        lines.push('');
    }
    lines.push(
        `SP_PATH = Path(${pythonString(relativePath)})`,
        'with openmc.StatePoint(str(SP_PATH)) as sp:',
        '    tallies = getattr(sp, "tallies", {}) or {}',
        '    if not tallies:',
        '        print("No tallies are stored in this statepoint.")',
        '    for tally_id, tally in sorted(tallies.items(), key=lambda item: int(item[0])):',
        '        name = getattr(tally, "name", None)',
        '        scores = [str(score) for score in getattr(tally, "scores", [])]',
        '        nuclides = [str(nuclide) for nuclide in getattr(tally, "nuclides", [])]',
        '        filters = getattr(tally, "filters", []) or []',
        '        print(f"Tally {tally_id} ({name!r}): scores={scores} nuclides={nuclides}")',
        '        for filter_ in filters:',
        '            bins = getattr(filter_, "bins", None)',
        '            if bins is not None:',
        '                print(f"  filter {type(filter_).__name__}: {len(bins)} bin(s)")',
        '            else:',
        '                print(f"  filter {type(filter_).__name__}")',
        '        mean = getattr(tally, "mean", None)',
        '        std_dev = getattr(tally, "std_dev", None)',
        '        if mean is not None:',
        '            mean_values = np.asarray(mean).reshape(-1)',
        '            print(f"  mean bins: {mean_values.size}; first={float(mean_values[0]) if mean_values.size else None}")',
        '        if std_dev is not None:',
        '            std_values = np.asarray(std_dev).reshape(-1)',
        '            print(f"  std_dev bins: {std_values.size}; first={float(std_values[0]) if std_values.size else None}")',
        ''
    );
    return lines.join('\n');
}

function buildPlotCell(relativePath: string, selected: PreviewTally): string {
    const score = selected.scores[0];
    const nuclide = selected.nuclides.find((entry) => entry.trim().length > 0) ?? 'total';
    const name = selected.name ?? `tally ${selected.id}`;
    return [
        '# Optional plot cell for one compatible non-mesh tally selected from known preview metadata.',
        '# Edit TALLY_ID, SCORE, or NUCLIDE to choose another value present in the statepoint.',
        '# Requires matplotlib; nothing is installed automatically. The mean and std_dev are plotted as stored.',
        'from pathlib import Path',
        'import numpy as np',
        'import openmc',
        'try:',
        '    import matplotlib.pyplot as plt',
        'except ImportError:',
        '    plt = None',
        '    print("matplotlib is not installed; skipping the optional plot.")',
        '',
        `TALLY_ID = ${selected.id}  # ${name}`,
        `SCORE = ${pythonString(score)}`,
        `NUCLIDE = ${pythonString(nuclide)}`,
        '',
        'if plt is not None:',
        `    SP_PATH = Path(${pythonString(relativePath)})`,
        '    with openmc.StatePoint(str(SP_PATH)) as sp:',
        '        tally = sp.tallies.get(TALLY_ID)',
        '        if tally is None:',
        '            print(f"Tally {TALLY_ID} is not in this statepoint: {sorted(sp.tallies)}")',
        '        else:',
        '            scores = [str(entry) for entry in getattr(tally, "scores", [])]',
        '            if SCORE not in scores:',
        '                print(f"Score {SCORE!r} is not in tally {TALLY_ID}: {scores}")',
        '            else:',
        '                if hasattr(tally, "get_values"):',
        '                    mean_values = np.asarray(tally.get_values(scores=[SCORE], nuclides=[NUCLIDE], value="mean")).reshape(-1)',
        '                    std_values = np.asarray(tally.get_values(scores=[SCORE], nuclides=[NUCLIDE], value="std_dev")).reshape(-1)',
        '                else:',
        '                    mean_values = np.asarray(tally.mean).reshape(-1)',
        '                    std_values = np.asarray(tally.std_dev).reshape(-1)',
        '                bins = np.arange(mean_values.size)',
        '                figure, axis = plt.subplots()',
        '                axis.errorbar(bins, mean_values, yerr=std_values if std_values.size == mean_values.size else None, marker=".")',
        '                axis.set_xlabel("flattened result bin index")',
        '                axis.set_ylabel(f"{SCORE} ({NUCLIDE})")',
        '                axis.set_title(f"Tally {TALLY_ID}: {SCORE}")',
        '                plt.show()',
        ''
    ].join('\n');
}

function buildProvenance(
    artifact: NukeAnalysisArtifact,
    relativePath: string,
    metadata: StatepointPreviewMetadata | undefined,
    dependencies: readonly string[],
    revision?: string,
    fingerprint?: string
): Record<string, unknown> {
    return {
        nukeNotebook: {
            schemaVersion: 1,
            recipeId: OPENMC_STATEPOINT_RECIPE_ID,
            recipeVersion: OPENMC_STATEPOINT_RECIPE_VERSION,
            artifact: {
                relativePath,
                kind: artifact.kind,
                displayName: artifact.displayName ?? basename(relativePath),
                ...(revision ? { revision } : {}),
                ...(fingerprint ? { fingerprint } : {}),
                ...(artifact.size !== undefined ? { size: artifact.size } : {})
            },
            ...(metadata
                ? {
                      metadataSource: metadata.source,
                      ...(metadata.runMode ? { runMode: metadata.runMode } : {}),
                      tallyIds: metadata.tallies.map((tally) => tally.id)
                  }
                : {}),
            packages: [...dependencies],
            capturedAt: new Date().toISOString()
        }
    };
}

function previewRevision(preview: NukeAnalysisRecipePreview): string | undefined {
    const provenance = preview.provenance;
    if (!isPlainObject(provenance) || !isPlainObject(provenance.nukeNotebook)) {
        return undefined;
    }
    const artifact = provenance.nukeNotebook.artifact;
    if (!isPlainObject(artifact) || typeof artifact.revision !== 'string') {
        return undefined;
    }
    return artifact.revision;
}

function previewFingerprint(preview: NukeAnalysisRecipePreview): string | undefined {
    const provenance = preview.provenance;
    if (!isPlainObject(provenance) || !isPlainObject(provenance.nukeNotebook)) {
        return undefined;
    }
    const artifact = provenance.nukeNotebook.artifact;
    if (!isPlainObject(artifact) || typeof artifact.fingerprint !== 'string') {
        return undefined;
    }
    return artifact.fingerprint;
}

/** Reviewed recipe contribution for OpenMC statepoints. */
@injectable()
export class OpenMCNotebookRecipeContribution implements NukeAnalysisRecipeContribution {
    @inject(FileService)
    @optional()
    protected readonly fileService?: FileService;

    @inject(OpenMCService)
    @optional()
    protected readonly openmcService?: OpenMCService;

    @inject(NukeCapabilityRegistry)
    @optional()
    protected readonly capabilityRegistry?: NukeCapabilityRegistry;

    @inject(NukeCapabilityContextService)
    @optional()
    protected readonly capabilityContext?: NukeCapabilityContextService;

    registerAnalysisRecipes(registry: NukeAnalysisRecipeRegistry): void {
        registry.register(this.createRecipe());
    }

    protected createRecipe(): NukeAnalysisRecipe {
        return {
            id: OPENMC_STATEPOINT_RECIPE_ID,
            version: OPENMC_STATEPOINT_RECIPE_VERSION,
            label: 'OpenMC Statepoint',
            ownerExtension: 'openmc-studio',
            canHandle: (artifact) => {
                const kind = artifact.kind;
                if (kind !== OPENMC_STATEPOINT_ARTIFACT_KIND && kind !== 'statepoint') {
                    return false;
                }
                const path = pathOfArtifactUri(artifact.uri);
                return path !== undefined ? isStatepointExtension(path) : /\.(?:h5|hdf5)$/i.test(artifact.uri.trim().split(/[?#]/)[0]);
            },
            preview: (request) => this.preview(request),
            revalidate: (artifact, preview) => this.revalidate(artifact, preview),
            resolveArtifact: (selection) => this.resolveArtifact(selection)
        };
    }

    protected async resolveArtifact(selection: NukeAnalysisArtifactSelection): Promise<NukeAnalysisArtifact> {
        const raw = typeof selection?.uri === 'string' ? selection.uri.trim() : '';
        if (!raw || !/^file:/i.test(raw)) {
            throw new Error(OPENMC_SELECTION_SCHEME_MESSAGE);
        }
        let selectedUri: URI;
        try {
            selectedUri = new URI(raw);
        } catch {
            throw new Error(OPENMC_SELECTION_SCHEME_MESSAGE);
        }
        if (selectedUri.scheme !== 'file') {
            throw new Error(OPENMC_SELECTION_SCHEME_MESSAGE);
        }
        return buildOpenMcStatepointArtifact(selectedUri, this.fileService);
    }

    async preview(request: NukeAnalysisRecipePreviewRequest): Promise<NukeAnalysisRecipePreview> {
        const artifact = request.artifact;
        const artifactPath = pathOfArtifactUri(artifact.uri);
        if (!artifactPath) {
            throw new Error('The selected OpenMC statepoint must be an absolute workspace file path.');
        }
        if (!isStatepointExtension(artifactPath)) {
            throw new Error('OpenMC statepoint analysis requires an HDF5 statepoint (.h5 or .hdf5), not a geometry (.h5m) file.');
        }
        let stat: StatLike | undefined;
        if (this.fileService) {
            try {
                stat = (await this.fileService.resolve(URI.fromFilePath(artifactPath), { resolveMetadata: true })) as unknown as StatLike;
            } catch {
                throw new Error('The selected statepoint artifact could not be found in the workspace.');
            }
            if (!stat || typeof stat !== 'object') {
                throw new Error('The selected statepoint artifact could not be found in the workspace.');
            }
            if (stat.isSymbolicLink === true) {
                throw new Error('Symbolic links are not accepted as analysis artifacts.');
            }
            if (stat.isDirectory === true || stat.isFile === false) {
                throw new Error('The selected statepoint artifact is not a regular file.');
            }
        }
        let metadata: StatepointPreviewMetadata | undefined;
        try {
            metadata = this.openmcService ? mapLoadedMetadata(this.openmcService, artifactPath) : undefined;
        } catch {
            metadata = undefined;
        }
        if (!metadata && this.capabilityRegistry && this.capabilityContext) {
            try {
                await this.capabilityRegistry.ready;
                const context = await this.capabilityContext.getContext();
                const activeDataset = context.activeDataset;
                if (typeof activeDataset === 'string' && normalizePathString(activeDataset) === artifactPath) {
                    const summary = this.capabilityRegistry.get('nuke.viz.summarizeStatepoint');
                    if (summary) {
                        const result = await summary.invoke({}, context);
                        if (result.ok) {
                            metadata = mapCapabilitySummary(result.data, artifactPath);
                        }
                    }
                }
            } catch {
                metadata = undefined;
            }
        }
        const pathInfo = notebookRelativeArtifactPath(artifact.uri, request.workspaceRoot, request.notebookUri);
        const notebookUnsaved = pathInfo.warning !== undefined && pathInfo.warning.includes('unsaved');
        const warnings: string[] = [];
        if (pathInfo.warning) {
            warnings.push(pathInfo.warning);
        }
        if (!metadata) {
            warnings.push(
                'No loaded OpenMC statepoint metadata matched this file; the code cell discovers run mode, k-effective, and tallies at runtime. The selected notebook environment must provide openmc.'
            );
        }
        const selectedPlot = selectPlotTally(metadata);
        if (metadata && !selectedPlot && metadata.tallies.length > 0) {
            warnings.push('No non-mesh tally with scores was available in the loaded metadata; the optional plot cell was omitted.');
        }
        const dependencies = selectedPlot ? ['openmc', 'numpy', 'matplotlib'] : ['openmc', 'numpy'];
        const observedRevision = openmcArtifactRevision(stat);
        const revision = artifact.revision ?? observedRevision;
        const cells: NukeAnalysisRecipeCell[] = [
            {
                kind: 'markdown',
                source: buildOriginMarkdown(
                    pathInfo.relativePath,
                    { ...artifact, displayName: artifact.displayName ?? basename(pathInfo.relativePath) },
                    metadata,
                    notebookUnsaved
                )
            },
            { kind: 'code', source: buildInputCheckCell(pathInfo.relativePath) },
            { kind: 'code', source: buildDiscoveryCell(pathInfo.relativePath) },
            { kind: 'code', source: buildSummaryCell(pathInfo.relativePath, metadata) }
        ];
        if (selectedPlot) {
            cells.push({ kind: 'code', source: buildPlotCell(pathInfo.relativePath, selectedPlot) });
        }
        const provenance = buildProvenance(artifact, pathInfo.relativePath, metadata, dependencies, revision, observedRevision);
        return {
            recipeId: OPENMC_STATEPOINT_RECIPE_ID,
            recipeVersion: OPENMC_STATEPOINT_RECIPE_VERSION,
            title: `OpenMC statepoint analysis: ${artifact.displayName ?? basename(pathInfo.relativePath)}`,
            origin: `Completed OpenMC statepoint · ${pathInfo.relativePath} · ${
                metadata
                    ? `${metadata.tallies.length} tally metadata entr${metadata.tallies.length === 1 ? 'y' : 'ies'}`
                    : 'runtime metadata discovery'
            }`,
            artifact: { ...artifact, ...(artifact.displayName ? {} : { displayName: basename(pathInfo.relativePath) }) },
            dependencies,
            cells,
            provenance,
            warnings: [...new Set(warnings)].slice(0, 8),
            openArtifactCommandId: OPENMC_VERIFIED_ARTIFACT_OPEN_COMMAND_ID
        };
    }

    protected async revalidate(artifact: NukeAnalysisArtifact, preview: NukeAnalysisRecipePreview): Promise<boolean> {
        const path = pathOfArtifactUri(artifact.uri);
        if (!path || !isStatepointExtension(path)) {
            return false;
        }
        if (!this.fileService) {
            return artifact.revision === undefined && previewRevision(preview) === undefined;
        }
        let stat: StatLike;
        try {
            stat = (await this.fileService.resolve(URI.fromFilePath(path), { resolveMetadata: true })) as unknown as StatLike;
        } catch {
            return false;
        }
        if (!stat || stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
            return false;
        }
        const currentRevision = openmcArtifactRevision(stat);
        if (!currentRevision) {
            return false;
        }
        const expected = previewFingerprint(preview) ?? artifact.revision ?? previewRevision(preview);
        return expected === undefined || expected === currentRevision;
    }
}

/** Command contribution for `nuke.openmc.analyzeStatepoint`. */
export const OPENMC_ANALYZE_STATEPOINT_COMMAND: Command = {
    id: OPENMC_ANALYZE_STATEPOINT_COMMAND_ID,
    label: 'OpenMC: Analyze Statepoint in Notebook',
    category: 'OpenMC'
};

export interface OpenMCNotebookCommandOutcome {
    readonly ok: boolean;
    readonly status: 'inserted' | 'cancelled' | 'unavailable' | 'error';
    readonly message?: string;
}

@injectable()
export class OpenMCNotebookCommandContribution implements CommandContribution {
    @inject(CommandRegistry)
    protected readonly commands: CommandRegistry;

    @inject(MessageService)
    protected readonly messageService: MessageService;

    @inject(QuickPickService)
    protected readonly quickPickService: QuickPickService;

    @inject(FileDialogService)
    protected readonly fileDialogService: FileDialogService;

    @inject(FileService)
    protected readonly fileService: FileService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(OpenMCService)
    @optional()
    protected readonly openmcService?: OpenMCService;

    registerCommands(registry: CommandRegistry): void {
        registry.registerCommand(OPENMC_ANALYZE_STATEPOINT_COMMAND, {
            execute: () => this.analyzeStatepointInNotebook()
        });
    }

    async analyzeStatepointInNotebook(): Promise<OpenMCNotebookCommandOutcome> {
        if (!this.commands.getCommand(NOTEBOOK_INSERT_ANALYSIS_COMMAND)) {
            const message = 'Nuke Notebook is not installed or enabled; the OpenMC statepoint analysis was not inserted.';
            await this.messageService.info(message);
            return { ok: false, status: 'unavailable', message };
        }
        const roots = this.workspaceRoots();
        if (roots.length === 0) {
            return this.fail('Open a workspace folder before analyzing an OpenMC statepoint in a notebook.');
        }
        let chosenPath: string | undefined;
        const current = await this.currentStatepointPath(roots);
        if (current) {
            const items: Array<ValueQuickPickItem<string>> = [
                {
                    label: `Current statepoint: ${basename(current)}`,
                    description: workspaceRelativeArtifactPath(current, roots[0]),
                    value: current
                },
                {
                    label: '$(folder-opened) Browse for another statepoint...',
                    description: 'Choose an .h5/.hdf5 file inside the workspace',
                    value: '__browse__'
                }
            ];
            let picked: ValueQuickPickItem<string> | undefined;
            try {
                picked = await this.quickPickService.show<ValueQuickPickItem<string>>(items, {
                    title: 'Analyze OpenMC Statepoint in Notebook',
                    placeholder: 'Choose the current statepoint or browse'
                });
            } catch {
                return this.fail('The OpenMC statepoint picker could not be opened.');
            }
            if (!picked) {
                return { ok: false, status: 'cancelled', message: 'OpenMC statepoint analysis cancelled; nothing was inserted.' };
            }
            if (picked.value !== '__browse__') {
                chosenPath = picked.value;
            }
        }
        if (chosenPath === undefined) {
            let selected: URI | undefined;
            try {
                const picked = await this.fileDialogService.showOpenDialog({
                    title: 'Select OpenMC Statepoint',
                    openLabel: 'Analyze in Notebook',
                    canSelectFiles: true,
                    canSelectFolders: false,
                    canSelectMany: false,
                    filters: {
                        'OpenMC Statepoint': ['h5', 'hdf5'],
                        'HDF5 Files': ['h5', 'hdf5'],
                        'All Files': ['*']
                    }
                });
                selected = Array.isArray(picked) ? picked[0] : picked;
            } catch {
                return this.fail('The OpenMC statepoint selection dialog could not be opened.');
            }
            if (!selected) {
                return { ok: false, status: 'cancelled', message: 'OpenMC statepoint analysis cancelled; nothing was inserted.' };
            }
            const selectedUri = selected instanceof URI ? selected : new URI(String(selected));
            if (selectedUri.scheme !== 'file') {
                return this.fail('Choose a workspace statepoint file for OpenMC analysis.');
            }
            const selectedPath = normalizePathString(selectedUri.path.toString());
            chosenPath = selectedPath;
        }
        if (!isStatepointExtension(chosenPath)) {
            return this.fail('OpenMC statepoint analysis accepts .h5 or .hdf5 statepoint artifacts only (not .h5m geometry files).');
        }
        const containingRoot = roots
            .filter((root) => isPathContained(chosenPath, root))
            .sort((left, right) => right.length - left.length)[0];
        if (!containingRoot) {
            return this.fail('Choose a statepoint file inside the open workspace so notebook insertion can verify it.');
        }
        const selectedUri = URI.fromFilePath(chosenPath).normalizePath();
        let artifact: NukeAnalysisArtifact;
        try {
            artifact = await buildOpenMcStatepointArtifact(selectedUri, this.fileService);
        } catch (error) {
            return this.fail(error instanceof Error ? error.message : 'The selected statepoint file could not be resolved for analysis.');
        }
        try {
            await this.commands.executeCommand(NOTEBOOK_INSERT_ANALYSIS_COMMAND, {
                recipeId: OPENMC_STATEPOINT_RECIPE_ID,
                artifact
            });
            return { ok: true, status: 'inserted' };
        } catch {
            return this.fail('The notebook analysis command could not be invoked.');
        }
    }

    protected async currentStatepointPath(roots: readonly string[]): Promise<string | undefined> {
        if (!this.openmcService) {
            return undefined;
        }
        let info: unknown;
        try {
            info = this.openmcService.getCurrentStatepoint?.();
        } catch {
            return undefined;
        }
        if (!isPlainObject(info) || typeof info.file !== 'string') {
            return undefined;
        }
        const path = pathOfArtifactUri(info.file);
        if (!path || !isStatepointExtension(path) || !roots.some((root) => isPathContained(path, root))) {
            return undefined;
        }
        try {
            const stat = (await this.fileService.resolve(URI.fromFilePath(path), { resolveMetadata: true })) as unknown as StatLike;
            if (!stat || stat.isSymbolicLink === true || stat.isDirectory === true || stat.isFile === false) {
                return undefined;
            }
        } catch {
            return undefined;
        }
        return path;
    }

    protected workspaceRoots(): string[] {
        try {
            return this.workspaceService
                .tryGetRoots()
                .map((root) => root.resource.path.toString())
                .filter((root) => root.length > 0)
                .map(normalizePathString);
        } catch {
            return [];
        }
    }

    protected async fail(message: string): Promise<OpenMCNotebookCommandOutcome> {
        const bounded = message.length > 240 ? `${message.slice(0, 237)}...` : message;
        await this.messageService.warn(bounded);
        return { ok: false, status: 'error', message: bounded };
    }
}
