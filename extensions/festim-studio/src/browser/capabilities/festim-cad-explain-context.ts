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
 * Bounded evidence published by the dashboard at CAD mesh import time for the
 * read-only `nuke.festim.explainCadImport` capability.
 *
 * Unlike the CFD dialog, the CAD handoff has no preview dialog: importing
 * builds and adopts the scaffold immediately, so the dashboard publishes the
 * snapshot built by `buildCadExplainEvidence` right after the scaffold is
 * adopted and the Mesh tab's Explain button dispatches the matching prompt
 * action. The store holds at most one snapshot and deep-clones on the way in
 * and out; it never persists to disk. The dashboard clears the snapshot when
 * a project reload carries a different case identity.
 *
 * @module festim-studio/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import type { FestimCadExplainEvidence } from './festim-cad-explain-model';

/** Deep-clone one evidence snapshot (plain JSON data only). */
function cloneEvidence(evidence: FestimCadExplainEvidence): FestimCadExplainEvidence {
    return JSON.parse(JSON.stringify(evidence)) as FestimCadExplainEvidence;
}

/**
 * Singleton store for the last CAD mesh import evidence. Publishing replaces
 * the previous snapshot; clearing (a different case was loaded) makes the
 * capability report that no import is active.
 */
@injectable()
export class FestimCadExplainContextService {
    private evidence: FestimCadExplainEvidence | undefined;

    /** Publish the evidence for the current CAD import, or clear it with `undefined`. */
    setEvidence(evidence: FestimCadExplainEvidence | undefined): void {
        this.evidence = evidence !== undefined ? cloneEvidence(evidence) : undefined;
    }

    /** Current evidence snapshot (a copy), or `undefined` when no import is published. */
    getEvidence(): FestimCadExplainEvidence | undefined {
        return this.evidence !== undefined ? cloneEvidence(this.evidence) : undefined;
    }

    /** Whether an import snapshot is currently published. */
    hasEvidence(): boolean {
        return this.evidence !== undefined;
    }

    /** Drop the published snapshot. */
    clear(): void {
        this.evidence = undefined;
    }
}
