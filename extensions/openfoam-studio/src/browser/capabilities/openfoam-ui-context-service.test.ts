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

import { describe, expect, it, vi } from 'vitest';
import {
    OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL,
    OPENFOAM_UI_CONTEXT_MAX_MISSING,
    OPENFOAM_UI_CONTEXT_MAX_PATH,
    OpenFOAMUiContextService
} from './openfoam-ui-context-service';

describe('OpenFOAMUiContextService', () => {
    it('starts hidden and publishes the bounded dashboard snapshot', () => {
        const service = new OpenFOAMUiContextService();
        expect(service.getSnapshot()).toEqual({ dashboardVisible: false });

        service.publish({
            dashboardVisible: true,
            activeTab: { id: 'run', label: 'Run' },
            runState: 'running',
            validationSummary: { errors: 1, warnings: 2, valid: false },
            templateId: 'slab-1d-1g',
            projectFile: '/workspace/openfoam-cases/slab.nuke-openfoam',
            dirty: true,
            environmentReady: false,
            environmentMissing: ['foamForNuclear', 'GeN-Foam'],
            run: {
                status: 'running',
                phase: 'running',
                keff: 1.024,
                power: 1250000,
                residualCount: 3,
                logTail: 'Time = 0.5\nkeff = 1.024',
                startedAt: '2026-01-01T00:00:00.000Z'
            }
        });

        expect(service.getSnapshot()).toMatchObject({
            dashboardVisible: true,
            activeTab: { id: 'run', label: 'Run' },
            runState: 'running',
            templateId: 'slab-1d-1g',
            dirty: true,
            environmentReady: false,
            environmentMissing: ['foamForNuclear', 'GeN-Foam']
        });
        expect(service.getSnapshot().run?.keff).toBe(1.024);
        expect(Object.isFrozen(service.getSnapshot())).toBe(true);
        expect(Object.isFrozen(service.getSnapshot().run)).toBe(true);
        expect(Object.isFrozen(service.getSnapshot().environmentMissing)).toBe(true);
        service.dispose();
    });

    it('only fires when the sanitized snapshot actually changes', () => {
        const service = new OpenFOAMUiContextService();
        const listener = vi.fn();
        const subscription = service.onDidChange(listener);

        service.publish({ dashboardVisible: false });
        expect(listener).not.toHaveBeenCalled();

        service.publish({ dashboardVisible: true, activeTab: { id: 'case', label: 'Case' } });
        service.publish({ dashboardVisible: true, activeTab: { id: 'case', label: 'Case' } });
        expect(listener).toHaveBeenCalledTimes(1);

        service.publish({ dashboardVisible: true, activeTab: { id: 'results', label: 'Results' } });
        expect(listener).toHaveBeenCalledTimes(2);

        subscription.dispose();
        service.publish({ dashboardVisible: false });
        expect(listener).toHaveBeenCalledTimes(2);
        service.dispose();
    });

    it('sanitizes control characters, oversized strings, lists, logs, and numbers', () => {
        const service = new OpenFOAMUiContextService();
        service.publish({
            dashboardVisible: true,
            activeTab: { id: 'run\u0000', label: 'Run\u007f'.repeat(OPENFOAM_UI_CONTEXT_MAX_PATH) },
            templateId: 't'.repeat(200),
            projectFile: 'p'.repeat(OPENFOAM_UI_CONTEXT_MAX_PATH * 2),
            environmentMissing: Array.from(
                { length: OPENFOAM_UI_CONTEXT_MAX_MISSING + 4 },
                (_value, index) => `missing-${index}-${'x'.repeat(OPENFOAM_UI_CONTEXT_MAX_PATH)}`
            ),
            run: {
                status: 'running',
                phase: 'p'.repeat(200),
                keff: Number.NaN,
                power: Number.POSITIVE_INFINITY,
                residualCount: -3.8,
                logTail: `line\u0001${'y'.repeat(OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL * 2)}`,
                startedAt: 's'.repeat(200)
            }
        });

        const snapshot = service.getSnapshot();
        expect(snapshot.activeTab?.id).toBe('run');
        expect(snapshot.templateId).toHaveLength(64);
        expect(snapshot.projectFile).toHaveLength(OPENFOAM_UI_CONTEXT_MAX_PATH);
        expect(snapshot.environmentMissing).toHaveLength(OPENFOAM_UI_CONTEXT_MAX_MISSING);
        expect(snapshot.run?.phase).toHaveLength(64);
        expect(snapshot.run?.keff).toBeUndefined();
        expect(snapshot.run?.power).toBeUndefined();
        expect(snapshot.run?.residualCount).toBe(0);
        expect(snapshot.run?.logTail).toHaveLength(OPENFOAM_UI_CONTEXT_MAX_LOG_TAIL);
        expect(snapshot.run?.logTail).not.toContain('\u0001');
        expect(snapshot.run?.startedAt).toHaveLength(64);
        service.dispose();
    });

    it('drops invalid run states and fields instead of publishing them', () => {
        const service = new OpenFOAMUiContextService();
        service.publish({
            dashboardVisible: true,
            runState: 'unknown' as never,
            validationSummary: { errors: Number.NaN, warnings: -2, valid: undefined },
            run: { status: 'unknown' as never, keff: Number.NaN, logTail: '   ' }
        });
        expect(service.getSnapshot()).toEqual({ dashboardVisible: true, validationSummary: { errors: 0, warnings: 0 } });
        service.reset();
        expect(service.getSnapshot()).toEqual({ dashboardVisible: false });
        service.dispose();
    });

    it('fires every session-reset request and stops after dispose', () => {
        const service = new OpenFOAMUiContextService();
        const listener = vi.fn();
        const subscription = service.onSessionReset(listener);

        service.requestSessionReset();
        service.requestSessionReset();
        expect(listener).toHaveBeenCalledTimes(2);

        subscription.dispose();
        service.requestSessionReset();
        expect(listener).toHaveBeenCalledTimes(2);
        service.dispose();
    });
});
