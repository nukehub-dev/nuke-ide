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

import type { ExtrudeEnd, ExtrudeParams } from '../../../common/cad-document';
import type { TopologyRef } from '../../../common/topology-refs';
import { validateExtrudeDraft } from './sweep-pipe';

export interface PadDraft {
    length: string;
    axis: 'x' | 'y' | 'z' | 'normal';
    end: ExtrudeEnd;
    symmetric: boolean;
    twoSided: boolean;
    angle: string;
    upToBody: string;
    upToFace?: TopologyRef;
}

export function padDraft(params: ExtrudeParams = {}): PadDraft {
    return {
        length: String(params.length ?? 1),
        axis: params.axis ?? 'normal',
        end: params.end ?? (params.upToFace ? 'upToFace' : 'blind'),
        symmetric: params.symmetric ?? false,
        twoSided: params.twoSided ?? false,
        angle: String(params.angle ?? ''),
        upToBody: params.upToBody ?? '',
        upToFace: params.upToFace
    };
}

type PadValidation = { ok: true; params: ExtrudeParams } | { ok: false; field: 'length' | 'angle' | 'face'; message: string };

// Preserve in-progress numeric text (including partial exponents) in the inputs.
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

/** Save and preview use the same geometry. Keep inactive end settings in the draft only. */
export function validatePad(draft: PadDraft): PadValidation {
    const { end, axis } = draft;
    let params: ExtrudeParams;
    if (end === 'blind') {
        // The shared blind validator requires an explicit axis. An omitted axis
        // follows the sketch normal, including on non-XY datums.
        const result = validateExtrudeDraft({ ...draft, axis: axis === 'normal' ? 'z' : axis, type: 'pad' });
        if (!result.ok || !decimal.test(draft.length.trim())) {
            return { ok: false, field: 'length', message: 'Enter a length greater than zero.' };
        }
        params = result.params;
        if (axis === 'normal') {
            delete params.axis;
        }
    } else {
        params = { end, ...(axis !== 'normal' ? { axis } : {}), symmetric: false };
        if (end === 'upToFace') {
            if (!draft.upToFace) {
                return { ok: false, field: 'face', message: 'Pick a limit face in the viewport.' };
            }
            params.upToFace = draft.upToFace;
        } else if ((end === 'upToFirst' || end === 'upToLast') && draft.upToBody) {
            params.upToBody = draft.upToBody;
        }
    }
    const text = draft.angle.trim();
    const angle = Number(text);
    if ((text && !decimal.test(text)) || !Number.isFinite(angle) || Math.abs(angle) >= 90) {
        return { ok: false, field: 'angle', message: 'Enter an angle greater than −90° and less than 90°.' };
    }
    if (angle !== 0) {
        params.angle = angle;
    }
    return { ok: true, params };
}
