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
 * Boolean tool-body viewport picks.
 *
 * Boolean features consume a target body plus a list of tool bodies, so the
 * pick mode stays active across clicks: each clicked body toggles in or out
 * of the dialog's tool list (the same state the dropdown writes), and the
 * mode ends via Done, Escape, or right-click — mirroring
 * the dress-up/hole pick modes. Picks resolve against the document's current
 * bodies, so a stale or body-less solid can never enter the list.
 *
 * @module nuke-cad/browser/widgets
 */

import { type FeatureType } from '../../../common/cad-document';

/** Active boolean pick mode, shared by the viewport, overlay, and dialog. */
export interface BooleanToolPickMode {
    readonly type: FeatureType;
}

/** Build the request for a boolean tool-body pick. */
export function booleanToolPickRequest(type: FeatureType): BooleanToolPickMode {
    return { type };
}

/**
 * Resolve a picked body id against the document bodies (mirrors
 * `resolveCurvePick`): returns the id only when a body still owns it.
 */
export function resolveBooleanToolPick(bodies: readonly { readonly id: string }[], candidate: unknown): string | undefined {
    if (typeof candidate !== 'string' || candidate === '') {
        return undefined;
    }
    return bodies.some((body) => body.id === candidate) ? candidate : undefined;
}

/** Outcome of toggling one picked body in the dialog's tool list. */
export type BooleanToolToggle =
    { readonly ok: true; readonly toolBodies: readonly string[] } | { readonly ok: false; readonly error: string };

/**
 * Toggle `bodyId` in the tool-body list: append when absent, remove when
 * present. The target body can never be its own tool body.
 */
export function toggleBooleanToolBody(current: readonly string[], bodyId: string, targetBodyId: string): BooleanToolToggle {
    if (bodyId === targetBodyId) {
        return { ok: false, error: 'The target body cannot also be a tool body.' };
    }
    if (current.includes(bodyId)) {
        return { ok: true, toolBodies: current.filter((id) => id !== bodyId) };
    }
    return { ok: true, toolBodies: [...current, bodyId] };
}
