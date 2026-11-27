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

/**
 * FESTIM State Manager
 *
 * Manages the current FESTIM simulation state and provides methods for
 * state manipulation, validation, and change notifications. All mutating
 * operations fire {@link StateChangeEvent}s through the public event streams
 * so UI components react to data changes.
 *
 * @module festim-studio/browser
 */

import { injectable, inject } from '@theia/core/shared/inversify';
import { Emitter, Event } from '@theia/core/lib/common';

import {
    FestimState,
    FestimCheckpointImport,
    FestimDriftTerm,
    FestimEnclosure,
    FestimImplicitSpecies,
    FestimMaterial,
    FestimMesh,
    FestimProjectMetadata,
    FestimReaction,
    FestimSpecies,
    FestimSettings,
    FestimSubdomain,
    FestimTrap,
    createDefaultFestimState
} from '../common/festim-state-schema';
import { FestimBackendService, StateChangeEvent, ValidateResult } from '../common/festim-protocol';

@injectable()
export class FestimStateManager {
    @inject(FestimBackendService)
    protected readonly backendService: FestimBackendService;

    /** Internal mutable state — access through `getState` to receive a copy. */
    private _state: FestimState = createDefaultFestimState();
    /** Dirty flag tracking unsaved modifications. */
    private _isDirty = false;
    /** Absolute file path of the currently loaded project, if any. */
    private _projectPath?: string;
    /** Whether a project is open in the dashboard, including an unsaved new project. */
    private _hasProject = false;

    /** Fires whenever a granular state change occurs (add/update/delete). */
    private readonly _onStateChange = new Emitter<StateChangeEvent>();
    /** Public event stream for state change notifications. */
    readonly onStateChange: Event<StateChangeEvent> = this._onStateChange.event;

    /** Fires when the entire state is replaced (e.g. after load/reset). */
    private readonly _onStateReload = new Emitter<FestimState>();
    /** Public event stream for full state reload notifications. */
    readonly onStateReload: Event<FestimState> = this._onStateReload.event;

    /** Fires when the dirty flag transitions between `true` and `false`. */
    private readonly _onDirtyChange = new Emitter<boolean>();
    /** Public event stream for dirty-state notifications. */
    readonly onDirtyChange: Event<boolean> = this._onDirtyChange.event;

    /** Fires when the project file path changes (load, save-as, reset, etc.). */
    private readonly _onProjectPathChange = new Emitter<string | undefined>();
    /** Public event stream for project-path notifications. */
    readonly onProjectPathChange: Event<string | undefined> = this._onProjectPathChange.event;

    // ============================================================================
    // State Accessors
    // ============================================================================

    /**
     * Get the current state.
     * @returns A deep copy of the current {@link FestimState}.
     */
    getState(): FestimState {
        return JSON.parse(JSON.stringify(this._state));
    }

    /**
     * Replace the entire state.
     * @param state - The new state to adopt.
     * @param markDirty - Whether to mark the state as dirty after replacement. Defaults to `true`.
     */
    setState(state: FestimState, markDirty = true): void {
        this._state = JSON.parse(JSON.stringify(state));
        this._state.metadata.modified = new Date().toISOString();
        this._hasProject = true;
        if (markDirty) {
            this.markDirty();
        }
        this._onStateReload.fire(this.getState());
    }

    /** Whether a project is open (including an unsaved new project). */
    get hasProject(): boolean {
        return this._hasProject;
    }

    /** Whether the state has unsaved changes. */
    get isDirty(): boolean {
        return this._isDirty;
    }

    /**
     * Path to the current project file (if saved).
     * @returns The absolute file path, or `undefined` for unsaved projects.
     */
    get projectPath(): string | undefined {
        return this._projectPath;
    }

    // ============================================================================
    // State Modifications
    // ============================================================================

    /** Mark the state as dirty (has unsaved changes). */
    markDirty(): void {
        if (!this._isDirty) {
            this._isDirty = true;
            this._onDirtyChange.fire(true);
        }
    }

    /** Mark the state as clean (all changes saved). */
    markClean(): void {
        if (this._isDirty) {
            this._isDirty = false;
            this._onDirtyChange.fire(false);
        }
    }

    /** Set the project file path. */
    setProjectPath(path: string): void {
        this._hasProject = true;
        this._projectPath = path;
        this._onProjectPathChange.fire(path);
    }

    /** Clear the project path, indicating a new unsaved project. */
    clearProjectPath(): void {
        this._hasProject = false;
        this._projectPath = undefined;
        this._onProjectPathChange.fire(undefined);
    }

    /**
     * Update solver settings.
     * @param updates - Partial settings object with the new values.
     */
    updateSettings(updates: Partial<FestimSettings>): void {
        this._state.settings = { ...this._state.settings, ...updates };
        this.markDirty();
        this._onStateChange.fire({ path: 'settings', type: 'update', value: this._state.settings });
    }

    /**
     * Update project metadata.
     * @param updates - Partial metadata object with the new values.
     */
    updateMetadata(updates: Partial<FestimProjectMetadata>): void {
        const oldValue = this._state.metadata;
        this._state.metadata = {
            ...oldValue,
            ...updates,
            modified: new Date().toISOString()
        };
        this.markDirty();
        this._onStateChange.fire({ path: 'metadata', type: 'update', value: this._state.metadata, oldValue });
    }

    /**
     * Add a subdomain.
     * @param subdomain - The {@link FestimSubdomain} to add.
     */
    addSubdomain(subdomain: FestimSubdomain): void {
        this._state.subdomains.push(subdomain);
        this.markDirty();
        this._onStateChange.fire({ path: `subdomains.${subdomain.id}`, type: 'add', value: subdomain });
    }

    /**
     * Update an existing subdomain.
     * @param id - The ID of the subdomain to update.
     * @param updates - Partial subdomain object with the new values.
     */
    updateSubdomain(id: number, updates: Partial<FestimSubdomain>): void {
        const index = this._state.subdomains.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.subdomains[index];
            this._state.subdomains[index] = { ...oldValue, ...updates };
            this.markDirty();
            this._onStateChange.fire({ path: `subdomains.${id}`, type: 'update', value: this._state.subdomains[index], oldValue });
        }
    }

    /**
     * Remove a subdomain by ID.
     * @param id - The ID of the subdomain to remove.
     */
    removeSubdomain(id: number): void {
        const index = this._state.subdomains.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.subdomains[index];
            this._state.subdomains.splice(index, 1);
            this.markDirty();
            this._onStateChange.fire({ path: `subdomains.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Add a volume subdomain.
     * @param subdomain - The volume {@link FestimSubdomain} to add.
     */
    addVolumeSubdomain(subdomain: FestimSubdomain): void {
        const entry = { ...subdomain, kind: 'volume' as const };
        this._state.subdomains.push(entry);
        this.markDirty();
        this._onStateChange.fire({ path: `subdomains.${entry.id}`, type: 'add', value: entry });
    }

    /**
     * Update a volume subdomain.
     * @param id - The ID of the volume subdomain to update.
     * @param updates - Partial subdomain object with the new values.
     */
    updateVolumeSubdomain(id: number, updates: Partial<FestimSubdomain>): void {
        const index = this._state.subdomains.findIndex((entry) => entry.id === id && entry.kind === 'volume');
        if (index >= 0) {
            const oldValue = this._state.subdomains[index];
            this._state.subdomains[index] = { ...oldValue, ...updates };
            this.markDirty();
            this._onStateChange.fire({ path: `subdomains.${id}`, type: 'update', value: this._state.subdomains[index], oldValue });
        }
    }

    /**
     * Remove a volume subdomain by ID.
     * @param id - The ID of the volume subdomain to remove.
     */
    removeVolumeSubdomain(id: number): void {
        const index = this._state.subdomains.findIndex((entry) => entry.id === id && entry.kind === 'volume');
        if (index >= 0) {
            const oldValue = this._state.subdomains[index];
            this._state.subdomains.splice(index, 1);
            this.markDirty();
            this._onStateChange.fire({ path: `subdomains.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Add a surface subdomain.
     * @param subdomain - The surface {@link FestimSubdomain} to add.
     */
    addSurfaceSubdomain(subdomain: FestimSubdomain): void {
        const entry = { ...subdomain, kind: 'surface' as const };
        this._state.subdomains.push(entry);
        this.markDirty();
        this._onStateChange.fire({ path: `subdomains.${entry.id}`, type: 'add', value: entry });
    }

    /**
     * Add a material.
     * @param material - The {@link FestimMaterial} to add.
     */
    addMaterial(material: FestimMaterial): void {
        this._state.materials.push(material);
        this.markDirty();
        this._onStateChange.fire({ path: `materials.${material.id}`, type: 'add', value: material });
    }

    /**
     * Add a species.
     * @param species - The {@link FestimSpecies} to add.
     */
    addSpecies(species: FestimSpecies): void {
        this._state.species.push(species);
        this.markDirty();
        this._onStateChange.fire({ path: `species.${species.id}`, type: 'add', value: species });
    }

    /**
     * Add an immobile species (mobile flag forced to `false`).
     * @param species - The immobile {@link FestimSpecies} to add.
     */
    addImmobileSpecies(species: FestimSpecies): void {
        const entry = { ...species, mobile: false };
        this._state.species.push(entry);
        this.markDirty();
        this._onStateChange.fire({ path: `species.${entry.id}`, type: 'add', value: entry });
    }

    /**
     * Update an existing material.
     * @param id - The ID of the material to update.
     * @param updates - Partial material object with the new values.
     */
    updateMaterial(id: number, updates: Partial<FestimMaterial>): void {
        const index = this._state.materials.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.materials[index];
            this._state.materials[index] = { ...oldValue, ...updates };
            this.markDirty();
            this._onStateChange.fire({ path: `materials.${id}`, type: 'update', value: this._state.materials[index], oldValue });
        }
    }

    /**
     * Update an existing species.
     * @param id - The ID of the species to update.
     * @param updates - Partial species object with the new values.
     */
    updateSpecies(id: number, updates: Partial<FestimSpecies>): void {
        const index = this._state.species.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.species[index];
            this._state.species[index] = { ...oldValue, ...updates };
            this.markDirty();
            this._onStateChange.fire({ path: `species.${id}`, type: 'update', value: this._state.species[index], oldValue });
        }
    }

    /**
     * Remove a species by ID.
     * @param id - The ID of the species to remove.
     */
    removeSpecies(id: number): void {
        const index = this._state.species.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.species[index];
            this._state.species.splice(index, 1);
            this.markDirty();
            this._onStateChange.fire({ path: `species.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Add an implicit species (trap sites; never listed in `model.species`).
     * @param species - The {@link FestimImplicitSpecies} to add.
     */
    addImplicitSpecies(species: FestimImplicitSpecies): void {
        if (!Array.isArray(this._state.implicitSpecies)) {
            this._state.implicitSpecies = [];
        }
        this._state.implicitSpecies.push(species);
        this.markDirty();
        this._onStateChange.fire({ path: `implicitSpecies.${species.id}`, type: 'add', value: species });
    }

    /**
     * Add a trap.
     * @param trap - The {@link FestimTrap} to add.
     */
    addTrap(trap: FestimTrap): void {
        if (!Array.isArray(this._state.traps)) {
            this._state.traps = [];
        }
        this._state.traps.push(trap);
        this.markDirty();
        this._onStateChange.fire({ path: `traps.${trap.id}`, type: 'add', value: trap });
    }

    /**
     * Update an existing trap.
     * @param id - The ID of the trap to update.
     * @param updates - Partial trap object with the new values.
     */
    updateTrap(id: number, updates: Partial<FestimTrap>): void {
        const traps = this._state.traps ?? [];
        const index = traps.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = traps[index];
            traps[index] = { ...oldValue, ...updates };
            this._state.traps = traps;
            this.markDirty();
            this._onStateChange.fire({ path: `traps.${id}`, type: 'update', value: traps[index], oldValue });
        }
    }

    /**
     * Remove a trap by ID.
     * @param id - The ID of the trap to remove.
     */
    removeTrap(id: number): void {
        const traps = this._state.traps ?? [];
        const index = traps.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = traps[index];
            traps.splice(index, 1);
            this._state.traps = traps;
            this.markDirty();
            this._onStateChange.fire({ path: `traps.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Add a reaction.
     * @param reaction - The {@link FestimReaction} to add.
     */
    addReaction(reaction: FestimReaction): void {
        this._state.reactions.push(reaction);
        this.markDirty();
        this._onStateChange.fire({ path: `reactions.${reaction.id}`, type: 'add', value: reaction });
    }

    /**
     * Update an existing reaction.
     * @param id - The ID of the reaction to update.
     * @param updates - Partial reaction object with the new values.
     */
    updateReaction(id: number, updates: Partial<FestimReaction>): void {
        const index = this._state.reactions.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.reactions[index];
            this._state.reactions[index] = { ...oldValue, ...updates };
            this.markDirty();
            this._onStateChange.fire({ path: `reactions.${id}`, type: 'update', value: this._state.reactions[index], oldValue });
        }
    }

    /**
     * Remove a reaction by ID.
     * @param id - The ID of the reaction to remove.
     */
    removeReaction(id: number): void {
        const index = this._state.reactions.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.reactions[index];
            this._state.reactions.splice(index, 1);
            this.markDirty();
            this._onStateChange.fire({ path: `reactions.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Add a mesh (1D, XDMF, or external DOLFINx).
     * @param mesh - The {@link FestimMesh} to add.
     */
    addProjectMesh(mesh: FestimMesh): void {
        this._state.mesh.push(mesh);
        this.markDirty();
        this._onStateChange.fire({ path: `mesh.${mesh.id}`, type: 'add', value: mesh });
    }

    /**
     * Update an existing mesh.
     * @param id - The ID of the mesh to update.
     * @param updates - Partial mesh object with the new values.
     */
    updateProjectMesh(id: number, updates: Partial<FestimMesh>): void {
        const index = this._state.mesh.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.mesh[index];
            this._state.mesh[index] = { ...oldValue, ...updates };
            this.markDirty();
            this._onStateChange.fire({ path: `mesh.${id}`, type: 'update', value: this._state.mesh[index], oldValue });
        }
    }

    /**
     * Remove a mesh by ID.
     * @param id - The ID of the mesh to remove.
     */
    removeProjectMesh(id: number): void {
        const index = this._state.mesh.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.mesh[index];
            this._state.mesh.splice(index, 1);
            this.markDirty();
            this._onStateChange.fire({ path: `mesh.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Add a drift term (Soret, electromigration, advection, or stress).
     * @param term - The {@link FestimDriftTerm} to add.
     */
    addDriftTerm(term: FestimDriftTerm): void {
        this._state.driftTerms.push(term);
        this.markDirty();
        this._onStateChange.fire({ path: `driftTerms.${term.id}`, type: 'add', value: term });
    }

    /**
     * Update an existing drift term.
     * @param id - The ID of the drift term to update.
     * @param updates - Partial drift-term object with the new values.
     */
    updateDriftTerm(id: number, updates: Partial<FestimDriftTerm>): void {
        const index = this._state.driftTerms.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.driftTerms[index];
            this._state.driftTerms[index] = { ...oldValue, ...updates };
            this.markDirty();
            this._onStateChange.fire({ path: `driftTerms.${id}`, type: 'update', value: this._state.driftTerms[index], oldValue });
        }
    }

    /**
     * Remove a drift term by ID.
     * @param id - The ID of the drift term to remove.
     */
    removeDriftTerm(id: number): void {
        const index = this._state.driftTerms.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.driftTerms[index];
            this._state.driftTerms.splice(index, 1);
            this.markDirty();
            this._onStateChange.fire({ path: `driftTerms.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Add an enclosure.
     * @param enclosure - The {@link FestimEnclosure} to add.
     */
    addEnclosure(enclosure: FestimEnclosure): void {
        this._state.enclosures.push(enclosure);
        this.markDirty();
        this._onStateChange.fire({ path: `enclosures.${enclosure.id}`, type: 'add', value: enclosure });
    }

    /**
     * Update an existing enclosure.
     * @param id - The ID of the enclosure to update.
     * @param updates - Partial enclosure object with the new values.
     */
    updateEnclosure(id: number, updates: Partial<FestimEnclosure>): void {
        const index = this._state.enclosures.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.enclosures[index];
            this._state.enclosures[index] = { ...oldValue, ...updates };
            this.markDirty();
            this._onStateChange.fire({ path: `enclosures.${id}`, type: 'update', value: this._state.enclosures[index], oldValue });
        }
    }

    /**
     * Remove an enclosure by ID.
     * @param id - The ID of the enclosure to remove.
     */
    removeEnclosure(id: number): void {
        const index = this._state.enclosures.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.enclosures[index];
            this._state.enclosures.splice(index, 1);
            this.markDirty();
            this._onStateChange.fire({ path: `enclosures.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Add a checkpoint import as an initial condition (`read_function_from_file`).
     * @param checkpoint - The checkpoint import to add.
     * @param volumeId - Target volume subdomain id.
     * @param speciesId - Target species id (concentration checkpoints only).
     */
    addCheckpoint(checkpoint: FestimCheckpointImport, volumeId?: number, speciesId?: number): void {
        if (checkpoint.name === undefined || checkpoint.name.trim().length === 0) {
            throw new Error('Checkpoint imports require the stored function name.');
        }
        const entry = {
            id: this.getNextInitialConditionId(),
            kind: 'concentration' as const,
            volumeId,
            speciesId,
            checkpoint
        };
        this._state.initialConditions.push(entry);
        this.markDirty();
        this._onStateChange.fire({ path: `initialConditions.${entry.id}`, type: 'add', value: entry });
    }

    /**
     * Update an existing checkpoint import.
     * @param id - The ID of the initial condition carrying the checkpoint.
     * @param updates - Partial checkpoint import with the new values.
     */
    updateCheckpoint(id: number, updates: Partial<FestimCheckpointImport>): void {
        const index = this._state.initialConditions.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.initialConditions[index];
            this._state.initialConditions[index] = {
                ...oldValue,
                checkpoint: { ...(oldValue.checkpoint ?? { filename: '' }), ...updates }
            };
            this.markDirty();
            this._onStateChange.fire({
                path: `initialConditions.${id}`,
                type: 'update',
                value: this._state.initialConditions[index],
                oldValue
            });
        }
    }

    /**
     * Remove a checkpoint import by its initial-condition id.
     * @param id - The ID of the initial condition carrying the checkpoint.
     */
    removeCheckpoint(id: number): void {
        const index = this._state.initialConditions.findIndex((entry) => entry.id === id);
        if (index >= 0) {
            const oldValue = this._state.initialConditions[index];
            this._state.initialConditions.splice(index, 1);
            this.markDirty();
            this._onStateChange.fire({ path: `initialConditions.${id}`, type: 'delete', oldValue });
        }
    }

    /**
     * Validate the current state via the backend service.
     * @returns A promise resolving to the {@link ValidateResult}.
     */
    async validate(): Promise<ValidateResult> {
        return this.backendService.validate({ state: this._state, level: 'standard' });
    }

    /** Start an unsaved project from a prepared state (template or blank). */
    startProject(state: FestimState): void {
        this._state = JSON.parse(JSON.stringify(state));
        this._state.metadata.modified = new Date().toISOString();
        this._hasProject = true;
        this._isDirty = true;
        this._projectPath = undefined;
        this._onStateReload.fire(this.getState());
        this._onDirtyChange.fire(true);
        this._onProjectPathChange.fire(undefined);
    }

    /** Reset to the default empty state, keeping the project active for editing.
     *
     * The dashboard tabs need an active project to render, so a blank new
     * project stays open even though it has no file path yet.
     */
    reset(): void {
        this._state = createDefaultFestimState();
        this._isDirty = false;
        this._hasProject = true;
        this._projectPath = undefined;
        this._onStateReload.fire(this.getState());
        this._onDirtyChange.fire(false);
        this._onProjectPathChange.fire(undefined);
    }

    // ============================================================================
    // ID Generation Helpers
    // ============================================================================

    /**
     * Get the next available subdomain ID.
     * @returns The smallest unused positive integer ID for subdomains.
     */
    getNextSubdomainId(): number {
        const ids = this._state.subdomains.map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available material ID.
     * @returns The smallest unused positive integer ID for materials.
     */
    getNextMaterialId(): number {
        const ids = this._state.materials.map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available species ID.
     * @returns The smallest unused positive integer ID for species.
     */
    getNextSpeciesId(): number {
        const ids = this._state.species.map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available reaction ID.
     * @returns The smallest unused positive integer ID for reactions.
     */
    getNextReactionId(): number {
        const ids = this._state.reactions.map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available trap ID.
     * @returns The smallest unused positive integer ID for traps.
     */
    getNextTrapId(): number {
        const ids = (this._state.traps ?? []).map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available implicit-species ID.
     * @returns The smallest unused positive integer ID for implicit species.
     */
    getNextImplicitSpeciesId(): number {
        const ids = (this._state.implicitSpecies ?? []).map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available mesh ID.
     * @returns The smallest unused positive integer ID for meshes.
     */
    getNextMeshId(): number {
        const ids = this._state.mesh.map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available drift-term ID.
     * @returns The smallest unused positive integer ID for drift terms.
     */
    getNextDriftTermId(): number {
        const ids = this._state.driftTerms.map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available initial-condition ID.
     * @returns The smallest unused positive integer ID for initial conditions.
     */
    getNextInitialConditionId(): number {
        const ids = this._state.initialConditions.map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }

    /**
     * Get the next available enclosure ID.
     * @returns The smallest unused positive integer ID for enclosures.
     */
    getNextEnclosureId(): number {
        const ids = this._state.enclosures.map((entry) => entry.id);
        return ids.length > 0 ? Math.max(...ids) + 1 : 1;
    }
}
