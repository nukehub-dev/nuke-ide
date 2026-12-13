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
import { openFOAMViewerCursor } from './openfoam-run-monitor-cursor';

describe('OpenFOAM monitor viewer cursor', () => {
    const project = '/cases/channel.nuke-openfoam';
    const frame = { project, runId: 'icoFoam-channel', timeId: '1' };

    it('marks the displayed write of the tracked attempt', () => {
        expect(openFOAMViewerCursor(project, frame)).toEqual({ runId: 'icoFoam-channel', write: '1' });
    });

    it('drops the cursor while the frame loads or the attempt has no write', () => {
        expect(openFOAMViewerCursor(project, { ...frame, timeId: undefined })).toBeUndefined();
        expect(openFOAMViewerCursor(project, { ...frame, timeId: '' })).toBeUndefined();
    });

    it('rejects a frame from another project or a missing active project', () => {
        expect(openFOAMViewerCursor('/cases/other.nuke-openfoam', frame)).toBeUndefined();
        expect(openFOAMViewerCursor(undefined, frame)).toBeUndefined();
        expect(openFOAMViewerCursor(project, undefined)).toBeUndefined();
    });
});
