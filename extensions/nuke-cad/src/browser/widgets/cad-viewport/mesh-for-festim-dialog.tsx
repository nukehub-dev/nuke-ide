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
 * “Mesh for FESTIM” options and quality dialogs.
 *
 * The options dialog authors mesh density, optional min/max bounds, element
 * order, and per-volume refinement from the region manifest. Sizes are in CAD
 * model units; the widget applies the document's length scale so FESTIM reads
 * metres. The quality dialog reports counts and advisory element metrics after
 * the build: poor elements warn but never discard a mesh, while a zero-element
 * mesh cannot be handed off.
 *
 * @module nuke-cad/browser/widgets/cad-viewport
 */

import * as React from '@theia/core/shared/react';
import type { DocumentUnits } from '../../../common/cad-document';
import { formatMeshQualityNumber, type FestimMeshQualityAssessment } from '../../../common/festim-mesh-quality';
import type { RegionManifestVolume } from '../../../common/nuke-cad-protocol';
import { NukeDialog, NukeFormRow, NukeSelect } from 'nuke-essentials/lib/theme/browser/components';

/** Mesh options authored by the dialog and passed to the export build. */
export interface FestimMeshOptions {
    /** Global target element size in model units; undefined keeps the backend default. */
    readonly meshSize?: number;
    /** Minimum element size in model units. */
    readonly meshMinSize?: number;
    /** Maximum element size in model units. */
    readonly meshMaxSize?: number;
    /** Element order: 1 linear, 2 quadratic. */
    readonly meshOrder: 1 | 2;
    /** Per-volume target sizes keyed by manifest volume name (or selector). */
    readonly regionMeshSizes: Readonly<Record<string, number>>;
}

/** Default options for a first run: backend defaults with linear elements. */
export const DEFAULT_FESTIM_MESH_OPTIONS: FestimMeshOptions = { meshOrder: 1, regionMeshSizes: {} };

export interface FestimMeshOptionsDialogProps {
    /** Region-manifest volumes offered for refinement; hidden when empty. */
    readonly volumes: readonly RegionManifestVolume[];
    /** Document length unit; undefined for a unitless/legacy document. */
    readonly documentUnits?: DocumentUnits;
    /** Session defaults from the previous run. */
    readonly initial: FestimMeshOptions;
    readonly busy?: boolean;
    readonly onMesh: (options: FestimMeshOptions) => void;
    readonly onCancel: () => void;
}

export interface FestimMeshQualityDialogProps {
    /** Advisory summary of the completed mesh build. */
    readonly assessment: FestimMeshQualityAssessment;
    /** Non-fatal build/mesh warnings (for example an unmatched region refinement). */
    readonly warnings?: readonly string[];
    /** Document length unit, shown with the model-units note. */
    readonly documentUnits?: DocumentUnits;
    readonly busy?: boolean;
    readonly onHandoff: () => void;
    readonly onBack: () => void;
    readonly onCancel: () => void;
}

function unitLabel(units: DocumentUnits | undefined): string {
    return units ?? 'model units';
}

function volumeLabel(volume: RegionManifestVolume): string {
    const name = volume.name?.trim();
    return name !== undefined && name.length > 0 ? name : volume.selector;
}

function initialRegionValues(volumes: readonly RegionManifestVolume[], initial: FestimMeshOptions): Record<string, string> {
    const values: Record<string, string> = {};
    for (const volume of volumes) {
        const label = volumeLabel(volume);
        const override = initial.regionMeshSizes[label];
        const size = override ?? volume.meshSize;
        values[volume.selector] = size !== undefined ? String(size) : '';
    }
    return values;
}

/** Parse a blank-or-positive number, naming the field in every error. */
function parseOptionalSize(raw: string, label: string): number | undefined {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
        return undefined;
    }
    const value = Number(trimmed);
    if (!Number.isFinite(value) || value <= 0) {
        throw new Error(`${label} must be a positive number.`);
    }
    return value;
}

export function FestimMeshOptionsDialog(props: FestimMeshOptionsDialogProps): React.ReactElement {
    const [targetSize, setTargetSize] = React.useState(() => (props.initial.meshSize !== undefined ? String(props.initial.meshSize) : ''));
    const [minSize, setMinSize] = React.useState(() => (props.initial.meshMinSize !== undefined ? String(props.initial.meshMinSize) : ''));
    const [maxSize, setMaxSize] = React.useState(() => (props.initial.meshMaxSize !== undefined ? String(props.initial.meshMaxSize) : ''));
    const [order, setOrder] = React.useState(props.initial.meshOrder === 2 ? '2' : '1');
    const [regionValues, setRegionValues] = React.useState<Record<string, string>>(() => initialRegionValues(props.volumes, props.initial));
    const [error, setError] = React.useState<string | undefined>(undefined);
    const busy = props.busy === true;
    const units = unitLabel(props.documentUnits);

    const clearError = (): void => setError(undefined);

    const setRegionValue = (label: string, value: string): void => {
        setRegionValues((current) => ({ ...current, [label]: value }));
        clearError();
    };

    const submit = (): void => {
        if (busy) {
            return;
        }
        try {
            const meshSize = parseOptionalSize(targetSize, 'Target size');
            const meshMinSize = parseOptionalSize(minSize, 'Minimum size');
            const meshMaxSize = parseOptionalSize(maxSize, 'Maximum size');
            if (meshMinSize !== undefined && meshMaxSize !== undefined && meshMinSize > meshMaxSize) {
                throw new Error('Minimum size must not exceed the maximum size.');
            }
            if (meshSize !== undefined && meshMinSize !== undefined && meshSize < meshMinSize) {
                throw new Error('Target size must not be smaller than the minimum size.');
            }
            if (meshSize !== undefined && meshMaxSize !== undefined && meshSize > meshMaxSize) {
                throw new Error('Target size must not exceed the maximum size.');
            }
            const regionMeshSizes: Record<string, number> = {};
            for (const volume of props.volumes) {
                const label = volumeLabel(volume);
                const size = parseOptionalSize(regionValues[volume.selector] ?? '', `Mesh size for ${label}`);
                if (size !== undefined) {
                    regionMeshSizes[label] = size;
                }
            }
            props.onMesh({
                ...(meshSize !== undefined ? { meshSize } : {}),
                ...(meshMinSize !== undefined ? { meshMinSize } : {}),
                ...(meshMaxSize !== undefined ? { meshMaxSize } : {}),
                meshOrder: order === '2' ? 2 : 1,
                regionMeshSizes
            });
        } catch (parseError) {
            setError(parseError instanceof Error ? parseError.message : String(parseError));
        }
    };

    return (
        <NukeDialog
            title={
                <div className="cad-mesh-for-festim-title">
                    <span>Mesh for FESTIM</span>
                    <span className="cad-mesh-for-festim-subtitle">FEM tetrahedral mesh with the XDMF volume/facet pair</span>
                </div>
            }
            onClose={busy ? undefined : props.onCancel}
            className="cad-mesh-for-festim-dialog"
            maxWidth={620}
            footer={
                <>
                    <span className="cad-mesh-for-festim-summary" role="status">
                        {props.volumes.length > 0
                            ? `${props.volumes.length} region${props.volumes.length === 1 ? '' : 's'} available for refinement.`
                            : 'Global size applies to the whole component.'}
                    </span>
                    <button className="theia-button secondary" onClick={props.onCancel} disabled={busy}>
                        Cancel
                    </button>
                    <button className="theia-button" onClick={submit} disabled={busy}>
                        {busy ? 'Meshing…' : 'Mesh'}
                    </button>
                </>
            }
        >
            <div className="cad-mesh-for-festim-note">
                <span className="codicon codicon-info" />
                <span>
                    Sizes are in {units}; FESTIM receives the mesh in metres through the document length scale. Leave a field blank to use
                    the backend default.
                </span>
            </div>

            <div className="cad-mesh-for-festim-grid">
                <NukeFormRow label={`Target size (${units})`} hint="Global characteristic length. Blank keeps the backend default.">
                    <input
                        type="text"
                        inputMode="decimal"
                        className="cad-mesh-for-festim-input"
                        value={targetSize}
                        aria-label="Target size"
                        onChange={(event) => {
                            setTargetSize(event.target.value);
                            clearError();
                        }}
                    />
                </NukeFormRow>
                <NukeFormRow label={`Minimum size (${units})`} hint="Optional lower bound for element edges.">
                    <input
                        type="text"
                        inputMode="decimal"
                        className="cad-mesh-for-festim-input"
                        value={minSize}
                        aria-label="Minimum size"
                        onChange={(event) => {
                            setMinSize(event.target.value);
                            clearError();
                        }}
                    />
                </NukeFormRow>
                <NukeFormRow label={`Maximum size (${units})`} hint="Optional upper bound; defaults to the target size.">
                    <input
                        type="text"
                        inputMode="decimal"
                        className="cad-mesh-for-festim-input"
                        value={maxSize}
                        aria-label="Maximum size"
                        onChange={(event) => {
                            setMaxSize(event.target.value);
                            clearError();
                        }}
                    />
                </NukeFormRow>
            </div>

            <NukeFormRow label="Element order" hint="Quadratic elements resolve curved boundaries with more nodes per element (tetra10).">
                <NukeSelect
                    value={order}
                    options={[
                        { value: '1', label: '1 (linear)' },
                        { value: '2', label: '2 (quadratic)' }
                    ]}
                    onChange={(value) => {
                        setOrder(value);
                        clearError();
                    }}
                    ariaLabel="Element order"
                />
            </NukeFormRow>

            {props.volumes.length > 0 && (
                <fieldset className="cad-mesh-for-festim-regions">
                    <legend>Per-volume refinement ({units})</legend>
                    <span className="cad-mesh-for-festim-region-hint">
                        Optional size per region-manifest volume; blank keeps the global size or the region's authored size.
                    </span>
                    {props.volumes.map((volume) => {
                        const label = volumeLabel(volume);
                        return (
                            <div className="cad-mesh-for-festim-region-row" key={volume.selector}>
                                <span className="cad-mesh-for-festim-region-name">{label}</span>
                                <input
                                    type="text"
                                    inputMode="decimal"
                                    className="cad-mesh-for-festim-input"
                                    value={regionValues[volume.selector] ?? ''}
                                    aria-label={`Mesh size for ${label}`}
                                    onChange={(event) => setRegionValue(volume.selector, event.target.value)}
                                />
                            </div>
                        );
                    })}
                </fieldset>
            )}

            {error !== undefined && (
                <div className="cad-mesh-for-festim-error" role="alert">
                    {error}
                </div>
            )}
        </NukeDialog>
    );
}

function metricRow(label: string, value: string): React.ReactElement {
    return (
        <div className="cad-mesh-quality-metric" key={label}>
            <span className="cad-mesh-quality-metric-label">{label}</span>
            <span className="cad-mesh-quality-metric-value">{value}</span>
        </div>
    );
}

export function FestimMeshQualityDialog(props: FestimMeshQualityDialogProps): React.ReactElement {
    const assessment = props.assessment;
    const quality = assessment.quality;
    const busy = props.busy === true;
    const unitText = unitLabel(props.documentUnits);
    const warnings = [...new Set([...assessment.warnings, ...(props.warnings ?? [])])];
    const summary = assessment.empty
        ? 'The mesh contains no volume elements, so FESTIM cannot run it.'
        : `The mesh has ${formatMeshQualityNumber(assessment.elementCount, 0)} elements and ${formatMeshQualityNumber(
              assessment.nodeCount,
              0
          )} nodes across ${assessment.blockCount} block${assessment.blockCount === 1 ? '' : 's'} and ${assessment.sidesetCount} sideset${
              assessment.sidesetCount === 1 ? '' : 's'
          }.`;
    return (
        <NukeDialog
            title={
                <div className="cad-mesh-for-festim-title">
                    <span>Mesh Quality</span>
                    <span className="cad-mesh-for-festim-subtitle">
                        {assessment.empty ? 'Empty mesh — handoff blocked' : 'Review the counts and element metrics before handing off'}
                    </span>
                </div>
            }
            onClose={busy ? undefined : props.onCancel}
            className="cad-mesh-quality-dialog"
            maxWidth={560}
            footer={
                <>
                    <span className="cad-mesh-for-festim-summary" role="status" aria-live="polite">
                        {summary}
                    </span>
                    <button className="theia-button secondary" onClick={props.onBack} disabled={busy}>
                        Back
                    </button>
                    <button className="theia-button secondary" onClick={props.onCancel} disabled={busy}>
                        Cancel
                    </button>
                    {!assessment.empty && (
                        <button className="theia-button" onClick={props.onHandoff} disabled={busy}>
                            {assessment.poor ? 'Mesh anyway' : 'Hand to FESTIM'}
                        </button>
                    )}
                </>
            }
        >
            <div className={`cad-mesh-quality-summary${assessment.poor ? ' is-poor' : ''}`} role="status">
                <span className={`codicon ${assessment.poor ? 'codicon-warning' : 'codicon-pass-filled'}`} />
                <span>{summary}</span>
            </div>

            <div className="cad-mesh-quality-metrics" aria-label="Mesh quality metrics">
                {metricRow('Elements', formatMeshQualityNumber(assessment.elementCount, 0))}
                {metricRow('Nodes', formatMeshQualityNumber(assessment.nodeCount, 0))}
                {metricRow('Blocks', String(assessment.blockCount))}
                {metricRow('Sidesets', String(assessment.sidesetCount))}
                {quality !== undefined && metricRow('Min dihedral', `${formatMeshQualityNumber(quality.minDihedralDeg)}°`)}
                {quality !== undefined && metricRow('Max dihedral', `${formatMeshQualityNumber(quality.maxDihedralDeg)}°`)}
                {quality !== undefined && metricRow('Min aspect ratio', formatMeshQualityNumber(quality.minAspectRatio))}
                {quality !== undefined && metricRow('Max aspect ratio', formatMeshQualityNumber(quality.maxAspectRatio))}
                {quality !== undefined && metricRow('Mean aspect ratio', formatMeshQualityNumber(quality.meanAspectRatio))}
            </div>

            {warnings.length > 0 && (
                <ul className="cad-mesh-quality-warnings">
                    {warnings.map((warning) => (
                        <li key={warning}>{warning}</li>
                    ))}
                </ul>
            )}
            {!assessment.empty && (
                <div className="cad-mesh-for-festim-note">
                    <span className="codicon codicon-info" />
                    <span>
                        Quality is advisory: a coarse but valid mesh can still run, and solver convergence depends on the physics and
                        boundary conditions. Export sizes stay in {unitText}; FESTIM reads metres.
                    </span>
                </div>
            )}
        </NukeDialog>
    );
}
