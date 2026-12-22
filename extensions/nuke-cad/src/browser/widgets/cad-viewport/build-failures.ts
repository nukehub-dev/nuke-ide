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

import type { FeatureDef } from '../../../common/cad-document';
import type { FeatureResult } from '../../../common/nuke-cad-protocol';

export interface BuildFailure {
    readonly label: string;
    readonly message: string;
    readonly target?: { readonly id: string; readonly editable: boolean };
}

/** A body or sketch name in a diagnostic is not evidence of feature ownership. */
export function buildFailures(features: readonly FeatureDef[], results: readonly FeatureResult[]): BuildFailure[] {
    const failed = results.filter((result) => result.status === 'failed');
    if (failed.length === 0) {
        return [];
    }
    const byId = new Map<string, FeatureDef | undefined>();
    for (const feature of features) {
        byId.set(feature.id, byId.has(feature.id) ? undefined : feature);
    }
    return failed.map(({ featureId, error }) => {
        const feature = featureId?.trim() ? byId.get(featureId) : undefined;
        return {
            label: feature?.name || featureId?.trim() || 'Unknown feature',
            message: error?.trim() || 'The builder did not provide an error message.',
            target: feature && !feature.suppressed ? { id: feature.id, editable: feature.type !== 'import' } : undefined
        };
    });
}
