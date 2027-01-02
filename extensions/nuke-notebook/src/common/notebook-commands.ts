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
 * Command identifiers owned by the native notebook extension.
 *
 * Labels are user-visible: keep `New Jupyter Notebook`, `Jupyter Notebook`,
 * `Select Kernel`, and `Nuke Notebook` aligned with the product docs.
 */

export const NOTEBOOK_COMMANDS = {
    NEW_JUPYTER_NOTEBOOK: 'nuke.notebook.newJupyterNotebook',
    CHOOSE_ENVIRONMENT: 'nuke.notebook.chooseEnvironment',
    OPEN_IN_JUPYTERLAB: 'nuke.notebook.openInJupyterLab',
    USE_WORKSPACE_ENVIRONMENT: 'nuke.notebook.useWorkspaceEnvironment',
    INSTALL_SUPPORT: 'nuke.notebook.installSupport',
    RESTART: 'nuke.notebook.restart',
    INTERRUPT: 'nuke.notebook.interrupt',
    SHUTDOWN: 'nuke.notebook.shutdown',
    SHOW_SESSIONS: 'nuke.notebook.showSessions',
    INSERT_ANALYSIS: 'nuke.notebook.insertAnalysis',
    OPEN_ARTIFACT: 'nuke.notebook.openArtifact',
    TOGGLE_OUTLINE: 'nuke.notebook.toggleOutline',
    TOGGLE_RESULTS: 'nuke.notebook.toggleResults',
    SHOW_OUTPUT_IN_RESULTS: 'nuke.notebook.showOutputInResults',
    JUMP_TO_FAILURE: 'nuke.notebook.jumpToFailure',
    JUMP_TO_RUNNING: 'nuke.notebook.jumpToRunning',
    NEXT_ERROR: 'nuke.notebook.nextError',
    PREVIOUS_ERROR: 'nuke.notebook.previousError',
    RUN_SECTION: 'nuke.notebook.runSection',
    PIN_OUTPUT: 'nuke.notebook.pinOutput',
    UNPIN_OUTPUT: 'nuke.notebook.unpinOutput',
    COMPARE_OUTPUTS: 'nuke.notebook.compareOutputs',
    COMPARE_REFERENCE_DATA: 'nuke.notebook.compareReferenceData',
    COPY_OUTPUT_TEXT: 'nuke.notebook.copyOutputText'
} as const;

export const NOTEBOOK_LABELS = {
    NEW_JUPYTER_NOTEBOOK: 'New Jupyter Notebook',
    NOTEBOOK_TYPE: 'Jupyter Notebook',
    SELECT_KERNEL: 'Select Kernel',
    PRODUCT_NAME: 'Nuke Notebook'
} as const;
