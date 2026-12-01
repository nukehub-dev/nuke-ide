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

import { describe, expect, it } from 'vitest';
import { buildFestimHandoffArgs, FESTIM_OPENMC_HANDOFF_COMMAND_ID, isFestimHandoffAvailable } from './festim-handoff';

describe('OpenMC Studio FESTIM handoff seam', () => {
    it('keeps the cross-extension command id stable', () => {
        expect(FESTIM_OPENMC_HANDOFF_COMMAND_ID).toBe('nuke.festim.openMcHandoff');
    });

    it('shows the entry only when the FESTIM command is registered', () => {
        const installed = new Set([FESTIM_OPENMC_HANDOFF_COMMAND_ID]);
        expect(isFestimHandoffAvailable((id) => installed.has(id))).toBe(true);
        expect(isFestimHandoffAvailable(() => false)).toBe(false);
    });

    it('passes the statepoint path and optional tally selection', () => {
        expect(buildFestimHandoffArgs('/workspace/statepoint.10.h5')).toEqual({
            statepointPath: '/workspace/statepoint.10.h5'
        });
        expect(buildFestimHandoffArgs('/workspace/statepoint.10.h5', 9, ' flux ')).toEqual({
            statepointPath: '/workspace/statepoint.10.h5',
            tallyId: 9,
            score: 'flux'
        });
        expect(buildFestimHandoffArgs('/workspace/statepoint.10.h5', undefined, '   ')).toEqual({
            statepointPath: '/workspace/statepoint.10.h5'
        });
    });
});
