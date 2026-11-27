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
import { OPENMC_HANDOFF_COMMAND_ID, parseOpenMcHandoffCommandArgs } from '../../common/openmc-handoff-command';

describe('OpenMC handoff command arguments', () => {
    it('keeps the documented statepoint, tally id, and score', () => {
        expect(
            parseOpenMcHandoffCommandArgs({
                statepointPath: ' /workspace/statepoint.10.h5 ',
                tallyId: 7,
                score: ' heating '
            })
        ).toEqual({
            statepointPath: '/workspace/statepoint.10.h5',
            tallyId: 7,
            score: 'heating'
        });
    });

    it('accepts the protocol statepoint field name', () => {
        expect(parseOpenMcHandoffCommandArgs({ openmcStatepointPath: '/workspace/sp.h5' })).toEqual({
            statepointPath: '/workspace/sp.h5'
        });
    });

    it('ignores malformed and empty arguments', () => {
        expect(parseOpenMcHandoffCommandArgs(undefined)).toEqual({});
        expect(parseOpenMcHandoffCommandArgs(null)).toEqual({});
        expect(parseOpenMcHandoffCommandArgs([])).toEqual({});
        expect(parseOpenMcHandoffCommandArgs({ statepointPath: '   ', tallyId: 0, score: '' })).toEqual({});
        expect(parseOpenMcHandoffCommandArgs({ tallyId: 1.5, score: 4 })).toEqual({});
    });

    it('exports the stable command id used by OpenMC Studio', () => {
        expect(OPENMC_HANDOFF_COMMAND_ID).toBe('nuke.festim.openMcHandoff');
    });
});
