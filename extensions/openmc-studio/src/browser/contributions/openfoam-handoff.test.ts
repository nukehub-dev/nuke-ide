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
import {
    buildOpenFoamHandoffPayload,
    directoryOf,
    isOpenFoamHandoffAvailable,
    OPENFOAM_HANDOFF_COMMAND_ID,
    OPENFOAM_HANDOFF_DISABLED_REASON,
    OPENMC_SEND_TO_OPENFOAM_COMMAND_ID,
    parseOpenMcToOpenFoamPayload,
    pickLatestStatepoint,
    resolveOpenMcToOpenFoamAction,
    statepointBatch
} from './openfoam-handoff';

describe('OpenMC Studio OpenFOAM handoff seam', () => {
    it('keeps the sender and receiver command ids stable', () => {
        expect(OPENMC_SEND_TO_OPENFOAM_COMMAND_ID).toBe('nuke.openmc.sendToOpenFoam');
        expect(OPENFOAM_HANDOFF_COMMAND_ID).toBe('nuke.openfoam.openHandoff');
    });

    it('hides the action when the OpenFOAM command is absent', () => {
        expect(isOpenFoamHandoffAvailable((id) => id === OPENFOAM_HANDOFF_COMMAND_ID)).toBe(true);
        expect(isOpenFoamHandoffAvailable(() => false)).toBe(false);
        expect(resolveOpenMcToOpenFoamAction(() => false, { statepointPath: '/run/statepoint.10.h5' })).toEqual({
            visible: false,
            enabled: false
        });
    });

    it('keeps the action visible but disabled with a reason before a statepoint exists', () => {
        const action = resolveOpenMcToOpenFoamAction((id) => id === OPENFOAM_HANDOFF_COMMAND_ID, {
            modelDirectory: '/run',
            projectPath: '/workspace/pincell.nuke-openmc'
        });
        expect(action).toEqual({
            visible: true,
            enabled: false,
            reason: OPENFOAM_HANDOFF_DISABLED_REASON
        });
    });

    it('builds the payload from the active run and saved project', () => {
        const action = resolveOpenMcToOpenFoamAction((id) => id === OPENFOAM_HANDOFF_COMMAND_ID, {
            statepointPath: '/run/statepoint.10.h5',
            modelDirectory: '/run',
            projectPath: '/workspace/pincell.nuke-openmc'
        });
        expect(action).toEqual({
            visible: true,
            enabled: true,
            payload: {
                statepointPath: '/run/statepoint.10.h5',
                modelDirectory: '/run',
                projectPath: '/workspace/pincell.nuke-openmc'
            }
        });
    });

    it('trims paths and omits empty optional values', () => {
        expect(
            buildOpenFoamHandoffPayload({
                statepointPath: ' /run/statepoint.10.h5 ',
                modelDirectory: '  ',
                projectPath: ''
            })
        ).toEqual({ statepointPath: '/run/statepoint.10.h5' });
        expect(buildOpenFoamHandoffPayload({ statepointPath: '   ' })).toBeUndefined();
    });

    it('parses command payloads without throwing on malformed input', () => {
        expect(
            parseOpenMcToOpenFoamPayload({
                statepointPath: ' /run/statepoint.10.h5 ',
                modelDirectory: ' /run ',
                projectPath: 7
            })
        ).toEqual({ statepointPath: '/run/statepoint.10.h5', modelDirectory: '/run' });
        expect(parseOpenMcToOpenFoamPayload(undefined)).toBeUndefined();
        expect(parseOpenMcToOpenFoamPayload(null)).toBeUndefined();
        expect(parseOpenMcToOpenFoamPayload([])).toBeUndefined();
        expect(parseOpenMcToOpenFoamPayload({ statepointPath: '   ' })).toBeUndefined();
    });

    it('picks the highest-batch statepoint from the run outputs', () => {
        expect(statepointBatch('/run/statepoint.10.h5')).toBe(10);
        expect(statepointBatch('C:\\run\\statepoint.5.h5')).toBe(5);
        expect(statepointBatch('/run/statepoint.h5')).toBe(0);
        expect(statepointBatch('/run/particle_restart.h5')).toBeUndefined();
        expect(pickLatestStatepoint(['/run/statepoint.2.h5', '/run/statepoint.10.h5', '/run/summary.h5'])).toBe('/run/statepoint.10.h5');
        expect(pickLatestStatepoint(['/run/summary.h5'])).toBeUndefined();
    });

    it('resolves the model directory from POSIX and Windows statepoint paths', () => {
        expect(directoryOf('/run/statepoint.10.h5')).toBe('/run');
        expect(directoryOf('C:\\run\\statepoint.10.h5')).toBe('C:\\run');
        expect(directoryOf('/statepoint.10.h5')).toBe('/');
        expect(directoryOf('statepoint.10.h5')).toBeUndefined();
    });
});
