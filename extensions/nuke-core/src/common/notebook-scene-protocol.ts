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
 * Optional host-owned contract for inline notebook 3D scene previews.
 *
 * Notebook validates bounded inline mesh data and asks a registered provider
 * to mount a disposable scene into a host element. Providers receive plain
 * geometry/scalar data only; the contract carries no filesystem, session,
 * command, network or widget authority. A bare build has zero providers and
 * therefore renders only truthful fallbacks.
 *
 * @module nuke-core/common
 */

import type { Disposable } from '@theia/core/lib/common/disposable';

export const NUKE_NOTEBOOK_SCENE_PROVIDER_VERSION = 1;

export const NUKE_NOTEBOOK_SCENE_LIMITS = {
    maxActivePerEditor: 2,
    maxActiveApplicationWide: 4
} as const;

export type NotebookSceneVector3 = readonly [number, number, number];

export interface NotebookSceneBounds {
    readonly min: NotebookSceneVector3;
    readonly max: NotebookSceneVector3;
}

export interface NotebookSceneScalarField {
    readonly name: string;
    readonly association: 'point' | 'cell';
    /** One finite value per point or cell; missing values are represented as NaN. */
    readonly values: Float32Array;
    readonly range: readonly [number, number] | null;
    readonly unit?: string;
    readonly missingCount?: number;
    readonly missingLabel?: string;
}

export interface NotebookSceneMesh {
    /** Optional sRGB triples, one per vertex, for solid part colors. */
    readonly vertexColors?: Uint8Array;
    /** Vertex positions, three finite coordinates per vertex. */
    readonly positions: Float32Array;
    /** Optional triangle indices; absent when the provider should render points/lines. */
    readonly indices?: Uint32Array;
    readonly vertexCount: number;
    readonly triangleCount: number;
    readonly bounds: NotebookSceneBounds;
    readonly fields: readonly NotebookSceneScalarField[];
    readonly name?: string;
    readonly unit?: string;
    readonly datasetKind?: 'mesh' | 'points' | 'lines';
}

export interface NotebookSceneMountOptions {
    readonly theme: 'light' | 'dark';
    readonly label: string;
    readonly reducedMotion?: boolean;
    readonly initialColorBy?: string;
    readonly onContextLost?: () => void;
    readonly onContextRestored?: () => void;
}

export interface NotebookSceneHandle {
    /** Recompute the camera aspect and renderer size after a host resize. */
    resize(): void;
    /** Restore the fitted camera, optionally selecting a standard preset. */
    resetView(direction?: 'iso' | 'top' | 'front' | 'right'): void;
    /** Select a supported color-by value; returns false when unsupported. */
    setColorBy(selection: string): boolean;
    /** Capture a PNG data URL of the current scene. */
    screenshot(): Promise<string | undefined>;
    /** Release every WebGL resource, listener, observer and animation frame. */
    dispose(): void;
}

export interface NotebookSceneProvider {
    readonly id: string;
    readonly label: string;
    readonly version: number;
    mount(host: HTMLElement, mesh: NotebookSceneMesh, options: NotebookSceneMountOptions): Promise<NotebookSceneHandle>;
}

export interface NukeNotebookSceneContribution {
    registerNotebookScenes(registry: NukeNotebookSceneRegistry): void;
}

/** Inversify contribution token for optional notebook scene providers. */
export const NukeNotebookSceneContribution = Symbol('NukeNotebookSceneContribution');

export interface NotebookSceneSlot {
    dispose(): void;
}

export interface NukeNotebookSceneRegistry {
    readonly hasProvider: boolean;
    readonly onDidChange: import('@theia/core/lib/common/event').Event<void>;
    getProvider(): NotebookSceneProvider | undefined;
    listProviders(): readonly NotebookSceneProvider[];
    register(provider: NotebookSceneProvider): Disposable;
    /** Reserve one active scene within per-editor and application-wide budgets. */
    acquireSceneSlot(ownerKey: string): NotebookSceneSlot | undefined;
    readonly activeSceneCount: number;
}

export const NukeNotebookSceneRegistry = Symbol('NukeNotebookSceneRegistry');
