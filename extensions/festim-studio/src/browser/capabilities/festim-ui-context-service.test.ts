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
    FESTIM_UI_CONTEXT_MAX_LABEL,
    FESTIM_UI_CONTEXT_MAX_METADATA,
    FESTIM_UI_CONTEXT_MAX_PATH,
    FESTIM_UI_CONTEXT_MAX_SELECTION,
    FestimUiContextService
} from './festim-ui-context-service';

describe('FestimUiContextService', () => {
    it('publishes the active tab, path, run, and validation state', () => {
        const service = new FestimUiContextService();
        expect(service.getSnapshot()).toEqual({});

        service.setActiveTab({ id: 'results', label: 'Results' });
        service.setActivePath('materials.1.d0');
        service.setRunState('failed');
        service.setValidationSummary({ errors: 2, warnings: 1, valid: false });
        expect(service.getSnapshot()).toEqual({
            activeTab: { id: 'results', label: 'Results' },
            activePath: 'materials.1.d0',
            runState: 'failed',
            validationSummary: { errors: 2, warnings: 1, valid: false }
        });
        service.dispose();
    });

    it('fires only when a published field actually changes', () => {
        const service = new FestimUiContextService();
        const listener = vi.fn();
        const subscription = service.onDidChange(listener);

        service.setActiveTab({ id: 'mesh', label: 'Mesh' });
        service.setActiveTab({ id: 'mesh', label: 'Mesh' });
        expect(listener).toHaveBeenCalledTimes(1);

        service.setActivePath('mesh.0');
        service.setActivePath('mesh.0');
        service.setActivePath('mesh.1');
        expect(listener).toHaveBeenCalledTimes(3);

        subscription.dispose();
        service.setRunState('running');
        expect(listener).toHaveBeenCalledTimes(3);
        service.dispose();
    });

    it('bounds the selection, labels, path, and metadata', () => {
        const service = new FestimUiContextService();
        const selection = Array.from({ length: FESTIM_UI_CONTEXT_MAX_SELECTION + 5 }, (_value, index) => ({
            kind: 'material',
            id: index + 1,
            label: `m${index + 1}-${'x'.repeat(FESTIM_UI_CONTEXT_MAX_LABEL * 2)}`,
            metadata: Object.fromEntries(
                Array.from({ length: FESTIM_UI_CONTEXT_MAX_METADATA + 4 }, (_entry, metaIndex) => [`key${metaIndex}`, 'y'.repeat(200)])
            )
        }));
        service.setSelection(selection);
        service.setActivePath('p'.repeat(FESTIM_UI_CONTEXT_MAX_PATH * 2));

        const snapshot = service.getSnapshot();
        expect(snapshot.selection).toHaveLength(FESTIM_UI_CONTEXT_MAX_SELECTION);
        expect(snapshot.selection?.[0]?.label).toHaveLength(FESTIM_UI_CONTEXT_MAX_LABEL);
        expect(Object.keys(snapshot.selection?.[0]?.metadata ?? {})).toHaveLength(FESTIM_UI_CONTEXT_MAX_METADATA);
        expect(snapshot.activePath).toHaveLength(FESTIM_UI_CONTEXT_MAX_PATH);
        expect(Object.isFrozen(snapshot.selection)).toBe(true);
        expect(Object.isFrozen(snapshot.selection?.[0])).toBe(true);
        service.dispose();
    });

    it('drops invalid counts and run states instead of publishing them', () => {
        const service = new FestimUiContextService();
        service.setRunState('unknown' as never);
        service.setValidationSummary({ errors: Number.NaN, warnings: -2, valid: undefined });
        expect(service.getSnapshot()).toEqual({ validationSummary: { errors: 0, warnings: 0 } });
        service.setValidationSummary(undefined);
        expect(service.getSnapshot()).toEqual({});
        service.dispose();
    });

    it('resets every field and strips control characters', () => {
        const service = new FestimUiContextService();
        service.setActiveTab({ id: 'results\u0000', label: 'Results\u007f' });
        service.setActivePath('materials\u0001.1');
        expect(service.getSnapshot()).toMatchObject({
            activeTab: { id: 'results', label: 'Results' },
            activePath: 'materials .1'
        });
        service.reset();
        expect(service.getSnapshot()).toEqual({});
        service.dispose();
    });
});
