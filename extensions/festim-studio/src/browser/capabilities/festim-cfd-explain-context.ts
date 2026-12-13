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
 * Bounded evidence published by the CFD handoff dialog for the read-only
 * `nuke.festim.explainCfdImport` capability.
 *
 * The dialog builds the snapshot with the pure `buildCfdExplainEvidence`
 * helper (capped arrays, basenames only) and hands it to the host through its
 * explain callback; the host publishes it here before dispatching the
 * Explain-with-AI prompt action, so the capability the model calls reads the
 * same evidence the user was looking at. The store holds at most one
 * snapshot and deep-clones on the way in and out; it never persists to disk.
 *
 * @module festim-studio/browser/capabilities
 */

import { injectable } from '@theia/core/shared/inversify';
import type { FestimCfdExplainEvidence } from '../widgets/festim-dashboard/tabs/cfd-handoff-model';

/** Deep-clone one evidence snapshot (plain JSON data only). */
function cloneEvidence(evidence: FestimCfdExplainEvidence): FestimCfdExplainEvidence {
    return JSON.parse(JSON.stringify(evidence)) as FestimCfdExplainEvidence;
}

/**
 * Singleton store for the active CFD handoff preview evidence. Publishing
 * replaces the previous snapshot; clearing (dialog closed, form changed)
 * makes the capability report that no preview is active.
 */
@injectable()
export class FestimCfdExplainContextService {
    private evidence: FestimCfdExplainEvidence | undefined;

    /** Publish the evidence for the current dialog preview, or clear it with `undefined`. */
    setEvidence(evidence: FestimCfdExplainEvidence | undefined): void {
        this.evidence = evidence !== undefined ? cloneEvidence(evidence) : undefined;
    }

    /** Current evidence snapshot (a copy), or `undefined` when no preview is published. */
    getEvidence(): FestimCfdExplainEvidence | undefined {
        return this.evidence !== undefined ? cloneEvidence(this.evidence) : undefined;
    }

    /** Whether a preview snapshot is currently published. */
    hasEvidence(): boolean {
        return this.evidence !== undefined;
    }

    /** Drop the published snapshot. */
    clear(): void {
        this.evidence = undefined;
    }
}
