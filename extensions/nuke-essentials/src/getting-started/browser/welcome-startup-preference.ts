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

export const WELCOME_STARTUP_PREFERENCE = 'workbench.startupEditor';
export const DEFAULT_WELCOME_STARTUP_VALUE = 'welcomePage';

export interface WelcomePreferenceChange {
    readonly preferenceName?: string;
}

export interface WelcomePreferenceService {
    readonly ready: Promise<unknown>;
    get(preferenceName: string, defaultValue?: string): unknown;
    updateValue(preferenceName: string, value: string): Promise<unknown>;
    onPreferenceChanged(listener: (change: WelcomePreferenceChange) => void): { dispose(): void };
}

export interface WelcomeStartupPreferenceSnapshot {
    readonly value: string;
    readonly ready: boolean;
    readonly enabled: boolean;
}

export interface WelcomeStartupPreferenceView {
    emit(snapshot: WelcomeStartupPreferenceSnapshot): void;
}

/** Normalize missing or malformed preference values to the default. */
export function normalizeWelcomeStartupValue(value: unknown): string {
    return typeof value === 'string' && value ? value : DEFAULT_WELCOME_STARTUP_VALUE;
}

/** True for both startup modes that show the Welcome page. */
export function isWelcomeStartupEnabled(value: string): boolean {
    return value === 'welcomePage' || value === 'welcomePageInEmptyWorkbench';
}

/**
 * Owns the persisted startup preference independently of any Welcome view.
 * Only one write is in flight at a time; rapid toggles and newly opened views
 * supersede older choices, writes continue draining after the view closes,
 * and the displayed value reverts only when the latest choice fails.
 */
class WelcomeStartupPreferenceStore {
    protected currentValue = DEFAULT_WELCOME_STARTUP_VALUE;
    protected confirmedValue = DEFAULT_WELCOME_STARTUP_VALUE;
    protected desiredValue = DEFAULT_WELCOME_STARTUP_VALUE;
    protected ready = false;
    protected pending = false;
    protected initialized = false;
    protected listening = false;
    protected externalChangeSeen = false;
    protected listener: { dispose(): void } | undefined;
    protected readonly views = new Set<WelcomeStartupPreferenceView>();

    constructor(
        protected readonly preferenceService: WelcomePreferenceService,
        protected readonly logError: (message: string, error: unknown) => void
    ) {}

    getSnapshot(): WelcomeStartupPreferenceSnapshot {
        return {
            value: this.currentValue,
            ready: this.ready,
            enabled: this.ready && isWelcomeStartupEnabled(this.currentValue)
        };
    }

    attach(view: WelcomeStartupPreferenceView): void {
        this.ensureStarted();
        this.views.add(view);
        if (!this.listening) {
            this.ensureListener();
            if (this.ready && !this.pending) {
                this.syncFromService();
            }
        }
        if (this.ready) {
            view.emit(this.getSnapshot());
        }
    }

    detach(view: WelcomeStartupPreferenceView): void {
        this.views.delete(view);
        this.stopListenerIfIdle();
    }

    toggle(): void {
        if (!this.ready) {
            return;
        }
        const nextValue = isWelcomeStartupEnabled(this.currentValue) ? 'none' : 'welcomePage';
        this.desiredValue = nextValue;
        this.currentValue = nextValue;
        this.emit();
        void this.flush();
    }

    protected ensureStarted(): void {
        if (this.initialized) {
            return;
        }
        this.initialized = true;
        let ready: Promise<unknown>;
        try {
            ready = Promise.resolve(this.preferenceService.ready);
        } catch (error) {
            ready = Promise.reject(error);
        }
        ready.then(
            () => {
                this.syncFromService();
                this.ready = true;
                this.emit();
            },
            () => {
                this.ready = true;
                this.emit();
            }
        );
    }

    protected ensureListener(): void {
        if (this.listening) {
            return;
        }
        try {
            this.listener = this.preferenceService.onPreferenceChanged((change) => this.handlePreferenceChanged(change));
            this.listening = true;
        } catch (error) {
            this.logError('[WelcomePreferences] Failed to listen for preference changes:', error);
        }
    }

    protected stopListenerIfIdle(): void {
        if (this.views.size > 0 || this.pending) {
            return;
        }
        try {
            this.listener?.dispose();
        } catch {
            // Disposal is best-effort.
        }
        this.listener = undefined;
        this.listening = false;
    }

    protected handlePreferenceChanged(change: WelcomePreferenceChange): void {
        if (change?.preferenceName !== WELCOME_STARTUP_PREFERENCE || !this.ready) {
            return;
        }
        if (this.pending) {
            this.externalChangeSeen = true;
            return;
        }
        this.syncFromService();
        this.emit();
    }

    protected syncFromService(): void {
        const nextValue = normalizeWelcomeStartupValue(
            this.preferenceService.get(WELCOME_STARTUP_PREFERENCE, DEFAULT_WELCOME_STARTUP_VALUE)
        );
        this.confirmedValue = nextValue;
        this.desiredValue = nextValue;
        this.currentValue = nextValue;
    }

    protected async flush(): Promise<void> {
        if (this.pending) {
            return;
        }
        this.pending = true;
        this.externalChangeSeen = false;
        try {
            // Keep draining even when no view is attached: closing Welcome must
            // not drop a queued latest choice while an earlier write is in flight.
            while (this.desiredValue !== this.confirmedValue) {
                const targetValue = this.desiredValue;
                try {
                    await this.preferenceService.updateValue(WELCOME_STARTUP_PREFERENCE, targetValue);
                } catch (error) {
                    this.logError('[WelcomePreferences] Failed to update preference:', error);
                    if (this.desiredValue === targetValue) {
                        this.desiredValue = this.confirmedValue;
                        this.currentValue = this.confirmedValue;
                        this.emit();
                    }
                    continue;
                }
                this.confirmedValue = targetValue;
            }
        } finally {
            this.pending = false;
            if (this.externalChangeSeen) {
                const previousValue = this.currentValue;
                this.syncFromService();
                if (this.currentValue !== previousValue) {
                    this.emit();
                }
            }
            this.externalChangeSeen = false;
            this.stopListenerIfIdle();
        }
    }

    protected emit(): void {
        if (this.views.size === 0) {
            return;
        }
        const snapshot = this.getSnapshot();
        for (const view of [...this.views]) {
            view.emit(snapshot);
        }
    }
}

const preferenceStores = new WeakMap<object, WelcomeStartupPreferenceStore>();

function storeFor(
    preferenceService: WelcomePreferenceService,
    logError: (message: string, error: unknown) => void
): WelcomeStartupPreferenceStore {
    let store = preferenceStores.get(preferenceService);
    if (!store) {
        store = new WelcomeStartupPreferenceStore(preferenceService, logError);
        preferenceStores.set(preferenceService, store);
    }
    return store;
}

/**
 * View-scoped adapter for the shared startup preference store. Disposing the
 * adapter stops UI updates but lets accepted preference writes finish; a new
 * view attaches to the same store and can supersede an older queued choice.
 */
export class WelcomeStartupPreferenceController implements WelcomeStartupPreferenceView {
    protected readonly store: WelcomeStartupPreferenceStore;
    protected readonly storeView: WelcomeStartupPreferenceView;
    protected lastSnapshot: WelcomeStartupPreferenceSnapshot;
    protected started = false;
    protected disposed = false;

    constructor(
        preferenceService: WelcomePreferenceService,
        protected readonly onChange: (snapshot: WelcomeStartupPreferenceSnapshot) => void,
        logError: (message: string, error: unknown) => void = (message, error) => console.error(message, error)
    ) {
        this.store = storeFor(preferenceService, logError);
        this.storeView = { emit: (snapshot) => this.emit(snapshot) };
        this.lastSnapshot = this.store.getSnapshot();
    }

    getSnapshot(): WelcomeStartupPreferenceSnapshot {
        return this.lastSnapshot;
    }

    start(): void {
        if (this.started || this.disposed) {
            return;
        }
        this.started = true;
        this.store.attach(this.storeView);
    }

    toggle(): void {
        if (this.disposed) {
            return;
        }
        this.store.toggle();
    }

    dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        this.store.detach(this.storeView);
    }

    emit(snapshot: WelcomeStartupPreferenceSnapshot): void {
        if (this.disposed) {
            return;
        }
        this.lastSnapshot = snapshot;
        this.onChange(snapshot);
    }
}
