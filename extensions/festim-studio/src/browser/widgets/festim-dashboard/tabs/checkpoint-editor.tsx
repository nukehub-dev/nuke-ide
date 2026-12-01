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
 * Shared checkpoint import editor (`read_function_from_file`).
 *
 * The filename drives the io4dolfinx backend (`.bp` → `adios2`, `.h5` →
 * `h5py`), the same-mesh default, and the visualisation-format refusal. The
 * advanced fields (stored function name, timestamp, family, order, source
 * format) mirror the arguments FESTIM reads back; the compact row keeps the
 * common same-mesh restart visible without opening them.
 *
 * @module festim-studio/browser/widgets/festim-dashboard/tabs
 */

import * as React from '@theia/core/shared/react';
import { NukeFormRow, NukeSelect, Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import type { FestimCheckpointBackend, FestimCheckpointImport, FestimMesh } from '../../../../common/festim-state-schema';
import { inferCheckpointBackend } from '../../../../common/festim-state-schema';
import { numberInputValue, parseNumberInput } from './festim-permeation-state';

export interface CheckpointEditorProps {
    /** Fieldset label prefix; every control gets `${label} <field>`. */
    label: string;
    /** Current checkpoint entry (`undefined` while the editor is empty). */
    checkpoint: FestimCheckpointImport | undefined;
    /** Case meshes available as the interpolation target. */
    meshes: FestimMesh[];
    /** Commit the edited checkpoint import. */
    onChange: (checkpoint: FestimCheckpointImport) => void;
    /** Remove the checkpoint import and fall back to the owning value source. */
    onClear: () => void;
    /** Default stored function name (`f` for the temperature field). */
    defaultName?: string;
    /** Temperature-only source format (visualisation formats are refused). */
    sourceFormat?: string;
    /** Optional native picker for the checkpoint file. */
    onBrowse?: () => Promise<string | undefined>;
}

/** Visualisation filename suffixes that cannot be read back as a checkpoint. */
function isVisualisationFilename(filename: string): boolean {
    const lower = filename.toLowerCase();
    return lower.endsWith('.vtkhdf') || lower.endsWith('.vtx') || lower.endsWith('.xdmf');
}

/** Reusable checkpoint import editor. */
export function CheckpointEditor(props: CheckpointEditorProps): React.ReactElement {
    const [advanced, setAdvanced] = React.useState(false);
    const [timestampText, setTimestampText] = React.useState(numberInputValue(props.checkpoint?.timestamp));
    const [orderText, setOrderText] = React.useState(props.checkpoint?.order !== undefined ? String(props.checkpoint.order) : '');

    const firstMeshId = props.meshes[0]?.id;
    const checkpoint = props.checkpoint;
    const filename = checkpoint?.filename ?? '';
    const inferredBackend = inferCheckpointBackend(filename);
    const backend: FestimCheckpointBackend = checkpoint?.backend ?? inferredBackend ?? 'adios2';
    const meshId = checkpoint?.meshId ?? firstMeshId;
    const interpolated = meshId !== undefined && firstMeshId !== undefined && meshId !== firstMeshId;
    const sourceFormat =
        props.sourceFormat ?? (isVisualisationFilename(filename) ? 'visualisation (refused)' : filename.length > 0 ? 'checkpoint' : '');
    const filenameError =
        checkpoint !== undefined && filename.trim().length === 0
            ? 'Pick a checkpoint file (.bp or .h5).'
            : isVisualisationFilename(filename)
              ? 'Visualisation formats store mesh-node values, not a dofmap, and cannot be read back. Use a checkpoint export (.bp/.h5).'
              : filename.trim().length > 0 && !filename.toLowerCase().endsWith('.bp') && !filename.toLowerCase().endsWith('.h5')
                ? 'Use a .bp (adios2) or .h5 (h5py) checkpoint file.'
                : undefined;
    const backendError =
        inferredBackend !== undefined && checkpoint?.backend !== undefined && checkpoint.backend !== inferredBackend
            ? `Backend ${checkpoint.backend} does not match ${inferredBackend === 'h5py' ? '.h5' : '.bp'}; use ${inferredBackend}.`
            : undefined;
    const timestamp = checkpoint?.timestamp;
    const timestampError =
        timestamp !== undefined && (!Number.isFinite(timestamp) || timestamp < 0)
            ? 'Timestamp must be a finite number of seconds (>= 0).'
            : undefined;
    const order = checkpoint?.order;
    const orderError = order !== undefined && (!Number.isInteger(order) || order < 0) ? 'Order must be a non-negative integer.' : undefined;

    const base = (): FestimCheckpointImport => ({
        ...checkpoint,
        filename: checkpoint?.filename ?? '',
        name: checkpoint?.name ?? props.defaultName,
        timestamp: checkpoint?.timestamp ?? 0,
        backend: checkpoint?.backend ?? inferredBackend ?? 'adios2',
        meshId: checkpoint?.meshId ?? firstMeshId
    });

    const emit = (updates: Partial<FestimCheckpointImport>): void => {
        props.onChange({ ...base(), ...updates });
    };

    const emitFilename = (nextFilename: string): void => {
        const inferred = inferCheckpointBackend(nextFilename);
        emit({ filename: nextFilename, ...(inferred !== undefined ? { backend: inferred } : {}) });
    };

    const meshOptions = [
        { value: 'same', label: firstMeshId !== undefined ? `Same mesh (${firstMeshId})` : 'Same mesh' },
        ...props.meshes
            .filter((mesh) => mesh.id !== firstMeshId)
            .map((mesh) => ({ value: String(mesh.id), label: `Mesh ${mesh.id}${mesh.name !== undefined ? ` (${mesh.name})` : ''}` }))
    ];
    const meshValue = meshId === undefined || meshId === firstMeshId ? 'same' : String(meshId);

    return (
        <div className="festim-checkpoint-editor">
            <NukeFormRow
                label="Checkpoint file"
                hint="Project-relative or absolute `.bp` (adios2) or `.h5` (h5py) file written by a checkpoint export."
            >
                <div className="festim-inline-controls">
                    <input
                        aria-label={`${props.label} file`}
                        className="theia-input festim-text-input"
                        type="text"
                        value={filename}
                        placeholder="state.bp"
                        onChange={(event) => emitFilename(event.target.value)}
                    />
                    {props.onBrowse !== undefined && (
                        <Tooltip content="Browse for a checkpoint file (.bp or .h5)." position="bottom">
                            <button
                                type="button"
                                className="theia-button secondary festim-action-button"
                                onClick={() => {
                                    void props.onBrowse?.().then((picked) => {
                                        if (picked !== undefined && picked.length > 0) {
                                            emitFilename(picked);
                                        }
                                    });
                                }}
                            >
                                <i className="codicon codicon-folder-opened" aria-hidden="true" />
                                <span className="festim-action-label">Browse…</span>
                            </button>
                        </Tooltip>
                    )}
                </div>
            </NukeFormRow>
            {filenameError !== undefined && <p className="festim-error">{filenameError}</p>}
            <NukeFormRow
                label="Mesh"
                hint="Same mesh keeps the case mesh; another mesh interpolates the checkpoint with read_function_from_file(..., mesh=...)."
            >
                <NukeSelect
                    ariaLabel={`${props.label} mesh`}
                    value={meshValue}
                    options={meshOptions}
                    onChange={(value) => {
                        if (value === 'same') {
                            emit({ meshId: firstMeshId });
                        } else {
                            emit({ meshId: Number(value) });
                        }
                    }}
                />
            </NukeFormRow>
            {interpolated && (
                <p className="festim-warning">
                    This checkpoint is interpolated onto mesh {meshId} with `read_function_from_file(..., mesh=...)`. The checkpoint file
                    must carry the mesh it was written on, and the function space (family/order) must match.
                </p>
            )}
            <NukeFormRow label="Backend" hint="`.bp` uses adios2; `.h5` uses h5py. The filename sets this automatically.">
                <NukeSelect
                    ariaLabel={`${props.label} backend`}
                    value={backend}
                    options={[
                        { value: 'adios2', label: 'adios2 (.bp)' },
                        { value: 'h5py', label: 'h5py (.h5)' }
                    ]}
                    onChange={(value) => emit({ backend: value as FestimCheckpointBackend })}
                />
            </NukeFormRow>
            {backendError !== undefined && <p className="festim-error">{backendError}</p>}
            <div className="festim-inline-controls">
                <Tooltip
                    content="Show the stored function name, timestamp, function-space family/order, and source format."
                    position="bottom"
                >
                    <button
                        type="button"
                        className="theia-button secondary festim-action-button"
                        aria-label={`${props.label} advanced`}
                        aria-expanded={advanced}
                        onClick={() => setAdvanced(!advanced)}
                    >
                        <i className={`codicon ${advanced ? 'codicon-chevron-up' : 'codicon-chevron-down'}`} aria-hidden="true" />
                        <span className="festim-action-label">Advanced</span>
                    </button>
                </Tooltip>
                {checkpoint !== undefined && (
                    <Tooltip content="Clear the checkpoint import and return to the value source." position="bottom">
                        <button
                            type="button"
                            className="theia-button secondary festim-action-button"
                            aria-label={`${props.label} clear`}
                            onClick={props.onClear}
                        >
                            <i className="codicon codicon-trashcan" aria-hidden="true" />
                            <span className="festim-action-label">Clear checkpoint</span>
                        </button>
                    </Tooltip>
                )}
            </div>
            {advanced && (
                <div className="festim-checkpoint-advanced">
                    <NukeFormRow
                        label="Stored name"
                        hint={
                            props.defaultName !== undefined
                                ? `Name the function was written under (default ${props.defaultName}).`
                                : 'Name the function was written under (the species name for concentration restarts).'
                        }
                    >
                        <input
                            aria-label={`${props.label} name`}
                            className="theia-input festim-text-input"
                            type="text"
                            value={checkpoint?.name ?? ''}
                            placeholder={props.defaultName ?? 'H'}
                            onChange={(event) => emit({ name: event.target.value })}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Timestamp (s)" hint="Stored write time; finite and >= 0.">
                        <input
                            aria-label={`${props.label} timestamp`}
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="decimal"
                            value={timestampText}
                            placeholder="0"
                            onChange={(event) => {
                                setTimestampText(event.target.value);
                                const parsed = parseNumberInput(event.target.value);
                                if (Number.isFinite(parsed)) {
                                    emit({ timestamp: parsed });
                                } else if (event.target.value.trim().length === 0) {
                                    emit({ timestamp: 0 });
                                }
                            }}
                        />
                    </NukeFormRow>
                    {timestampError !== undefined && <p className="festim-error">{timestampError}</p>}
                    <NukeFormRow label="Family" hint="Function-space family the checkpoint was written with (`P` by default).">
                        <input
                            aria-label={`${props.label} family`}
                            className="theia-input festim-text-input"
                            type="text"
                            value={checkpoint?.family ?? ''}
                            placeholder="P"
                            onChange={(event) => emit({ family: event.target.value })}
                        />
                    </NukeFormRow>
                    <NukeFormRow label="Order" hint="Function-space order matching the written space (default 1).">
                        <input
                            aria-label={`${props.label} order`}
                            className="theia-input festim-number-input"
                            type="text"
                            inputMode="numeric"
                            value={orderText}
                            placeholder="1"
                            onChange={(event) => {
                                setOrderText(event.target.value);
                                const parsed = parseNumberInput(event.target.value);
                                if (Number.isInteger(parsed) && parsed >= 0) {
                                    emit({ order: parsed });
                                } else if (event.target.value.trim().length === 0) {
                                    emit({ order: undefined });
                                }
                            }}
                        />
                    </NukeFormRow>
                    {orderError !== undefined && <p className="festim-error">{orderError}</p>}
                    <NukeFormRow
                        label="Source format"
                        hint="Only checkpoint exports can be read back; visualisation formats (vtx/vtkhdf/xdmf) store mesh-node values."
                    >
                        <span className="festim-placeholder-value" aria-label={`${props.label} source format`}>
                            {sourceFormat.length > 0 ? sourceFormat : 'checkpoint (.bp/.h5)'}
                        </span>
                    </NukeFormRow>
                </div>
            )}
        </div>
    );
}
