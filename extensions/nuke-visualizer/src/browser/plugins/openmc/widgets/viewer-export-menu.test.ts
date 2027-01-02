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

vi.mock('nuke-essentials/lib/theme/browser/components', () => ({
    NukeSelect: () => null,
    NukeSwitch: () => null,
    Tooltip: () => null
}));

import { computeViewerActionCapabilities, countUsableViewerArrays, viewerExportMenuCopy } from './viewer-export-menu';

describe('viewer export menu labels', () => {
    it('labels image-only menus accurately', () => {
        expect(viewerExportMenuCopy(false)).toEqual({
            triggerLabel: 'Export screenshot options',
            triggerTooltip: 'Export screenshot options',
            dialogLabel: 'Screenshot export options',
            dialogTitle: 'Screenshot'
        });
    });

    it('labels menus with dataset actions accurately', () => {
        expect(viewerExportMenuCopy(true)).toEqual({
            triggerLabel: 'Export screenshot or dataset',
            triggerTooltip: 'Export screenshot or dataset',
            dialogLabel: 'Export screenshot or dataset',
            dialogTitle: 'Screenshot'
        });
    });
});

describe('native viewer action capabilities', () => {
    it('offers every action for a file-backed dataset with usable arrays', () => {
        expect(
            computeViewerActionCapabilities({
                hasModel: true,
                hasFileUri: true,
                fileBackedDataset: true,
                usableArrayCount: 2
            })
        ).toEqual({
            datasetExport: true,
            meshQuality: true,
            findData: true,
            probe: true,
            datasetInspector: true
        });
    });

    it('omits derived/VMEC actions even when a derivative model is loaded', () => {
        expect(
            computeViewerActionCapabilities({
                hasModel: true,
                hasFileUri: true,
                fileBackedDataset: false,
                usableArrayCount: 0
            })
        ).toEqual({
            datasetExport: false,
            meshQuality: false,
            findData: false,
            probe: false,
            datasetInspector: false
        });
    });

    it('keeps dataset export/quality for a file dataset with no arrays, but hides array actions', () => {
        expect(
            computeViewerActionCapabilities({
                hasModel: true,
                hasFileUri: true,
                fileBackedDataset: true,
                usableArrayCount: 0
            })
        ).toEqual({
            datasetExport: true,
            meshQuality: true,
            findData: false,
            probe: false,
            datasetInspector: false
        });
    });

    it('hides dataset commands without a model or file, and array actions without a model', () => {
        expect(
            computeViewerActionCapabilities({
                hasModel: false,
                hasFileUri: true,
                fileBackedDataset: true,
                usableArrayCount: 3
            })
        ).toEqual({
            datasetExport: false,
            meshQuality: false,
            findData: false,
            probe: false,
            datasetInspector: false
        });
        expect(
            computeViewerActionCapabilities({
                hasModel: true,
                hasFileUri: false,
                fileBackedDataset: true,
                usableArrayCount: 3
            })
        ).toEqual({
            datasetExport: false,
            meshQuality: false,
            findData: true,
            probe: true,
            datasetInspector: true
        });
    });

    it('counts only named non-empty arrays with positive components', () => {
        expect(countUsableViewerArrays(undefined)).toBe(0);
        expect(
            countUsableViewerArrays({
                pointArrays: [
                    { name: 'flux', components: 1, values: new Float64Array(4) },
                    { name: '', components: 1, values: new Float64Array(4) },
                    { name: 'empty', components: 1, values: new Float64Array(0) },
                    { name: 'bad-components', components: 0, values: new Float64Array(4) }
                ],
                cellArrays: [{ name: 'std', components: 1, values: [1, 2] }]
            })
        ).toBe(2);
    });
});
