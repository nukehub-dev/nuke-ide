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

import { VisualizerWidget } from '../visualizer-widget';

export const VisualizerCommand = {
    id: VisualizerWidget.ID,
    label: 'Open Visualizer'
};

export const VisualizerHealthCheckCommand = {
    id: 'nuke-visualizer.health-check',
    label: 'Run Health Check',
    category: 'Visualizer'
};

export const InstallBaseVisualizerCommand = {
    id: 'nuke-visualizer.install-base',
    label: 'Install Base Visualizer Dependencies',
    category: 'Visualizer'
};

export const InstallOpenMCCommand = {
    id: 'nuke-visualizer.install-openmc',
    label: 'Install OpenMC Dependencies',
    category: 'Visualizer'
};

export const CompareOpenViewsCommand = {
    id: 'nuke-visualizer.compare-open-views',
    label: 'Compare Open Views...',
    category: 'Visualizer'
};

export const CompareFilesCommand = {
    id: 'nuke-visualizer.compare-files',
    label: 'Compare Files...',
    category: 'Visualizer'
};

export const StopComparisonCommand = {
    id: 'nuke-visualizer.stop-comparison',
    label: 'Stop Comparison',
    category: 'Visualizer'
};

export const ApplyVisualizerRecipeCommand = {
    id: 'nuke.viz.applyRecipe',
    label: 'Apply Visualizer Recipe...',
    category: 'Visualizer'
};
