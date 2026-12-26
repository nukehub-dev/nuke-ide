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

import { createTokenColors, DARK_TOKEN_PALETTE } from './token-colors';

export const blueDarkTheme = {
    $schema: 'vscode://schemas/color-theme',
    name: 'Blue Dark',
    type: 'dark',
    colors: {
        focusBorder: '#4fc3f7',
        foreground: '#e0e0e0',
        descriptionForeground: '#9e9e9e',
        errorForeground: '#f48771',

        'button.background': '#0277bd',
        'button.hoverBackground': '#0369a1',
        'button.foreground': '#ffffff',
        'button.secondaryBackground': '#4a4a4a',
        'button.secondaryHoverBackground': '#5a5a5a',
        'button.secondaryForeground': '#e0e0e0',
        // Theia-native secondary buttons (.theia-button.secondary)
        'secondaryButton.background': '#4a4a4a',
        'secondaryButton.foreground': '#e0e0e0',
        'secondaryButton.hoverBackground': '#5a5a5a',

        'textLink.foreground': '#4fc3f7',
        'textLink.activeForeground': '#81d4fa',

        'activityBar.background': '#1a1a1a',
        'activityBar.foreground': '#e0e0e0',
        'activityBar.activeBorder': '#4fc3f7',
        'activityBar.border': '#333333',
        'activityBarBadge.background': '#4fc3f7',
        'activityBarBadge.foreground': '#1a1a1a',

        'sideBar.background': '#1e1e1e',
        'sideBar.foreground': '#e0e0e0',
        'sideBarTitle.foreground': '#bbbbbb',
        'sideBar.border': '#333333',
        'sideBarSectionHeader.background': '#252526',
        'sideBarSectionHeader.foreground': '#bbbbbb',

        'statusBar.background': '#1a1a1a',
        'statusBar.foreground': '#e0e0e0',
        'statusBar.border': '#333333',
        'statusBar.noFolderBackground': '#1a1a1a',
        'statusBarItem.remoteBackground': '#4a4a4a',
        'statusBarItem.remoteForeground': '#ffffff',
        'statusBarItem.hoverBackground': '#333333',
        'statusBarItem.activeBackground': '#444444',

        'titleBar.activeBackground': '#1a1a1a',
        'titleBar.activeForeground': '#cccccc',
        'titleBar.border': '#333333',
        'titleBar.inactiveBackground': '#1a1a1a',
        'titleBar.inactiveForeground': '#808080',

        'menubar.selectionBackground': '#5a5a5a',
        'menubar.selectionForeground': '#ffffff',
        'menubar.selectionBorder': '#5a5a5a',
        'menu.background': '#252526',
        'menu.foreground': '#cccccc',
        'menu.selectionBackground': '#5a5a5a',
        'menu.selectionForeground': '#ffffff',
        'menu.selectionBorder': '#5a5a5a',
        'menu.separatorBackground': '#444444',

        'list.activeSelectionBackground': '#37373d',
        'list.activeSelectionForeground': '#ffffff',
        'list.inactiveSelectionBackground': '#37373d',
        'list.inactiveSelectionForeground': '#cccccc',
        'list.hoverBackground': '#2a2d2e',
        'list.hoverForeground': '#cccccc',
        'list.highlightForeground': '#4fc3f7',
        'list.focusBackground': '#2a2d2e',
        'list.focusForeground': '#cccccc',
        'list.focusOutline': '#4fc3f7',

        'input.background': '#3c3c3c',
        'input.foreground': '#cccccc',
        'input.border': '#3c3c3c',
        'input.placeholderForeground': '#808080',
        'inputOption.activeBorder': '#4fc3f7',
        'inputOption.activeBackground': '#4fc3f730',
        'inputValidation.infoBackground': '#063b49',
        'inputValidation.infoBorder': '#007acc',
        'inputValidation.warningBackground': '#352a05',
        'inputValidation.warningBorder': '#b89500',
        'inputValidation.errorBackground': '#5a1d1d',
        'inputValidation.errorBorder': '#be1100',
        'inputValidation.successBackground': '#1a3324',
        'inputValidation.successBorder': '#3fb950',

        'dropdown.background': '#3c3c3c',
        'dropdown.foreground': '#cccccc',
        'dropdown.border': '#3c3c3c',

        'badge.background': '#4fc3f7',
        'badge.foreground': '#1a1a1a',

        'progressBar.background': '#4fc3f7',

        'panel.background': '#1e1e1e',
        'panel.border': '#333333',
        'panelTitle.activeForeground': '#cccccc',
        'panelTitle.activeBorder': '#4fc3f7',
        'panelTitle.inactiveForeground': '#808080',

        'terminal.background': '#1e1e1e',
        'terminal.foreground': '#e0e0e0',
        'terminal.border': '#333333',
        'terminal.selectionBackground': '#264f7840',

        'editorGroupHeader.tabsBackground': '#2d2d2d',
        'tab.activeBackground': '#1e1e1e',
        'tab.activeForeground': '#ffffff',
        'tab.activeBorder': '#4fc3f7',
        'tab.activeBorderTop': '#4fc3f7',
        'tab.inactiveBackground': '#2d2d2d',
        'tab.inactiveForeground': '#808080',
        'tab.hoverBackground': '#2d2d2d',
        'tab.hoverForeground': '#cccccc',
        'tab.border': '#252526',
        'tab.unfocusedActiveBorder': '#333333',
        'tab.unfocusedActiveBorderTop': '#333333',

        'editor.background': '#1e1e1e',
        'editor.foreground': '#e0e0e0',
        'editorLineNumber.foreground': '#606080',
        'editorLineNumber.activeForeground': '#b0b0b0',
        'editor.selectionBackground': '#264f78',
        'editor.selectionHighlightBackground': '#add6ff26',
        'editor.wordHighlightBackground': '#575757b8',
        'editor.wordHighlightStrongBackground': '#004972b8',
        'editor.findMatchBackground': '#515c6a',
        'editor.findMatchHighlightBackground': '#ea5c0055',
        'editor.findRangeHighlightBackground': '#3a3d4166',
        'editor.hoverHighlightBackground': '#264f7840',
        'editorWidget.background': '#252526',
        'editorWidget.foreground': '#cccccc',
        'editorWidget.border': '#454545',
        'editorWidget.resizeBorder': '#4fc3f7',

        'breadcrumb.background': '#1a1a2e',
        'breadcrumb.foreground': '#ccccccb3',
        'breadcrumb.focusForeground': '#e0e0e0',
        'breadcrumb.activeSelectionForeground': '#e0e0e0',
        'breadcrumbPicker.background': '#252526',

        'pickerGroup.foreground': '#4fc3f7',
        'pickerGroup.border': '#3f3f46',
        'quickInput.background': '#252526',
        'quickInput.foreground': '#cccccc',
        'quickInputList.focusBackground': '#37373d',
        'quickInputList.focusForeground': '#ffffff',

        'notificationCenter.border': '#333333',
        'notificationCenterHeader.foreground': '#cccccc',
        'notificationCenterHeader.background': '#252526',
        'notificationToast.border': '#333333',
        'notifications.foreground': '#cccccc',
        'notifications.background': '#252526',
        'notifications.border': '#333333',
        'notificationLink.foreground': '#4fc3f7',

        'settings.headerForeground': '#ffffff',
        'settings.modifiedItemIndicator': '#4a4a4a',
        'settings.dropdownBackground': '#3c3c3c',
        'settings.dropdownForeground': '#cccccc',
        'settings.dropdownBorder': '#3c3c3c',
        'settings.checkboxBackground': '#3c3c3c',
        'settings.checkboxForeground': '#cccccc',
        'settings.checkboxBorder': '#3c3c3c',
        'settings.textInputBackground': '#3c3c3c',
        'settings.textInputForeground': '#cccccc',
        'settings.textInputBorder': '#3c3c3c',
        'settings.numberInputBackground': '#3c3c3c',
        'settings.numberInputForeground': '#cccccc',
        'settings.numberInputBorder': '#3c3c3c',

        'scrollbar.shadow': '#000000',
        'scrollbarSlider.background': '#5a5a5a40',
        'scrollbarSlider.hoverBackground': '#5a5a5a60',
        'scrollbarSlider.activeBackground': '#5a5a5a80',

        'keybindingLabel.background': '#3c3c3c',
        'keybindingLabel.foreground': '#cccccc',
        'keybindingLabel.border': '#3c3c3c',
        'keybindingLabel.bottomBorder': '#3c3c3c'
    },
    tokenColors: createTokenColors(DARK_TOKEN_PALETTE),
    semanticHighlighting: true
};
