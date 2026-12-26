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

import { createTokenColors, LIGHT_TOKEN_PALETTE } from './token-colors';

export const blueLightTheme = {
    $schema: 'vscode://schemas/color-theme',
    name: 'Blue Light',
    type: 'light',
    colors: {
        focusBorder: '#0288d1',
        foreground: '#2c3e50',
        descriptionForeground: '#4a5c6d',
        errorForeground: '#d13b3b',

        'button.background': '#0369a1',
        'button.hoverBackground': '#075985',
        'button.foreground': '#ffffff',
        'button.secondaryBackground': '#e4e4e4',
        'button.secondaryHoverBackground': '#d4d4d4',
        'button.secondaryForeground': '#2c3e50',
        // Theia-native secondary buttons (.theia-button.secondary)
        'secondaryButton.background': '#e4e4e4',
        'secondaryButton.foreground': '#2c3e50',
        'secondaryButton.hoverBackground': '#d4d4d4',

        'textLink.foreground': '#075985',
        'textLink.activeForeground': '#0369a1',

        'activityBar.background': '#e2edf6',
        'activityBar.foreground': '#424242',
        'activityBar.activeBorder': '#0288d1',
        'activityBar.border': '#ccd3d9',
        'activityBarBadge.background': '#0288d1',
        'activityBarBadge.foreground': '#ffffff',

        'sideBar.background': '#e2edf6',
        'sideBar.foreground': '#424242',
        'sideBarTitle.foreground': '#24292f',
        'sideBar.border': '#ccd3d9',
        'sideBarSectionHeader.background': '#d9e6f2',
        'sideBarSectionHeader.foreground': '#24292f',
        'sideBarSectionHeader.border': '#ccd3d9',

        'statusBar.background': '#e2edf6',
        'statusBar.foreground': '#424242',
        'statusBar.border': '#ccd3d9',
        'statusBar.noFolderBackground': '#e2edf6',
        'statusBarItem.remoteBackground': '#546e7a',
        'statusBarItem.remoteForeground': '#ffffff',
        'statusBarItem.hoverBackground': '#ccd3d9',
        'statusBarItem.activeBackground': '#d0d7de',

        'titleBar.activeBackground': '#e2edf6',
        'titleBar.activeForeground': '#2c3e50',
        'titleBar.border': '#ccd3d9',
        'titleBar.inactiveBackground': '#e2edf6',
        'titleBar.inactiveForeground': '#6c757d',

        'menubar.selectionBackground': '#e1e4e8',
        'menubar.selectionForeground': '#2c3e50',
        'menubar.selectionBorder': '#e1e4e8',
        'menu.background': '#ffffff',
        'menu.foreground': '#2c3e50',
        'menu.selectionBackground': '#e1e4e8',
        'menu.selectionForeground': '#2c3e50',
        'menu.selectionBorder': '#e1e4e8',
        'menu.separatorBackground': '#e1e4e8',
        'menu.border': '#ccd3d9',

        'list.activeSelectionBackground': '#e0e0e0',
        'list.activeSelectionForeground': '#2c3e50',
        'list.inactiveSelectionBackground': '#e2edf6',
        'list.inactiveSelectionForeground': '#2c3e50',
        'list.hoverBackground': '#d9e6f2',
        'list.hoverForeground': '#2c3e50',
        'list.highlightForeground': '#075985',
        'list.focusBackground': '#d9e6f2',
        'list.focusForeground': '#2c3e50',
        'list.focusOutline': '#0288d1',

        'input.background': '#ffffff',
        'input.foreground': '#2c3e50',
        'input.border': '#ccd3d9',
        'input.placeholderForeground': '#8c959f',
        'inputOption.activeBorder': '#0288d1',
        'inputOption.activeBackground': '#0288d130',
        'inputValidation.infoBackground': '#e1f5fe',
        'inputValidation.infoBorder': '#0288d1',
        'inputValidation.warningBackground': '#fff8e1',
        'inputValidation.warningBorder': '#ffa000',
        'inputValidation.errorBackground': '#ffebee',
        'inputValidation.errorBorder': '#d32f2f',
        'inputValidation.successBackground': '#e8f7ee',
        'inputValidation.successBorder': '#16a34a',

        'dropdown.background': '#ffffff',
        'dropdown.foreground': '#2c3e50',
        'dropdown.border': '#ccd3d9',

        'badge.background': '#0369a1',
        'badge.foreground': '#ffffff',

        'progressBar.background': '#0288d1',

        'panel.background': '#e2edf6',
        'panel.border': '#ccd3d9',
        'panelTitle.activeForeground': '#2c3e50',
        'panelTitle.activeBorder': '#0288d1',
        'panelTitle.inactiveForeground': '#6c757d',

        'terminal.background': '#f6fafd',
        'terminal.foreground': '#2c3e50',
        'terminal.border': '#ccd3d9',
        'terminal.selectionBackground': '#add6ff66',

        'editorGroupHeader.tabsBackground': '#d9e6f2',
        'tab.activeBackground': '#f6fafd',
        'tab.activeForeground': '#2c3e50',
        'tab.activeBorder': '#0288d1',
        'tab.activeBorderTop': '#0288d1',
        'tab.inactiveBackground': '#d9e6f2',
        'tab.inactiveForeground': '#6c757d',
        'tab.hoverBackground': '#d9e6f2',
        'tab.hoverForeground': '#2c3e50',
        'tab.border': '#ccd3d9',
        'tab.unfocusedActiveBorder': '#ccd3d9',
        'tab.unfocusedActiveBorderTop': '#ccd3d9',

        'editor.background': '#f6fafd',
        'editor.foreground': '#2c3e50',
        'editorLineNumber.foreground': '#6e7681',
        'editorLineNumber.activeForeground': '#24292f',
        'editor.selectionBackground': '#add6ff',
        'editor.selectionHighlightBackground': '#add6ff66',
        'editor.wordHighlightBackground': '#d4d4d480',
        'editor.wordHighlightStrongBackground': '#add6ff80',
        'editor.findMatchBackground': '#a8ac94',
        'editor.findMatchHighlightBackground': '#ea5c0030',
        'editor.findRangeHighlightBackground': '#d4d4d440',
        'editor.hoverHighlightBackground': '#add6ff40',
        'editorWidget.background': '#e2edf6',
        'editorWidget.foreground': '#2c3e50',
        'editorWidget.border': '#ccd3d9',
        'editorWidget.resizeBorder': '#0288d1',

        'breadcrumb.background': '#f6fafd',
        'breadcrumb.foreground': '#6c757d',
        'breadcrumb.focusForeground': '#2c3e50',
        'breadcrumb.activeSelectionForeground': '#2c3e50',
        'breadcrumbPicker.background': '#e2edf6',

        'pickerGroup.foreground': '#075985',
        'pickerGroup.border': '#ccd3d9',
        'quickInput.background': '#e2edf6',
        'quickInput.foreground': '#2c3e50',
        'quickInputList.focusBackground': '#e1e4e8',
        'quickInputList.focusForeground': '#2c3e50',

        'notificationCenter.border': '#ccd3d9',
        'notificationCenterHeader.foreground': '#2c3e50',
        'notificationCenterHeader.background': '#e2edf6',
        'notificationToast.border': '#ccd3d9',
        'notifications.foreground': '#2c3e50',
        'notifications.background': '#e2edf6',
        'notifications.border': '#ccd3d9',
        'notificationLink.foreground': '#0288d1',

        'settings.headerForeground': '#2c3e50',
        'settings.modifiedItemIndicator': '#90a4ae',
        'settings.dropdownBackground': '#ffffff',
        'settings.dropdownForeground': '#2c3e50',
        'settings.dropdownBorder': '#ccd3d9',
        'settings.checkboxBackground': '#ffffff',
        'settings.checkboxForeground': '#2c3e50',
        'settings.checkboxBorder': '#ccd3d9',
        'settings.textInputBackground': '#ffffff',
        'settings.textInputForeground': '#2c3e50',
        'settings.textInputBorder': '#ccd3d9',
        'settings.numberInputBackground': '#ffffff',
        'settings.numberInputForeground': '#2c3e50',
        'settings.numberInputBorder': '#ccd3d9',

        'scrollbar.shadow': '#ccd3d9',
        'scrollbarSlider.background': '#6c757d30',
        'scrollbarSlider.hoverBackground': '#6c757d50',
        'scrollbarSlider.activeBackground': '#6c757d70',

        'keybindingLabel.background': '#e4e4e4',
        'keybindingLabel.foreground': '#2c3e50',
        'keybindingLabel.border': '#ccd3d9',
        'keybindingLabel.bottomBorder': '#ccd3d9'
    },
    tokenColors: createTokenColors(LIGHT_TOKEN_PALETTE),
    semanticHighlighting: true
};
