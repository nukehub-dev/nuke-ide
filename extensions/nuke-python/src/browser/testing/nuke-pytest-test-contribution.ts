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
 * Registers the Nuke pytest Test Explorer controller only when the active
 * plugin profile gives Nuke Python visible action ownership. Registration
 * performs no interpreter probe or pytest collection.
 *
 * @module nuke-python/browser/testing
 */

import { inject, injectable, optional } from '@theia/core/shared/inversify';
import { Disposable, Event } from '@theia/core/lib/common';
import { FrontendApplicationStateService } from '@theia/core/lib/browser/frontend-application-state';
import { WorkspaceService } from '@theia/workspace/lib/browser/workspace-service';
import { WorkspaceTrustService } from '@theia/workspace/lib/browser/workspace-trust-service';
import { NukeCoreService } from 'nuke-core/lib/browser/services';
import { TestContribution, TestService } from '@theia/test/lib/browser/test-service';
import { NukePythonFrontendService } from '../nuke-python-frontend-service';
import { NukePythonOutputController } from '../nuke-python-output-controller';
import { NukePytestTestController } from './nuke-pytest-test-controller';

@injectable()
export class NukePytestTestContribution implements TestContribution, Disposable {
    @inject(NukePythonFrontendService)
    protected readonly frontend: NukePythonFrontendService;

    @inject(WorkspaceService)
    protected readonly workspaceService: WorkspaceService;

    @inject(WorkspaceTrustService)
    protected readonly workspaceTrustService: WorkspaceTrustService;

    @inject(NukeCoreService)
    protected readonly nukeCore: NukeCoreService;

    @inject(NukePythonOutputController)
    protected readonly outputController: NukePythonOutputController;

    @inject(FrontendApplicationStateService)
    @optional()
    protected readonly applicationState?: FrontendApplicationStateService;

    protected controller: NukePytestTestController | undefined;
    protected registration: Disposable | undefined;
    protected profileSubscription: Disposable | undefined;
    protected pendingRegistration = false;
    protected disposed = false;
    protected initialized = false;

    registerTestControllers(service: TestService): void {
        if (this.disposed || this.initialized) {
            return;
        }
        this.initialized = true;
        const frontendWithProfileEvent = this.frontend as {
            onDidChangeProfileInfo?: Event<{ profile: string; nukeToolsActive: boolean }>;
        };
        if (typeof frontendWithProfileEvent.onDidChangeProfileInfo === 'function') {
            this.profileSubscription = frontendWithProfileEvent.onDidChangeProfileInfo((info) => {
                if (info?.nukeToolsActive) {
                    this.scheduleControllerRegistration(service);
                }
            });
        }
        void this.initialize(service);
    }

    protected async initialize(service: TestService): Promise<void> {
        let profileInfo;
        try {
            profileInfo = await this.frontend.getProfileInfo();
        } catch {
            // Backend proxy may not be attached yet; the profile event above
            // registers the controller once the connection resolves.
            return;
        }
        if (this.disposed || !profileInfo?.nukeToolsActive) {
            return;
        }
        this.scheduleControllerRegistration(service);
    }

    protected scheduleControllerRegistration(service: TestService): void {
        if (this.disposed || this.controller || this.pendingRegistration) {
            return;
        }
        const stateService = this.applicationState;
        const state = stateService?.state;
        if (!stateService || state === 'initialized_layout' || state === 'ready') {
            this.registerController(service);
            return;
        }
        this.pendingRegistration = true;
        void stateService.reachedState('initialized_layout').then(
            () => {
                this.pendingRegistration = false;
                if (!this.disposed) {
                    this.registerController(service);
                }
            },
            () => {
                this.pendingRegistration = false;
            }
        );
    }

    protected registerController(service: TestService): void {
        if (this.disposed || this.controller) {
            return;
        }
        const controller = new NukePytestTestController({
            frontend: this.frontend,
            workspaceService: this.workspaceService,
            workspaceTrustService: this.workspaceTrustService,
            nukeCore: this.nukeCore,
            outputController: this.outputController
        });
        try {
            const registration = service.registerTestController(controller);
            if (this.disposed) {
                registration.dispose();
                controller.dispose();
                return;
            }
            this.controller = controller;
            this.registration = registration;
        } catch {
            controller.dispose();
        }
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.pendingRegistration = false;
        this.profileSubscription?.dispose();
        this.profileSubscription = undefined;
        this.registration?.dispose();
        this.registration = undefined;
        this.controller?.dispose();
        this.controller = undefined;
    }
}
