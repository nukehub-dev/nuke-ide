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

import { ContainerModule } from '@theia/core/shared/inversify';
import { FrontendApplicationContribution } from '@theia/core/lib/browser';
import { ThemeContribution } from './theme-contribution';

// Import global styles
import './global-styles.css';
import './components/tooltip.css';
import './components/nuke-select.css';
import './components/nuke-checkbox.css';
import './components/nuke-slider.css';
import './components/nuke-search-input.css';
import './components/nuke-switch.css';
import './components/nuke-badge.css';
import './components/searchable-multi-select.css';
import './components/nuke-dialog.css';
import './components/nuke-toolbar.css';
import './components/nuke-action-menu.css';
import './components/nuke-ask-ai.css';
import './components/nuke-plan-review.css';
import './components/nuke-ribbon.css';
import './components/nuke-empty-state.css';
import './components/nuke-domain-icons.css';
import './components/nuke-loading-overlay.css';
import './components/nuke-panel.css';
import './components/nuke-form.css';
import './components/view-cube.css';
import './components/viewer-nav-bar.css';
import './components/view-badge.css';
import './components/viewer-chrome.css';

export default new ContainerModule((bind) => {
    bind(ThemeContribution).toSelf().inSingletonScope();
    bind(FrontendApplicationContribution).toService(ThemeContribution);
});
