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
 * Frontend state manager for the active CAD model.
 *
 * Holds the current script path, the latest build result, and the selected
 * solid/face. UI components observe this state via React state or direct
 * injection.
 *
 * @module nuke-cad/browser/state
 */

import { injectable } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common/event';
import { GeometryBuildResult, RegionManifestData, SandboxedScriptBuildResult } from '../../common/nuke-cad-protocol';
import {
    clearVisibilityState,
    describeIsolationStatus,
    emptyVisibilityState,
    exitIsolationState,
    hideSolidIds,
    isolateSolidIds,
    setHiddenSolidIdsManual,
    showAllSolidsState,
    showSolidIds,
    toVisibilitySnapshot,
    type IsolationStatusDescriptor,
    type SolidVisibilityOperationResult,
    type SolidVisibilitySnapshot,
    type SolidVisibilityState,
    type SolidVisibilityTransition
} from './solid-isolation';

export interface CadModel {
    readonly scriptPath: string;
    readonly result: GeometryBuildResult;
    readonly manifest?: RegionManifestData;
    /**
     * True when the model was built from an AI-authored script inside the
     * bubblewrap sandbox. Sandboxed models must never be rebuilt or exported
     * through the unsandboxed geometry path.
     */
    readonly sandboxed?: boolean;
}

/**
 * Adapt a sandboxed script build result to the viewport's geometry result.
 *
 * The sandbox returns display artifacts only (no DAGMC/FEM exports or region
 * manifest), so the model carries the sandbox flag and metadata explicitly.
 */
export function sandboxedGeometryResult(result: SandboxedScriptBuildResult): GeometryBuildResult {
    return {
        success: result.success,
        ...(result.error !== undefined ? { error: result.error } : {}),
        ...(result.tessPath !== undefined ? { tessPath: result.tessPath } : {}),
        ...(result.stepPath !== undefined ? { stepPath: result.stepPath } : {}),
        ...(result.solidCount !== undefined ? { solidCount: result.solidCount } : {}),
        ...(result.faceCount !== undefined ? { faceCount: result.faceCount } : {}),
        ...(result.triangleCount !== undefined ? { triangleCount: result.triangleCount } : {}),
        ...(result.boundingBox !== undefined ? { boundingBox: result.boundingBox } : {}),
        ...(result.warnings !== undefined ? { warnings: [...result.warnings] } : {}),
        ...(result.sandbox !== undefined ? { sandbox: result.sandbox } : {}),
        ...(sandboxedRegionManifest(result) !== undefined ? { regionManifest: sandboxedRegionManifest(result) } : {}),
        sandboxed: true
    };
}

/** Region manifest when the sandbox backend reports one (it normally does not). */
export function sandboxedRegionManifest(result: SandboxedScriptBuildResult): RegionManifestData | undefined {
    return (result as SandboxedScriptBuildResult & { readonly regionManifest?: RegionManifestData }).regionManifest;
}

export interface CadSelection {
    /**
     * Primary (last-clicked) solid; drives the properties panel and
     * fit-to-selection. Undefined when the selection is empty.
     */
    readonly solidId?: number;
    /** Precise face of the primary solid from a viewport pick, if any. */
    readonly faceId?: number;
    /**
     * Additional highlighted solids (Ctrl/Cmd-click multi-select in the Model
     * Outline). Always includes ``solidId`` when present; ignored when absent.
     */
    readonly solidIds?: readonly number[];
}

/**
 * Optional per-solid geometric properties attached by newer tessellation
 * payloads (older backends omit the key entirely). Values are in model units.
 */
export interface TessSolidProperties {
    readonly volume?: number;
    readonly area?: number;
    readonly bbox?: { readonly min: number[]; readonly max: number[] };
    readonly centerOfMass?: number[];
}

/** Lightweight per-solid summary extracted from the tessellation payload. */
export interface SolidSummary {
    readonly solidId: number;
    readonly bodyId?: string;
    readonly faceCount: number;
    readonly edgeCount: number;
    readonly triangleCount: number;
    readonly properties?: TessSolidProperties;
}

@injectable()
export class NukeCadStateManager {
    private _model?: CadModel;
    private _selection: CadSelection = {};
    private _solidSummaries: readonly SolidSummary[] = [];
    /** Hidden solids plus the optional one-level isolation session (viewport state). */
    private _visibilityState: SolidVisibilityState = emptyVisibilityState();
    private _visibilitySnapshot: SolidVisibilitySnapshot = toVisibilitySnapshot(this._visibilityState);

    private readonly onModelChangeEmitter = new Emitter<CadModel | undefined>();
    readonly onModelChange: Event<CadModel | undefined> = this.onModelChangeEmitter.event;

    private readonly onSelectionChangeEmitter = new Emitter<CadSelection>();
    readonly onSelectionChange: Event<CadSelection> = this.onSelectionChangeEmitter.event;

    private readonly onSolidSummariesChangeEmitter = new Emitter<readonly SolidSummary[]>();
    readonly onSolidSummariesChange: Event<readonly SolidSummary[]> = this.onSolidSummariesChangeEmitter.event;

    private readonly onHiddenSolidsChangeEmitter = new Emitter<readonly number[]>();
    readonly onHiddenSolidsChange: Event<readonly number[]> = this.onHiddenSolidsChangeEmitter.event;

    private readonly onVisibilityChangeEmitter = new Emitter<SolidVisibilitySnapshot>();
    readonly onVisibilityChange: Event<SolidVisibilitySnapshot> = this.onVisibilityChangeEmitter.event;

    get model(): CadModel | undefined {
        return this._model;
    }

    get scriptPath(): string | undefined {
        return this._model?.scriptPath;
    }

    setModel(model: CadModel | undefined): void {
        this._model = model;
        // Solid indices are positional and can shuffle between builds; stale
        // hide/isolation state would silently mask the wrong geometry. Clear
        // even when the next model reuses the same positional ids.
        this.applyVisibilityTransition(clearVisibilityState(this._visibilityState));
        this.onModelChangeEmitter.fire(model);
    }

    get selection(): CadSelection {
        return this._selection;
    }

    setSelection(selection: CadSelection): void {
        this._selection = selection;
        this.onSelectionChangeEmitter.fire(selection);
    }

    get solidSummaries(): readonly SolidSummary[] {
        return this._solidSummaries;
    }

    /**
     * Called by the viewport after each tessellation parse; [] clears stale
     * data. New solid summaries invalidate hidden/isolation state because
     * positional solid ids belong to one geometry generation.
     */
    setSolidSummaries(summaries: readonly SolidSummary[]): void {
        this._solidSummaries = summaries;
        this.applyVisibilityTransition(clearVisibilityState(this._visibilityState));
        this.onSolidSummariesChangeEmitter.fire(summaries);
    }

    /** Frozen read-only hidden + isolation state snapshot. */
    get visibilitySnapshot(): SolidVisibilitySnapshot {
        return this._visibilitySnapshot;
    }

    get hiddenSolidIds(): readonly number[] {
        return this._visibilitySnapshot.hiddenSolidIds;
    }

    /** Remembered hidden set while isolated; undefined means no session. */
    get isolationStartingHiddenSolidIds(): readonly number[] | undefined {
        return this._visibilitySnapshot.isolationStartingHiddenSolidIds;
    }

    get isIsolated(): boolean {
        return this._visibilitySnapshot.isIsolated;
    }

    get canExitIsolation(): boolean {
        return this._visibilitySnapshot.canExitIsolation;
    }

    /** Viewport/outline status contract (status text, exit availability, snapshot). */
    get isolationStatus(): IsolationStatusDescriptor {
        return describeIsolationStatus(this._visibilitySnapshot);
    }

    isSolidHidden(solidId: number): boolean {
        return this._visibilitySnapshot.hiddenSolidIds.includes(solidId);
    }

    /**
     * Raw manual visibility replacement kept compatible with existing callers.
     * Normalizes positive known ids and preserves an active isolation session.
     */
    setHiddenSolidIds(ids: readonly number[]): void {
        const known = this.knownSolidIds();
        const transition = setHiddenSolidIdsManual(this._visibilityState, ids, known.length > 0 ? known : undefined);
        this.applyVisibilityTransition(transition);
    }

    /** Hide known solids (manual visibility; preserves any isolation session). */
    hideSolids(ids: readonly number[]): SolidVisibilityOperationResult {
        return this.applyVisibilityTransition(hideSolidIds(this._visibilityState, ids, this.knownSolidIds()));
    }

    /** Show known solids (manual visibility; preserves any isolation session). */
    showSolids(ids: readonly number[]): SolidVisibilityOperationResult {
        return this.applyVisibilityTransition(showSolidIds(this._visibilityState, ids, this.knownSolidIds()));
    }

    /**
     * Isolate known target solids. The first isolation remembers the starting
     * hidden set; re-isolation keeps that original set and replaces the
     * temporary view. Refuses when no valid target is known.
     */
    isolateSolids(ids: readonly number[]): SolidVisibilityOperationResult {
        return this.applyVisibilityTransition(isolateSolidIds(this._visibilityState, ids, this.knownSolidIds()));
    }

    /** Restore the remembered starting hidden set and clear the isolation session. */
    exitIsolation(): SolidVisibilityOperationResult {
        return this.applyVisibilityTransition(exitIsolationState(this._visibilityState));
    }

    /** Clear both hidden solids and any isolation session. */
    showAllSolids(): SolidVisibilityOperationResult {
        return this.applyVisibilityTransition(showAllSolidsState(this._visibilityState));
    }

    private knownSolidIds(): readonly number[] {
        const ids = new Set<number>();
        for (const summary of this._solidSummaries) {
            if (Number.isInteger(summary.solidId) && summary.solidId > 0) {
                ids.add(summary.solidId);
            }
        }
        return [...ids].sort((a, b) => a - b);
    }

    private applyVisibilityTransition(transition: SolidVisibilityTransition): SolidVisibilityOperationResult {
        if (transition.success && transition.changed) {
            const snapshot = toVisibilitySnapshot(transition.state);
            this._visibilityState = transition.state;
            this._visibilitySnapshot = snapshot;
            this.onHiddenSolidsChangeEmitter.fire(snapshot.hiddenSolidIds);
            this.onVisibilityChangeEmitter.fire(snapshot);
        }
        return {
            success: transition.success,
            changed: transition.changed,
            ...(transition.error !== undefined ? { error: transition.error } : {}),
            snapshot: this._visibilitySnapshot
        };
    }
}
