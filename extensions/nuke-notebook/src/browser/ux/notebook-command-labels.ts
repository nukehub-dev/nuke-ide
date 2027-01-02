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
 * User-visible labels for notebook command ids.
 *
 * Output/results commands reserved for the results workflow are listed here
 * for completeness but are not registered by the command/UX contribution, so
 * the results owner can register them without duplicate command errors.
 *
 * @module nuke-notebook/browser/ux
 */

import { NOTEBOOK_COMMANDS } from '../../common/notebook-commands';

export type NotebookCommandKey = keyof typeof NOTEBOOK_COMMANDS;

export const NOTEBOOK_COMMAND_LABELS: Readonly<Record<NotebookCommandKey, string>> = {
    NEW_JUPYTER_NOTEBOOK: 'New Jupyter Notebook',
    CHOOSE_ENVIRONMENT: 'Choose Notebook Environment',
    OPEN_IN_JUPYTERLAB: 'Open in JupyterLab',
    USE_WORKSPACE_ENVIRONMENT: 'Use Workspace Environment',
    INSTALL_SUPPORT: 'Install Notebook Support',
    RESTART: 'Restart Notebook Kernel',
    INTERRUPT: 'Interrupt Notebook',
    SHUTDOWN: 'Shutdown Notebook Session',
    SHOW_SESSIONS: 'Show Notebook Sessions',
    INSERT_ANALYSIS: 'Insert Analysis',
    OPEN_ARTIFACT: 'Open Artifact',
    TOGGLE_OUTLINE: 'Toggle Notebook Outline',
    TOGGLE_RESULTS: 'Toggle Notebook Results',
    SHOW_OUTPUT_IN_RESULTS: 'Show Output in Results',
    JUMP_TO_FAILURE: 'Jump to Failure',
    JUMP_TO_RUNNING: 'Jump to Running',
    NEXT_ERROR: 'Next Error',
    PREVIOUS_ERROR: 'Previous Error',
    RUN_SECTION: 'Run Notebook Section',
    PIN_OUTPUT: 'Pin Output',
    UNPIN_OUTPUT: 'Unpin Output',
    COMPARE_OUTPUTS: 'Compare Outputs',
    COMPARE_REFERENCE_DATA: 'Compare Reference Data',
    COPY_OUTPUT_TEXT: 'Copy Output Text'
};

/** Command keys registered by the notebook UX contribution. */
export const NOTEBOOK_UX_COMMAND_KEYS: readonly NotebookCommandKey[] = [
    'NEW_JUPYTER_NOTEBOOK',
    'CHOOSE_ENVIRONMENT',
    'OPEN_IN_JUPYTERLAB',
    'USE_WORKSPACE_ENVIRONMENT',
    'INSTALL_SUPPORT',
    'RESTART',
    'INTERRUPT',
    'SHUTDOWN',
    'SHOW_SESSIONS',
    'TOGGLE_OUTLINE',
    'JUMP_TO_FAILURE',
    'JUMP_TO_RUNNING',
    'NEXT_ERROR',
    'PREVIOUS_ERROR',
    'RUN_SECTION'
];

/** Command keys reserved for the results/pins/outputs workflow. */
export const NOTEBOOK_RESERVED_RESULT_KEYS: readonly NotebookCommandKey[] = [
    'TOGGLE_RESULTS',
    'SHOW_OUTPUT_IN_RESULTS',
    'OPEN_ARTIFACT',
    'PIN_OUTPUT',
    'UNPIN_OUTPUT',
    'COMPARE_OUTPUTS',
    'COMPARE_REFERENCE_DATA',
    'COPY_OUTPUT_TEXT'
];
