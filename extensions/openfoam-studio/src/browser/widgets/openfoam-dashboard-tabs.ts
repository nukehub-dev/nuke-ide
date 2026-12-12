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
 * Pure models for the tabbed OpenFOAM Studio dashboard.
 *
 * The dashboard shell, environment checklist, template grouping, case summary,
 * artifact grouping, residual bars, run history, and the browser-side results
 * report live here so the widget stays a renderer and the rules are testable
 * without a DOM.
 *
 * @module openfoam-studio/browser/widgets
 */

import type {
    FfnEnvironmentStatus,
    FfnResidual,
    FfnTemplateDescriptor,
    OpenFOAMToolchainInstaller,
    RunFfnCaseResult,
    SummarizeFfnResultsResult
} from '../../common/openfoam-studio-protocol';
import type { OpenFOAMCaseState, OpenFOAMNuclearDataProvenance, OpenFOAMSolver } from '../../common/openfoam-state-schema';
import { isManagedOpenFOAMToolchain } from '../../common/openfoam-toolchain';
import type { OpenFOAMToolchainListResult } from '../../common/openfoam-toolchain';
import type { NukeToolchainInstallPlan, NukeToolchainManualInstallStep, NukeToolchainScriptInstallStep } from 'nuke-core/lib/common';
import {
    formatFfnVersion,
    formatFissionGasRelease,
    formatFoamlibVersion,
    formatKeff,
    formatMissingLabels,
    formatMpiAvailability,
    formatOpenfoamVersion,
    formatPower,
    formatResidualRows,
    formatSolverAvailability,
    OPENFOAM_GUIDED_TEMPLATE_ID,
    partitionTemplates,
    summarizeNuclearData,
    targetProjectFile
} from './openfoam-dashboard-model';
import type { OpenFOAMDashboardForm, OpenFOAMTemplateCard, ReadinessTone } from './openfoam-dashboard-model';
import type { OpenFOAMTemplateParameterValues } from './openfoam-template-parameters';

/** Dashboard tab ids in display order. */
export type OpenFOAMDashboardTabId = 'case' | 'materials' | 'run' | 'results' | 'sweeps';

/** One dashboard tab descriptor. */
export interface OpenFOAMDashboardTab {
    id: OpenFOAMDashboardTabId;
    label: string;
    icon: string;
}

/** The six dashboard tabs. */
export const OPENFOAM_DASHBOARD_TABS: readonly OpenFOAMDashboardTab[] = [
    { id: 'case', label: 'Case', icon: 'flame' },
    { id: 'materials', label: 'Materials & Nuclear Data', icon: 'database' },
    { id: 'run', label: 'Run', icon: 'play' },
    { id: 'results', label: 'Results', icon: 'graph' },
    { id: 'sweeps', label: 'Sweeps', icon: 'beaker' }
];

/** Look up one tab descriptor. */
export function dashboardTab(id: OpenFOAMDashboardTabId): OpenFOAMDashboardTab {
    return OPENFOAM_DASHBOARD_TABS.find((tab) => tab.id === id) ?? OPENFOAM_DASHBOARD_TABS[0];
}

/** DOM id of one tab button. */
export function dashboardTabDomId(prefix: string, id: OpenFOAMDashboardTabId): string {
    return `${prefix}-tab-${id}`;
}

/** DOM id of the single tab panel. */
export function dashboardTabPanelDomId(prefix: string): string {
    return `${prefix}-tabpanel`;
}

/** One row of the environment setup checklist. */
export interface EnvironmentChecklistRow {
    id: 'python' | 'ffn' | 'foamlib' | 'openfoam' | 'solver' | 'mpi' | 'openmc';
    label: string;
    value: string;
    tone: ReadinessTone;
    /** `build` rows block a build, `run` rows block a solver run, `optional` never blocks. */
    blocking: 'build' | 'run' | 'optional';
    fix: string;
}

/** True when the probe reported a finding with this code. */
function hasFinding(status: FfnEnvironmentStatus, code: string): boolean {
    return status.findings.some((finding) => finding.code === code);
}

/** Optional OpenMC capability reported by the environment probe. */
function openMcAvailability(status: FfnEnvironmentStatus | undefined): boolean | undefined {
    return typeof status?.openmcAvailable === 'boolean' ? status.openmcAvailable : undefined;
}

/**
 * Derive the environment setup checklist from the last probe.
 *
 * Python and foamForNuclear block a build. A run also needs foamlib, ESI OpenFOAM,
 * the selected solver, and MPI for a multi-process case.
 */
export function environmentChecklist(
    status: FfnEnvironmentStatus | undefined,
    solver: OpenFOAMSolver = 'GeN-Foam'
): EnvironmentChecklistRow[] {
    const unchecked = status === undefined;
    const ffnTone: ReadinessTone = unchecked
        ? 'muted'
        : status.ffnAvailable && !hasFinding(status, 'openfoam.mismatch-ffn')
          ? 'ok'
          : 'error';
    const foamlibTone: ReadinessTone = unchecked
        ? 'muted'
        : status.foamlibAvailable === true
          ? 'ok'
          : status.foamlibAvailable === false
            ? 'error'
            : 'muted';
    const openMc = openMcAvailability(status);
    const openMcTone: ReadinessTone = unchecked || openMc === undefined ? 'muted' : openMc ? 'ok' : 'warning';
    return [
        {
            id: 'python',
            label: 'Python environment',
            value: status?.pythonCommand?.trim() ? status.pythonCommand : unchecked ? 'Not checked' : 'Not selected',
            tone: unchecked ? 'muted' : status.pythonCommand?.trim() ? 'ok' : 'error',
            blocking: 'build',
            fix: 'Select the Nuke Utils Python environment that owns the foamForNuclear install.'
        },
        {
            id: 'ffn',
            label: 'foamForNuclear v2512',
            value: formatFfnVersion(status),
            tone: ffnTone,
            blocking: 'build',
            fix: 'Use Manage toolchains to install the Python API into the selected environment.'
        },
        {
            id: 'foamlib',
            label: 'foamlib',
            value: formatFoamlibVersion(status),
            tone: foamlibTone,
            blocking: 'run',
            fix: 'Reinstall the foamForNuclear Python API; foamlib ships with it.'
        },
        {
            id: 'openfoam',
            label: 'ESI OpenFOAM v2606',
            value: formatOpenfoamVersion(status),
            tone: unchecked ? 'muted' : status.openfoamAvailable && status.blockMeshAvailable !== false ? 'ok' : 'error',
            blocking: 'run',
            fix: 'Register the OpenFOAM tree in Manage toolchains, or install it under the managed toolchain root.'
        },
        {
            id: 'solver',
            label: `${solver} executable`,
            value: formatSolverAvailability(status),
            tone: unchecked ? 'muted' : status.solverAvailable ? 'ok' : 'error',
            blocking: 'run',
            fix: `Build ${solver} from the foamForNuclear tree and put ${solver === 'OFFBEAT' ? 'offbeat' : solver} on PATH.`
        },
        {
            id: 'mpi',
            label: 'MPI',
            value: formatMpiAvailability(status),
            tone: unchecked ? 'muted' : status.mpiAvailable && status.decomposeParAvailable !== false ? 'ok' : 'warning',
            blocking: 'optional',
            fix: 'Parallel runs require mpirun and OpenFOAM decomposePar.'
        },
        {
            id: 'openmc',
            label: 'OpenMC (nuclear-data handoff)',
            value:
                openMc === undefined
                    ? unchecked
                        ? 'Not checked'
                        : 'Not reported by the probe'
                    : openMc
                      ? `Available${status?.openmcVersion?.trim() ? ` · ${status.openmcVersion}` : ''}`
                      : 'Not detected',
            tone: openMcTone,
            blocking: 'optional',
            fix: 'Install OpenMC 0.15+ in the environment to convert statepoints in the handoff dialog.'
        }
    ];
}

/** One-line summary of what is still missing. */
export function environmentMissingSummary(status: FfnEnvironmentStatus | undefined): string {
    if (status === undefined) {
        return 'Not checked yet.';
    }
    if (!status.success) {
        return status.error ?? 'The environment probe did not complete.';
    }
    return status.ready ? 'Ready to build and run.' : `Missing: ${formatMissingLabels(status.missing)}.`;
}

/**
 * Pick the checklist row the environment shortcut should focus.
 *
 * A non-ready row that blocks a build or run wins, then any non-ready row
 * (optional MPI/OpenMC warnings), and finally the first row so an all-ready
 * checklist still receives a meaningful focus target.
 */
export function firstUnreadyEnvironmentRow(rows: readonly EnvironmentChecklistRow[]): EnvironmentChecklistRow | undefined {
    if (rows.length === 0) {
        return undefined;
    }
    return rows.find((row) => row.tone !== 'ok' && row.blocking !== 'optional') ?? rows.find((row) => row.tone !== 'ok') ?? rows[0];
}

/** Quote a value as one POSIX shell word using single quotes. */
export function shellQuotePosix(value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`;
}

/** Script steps of one install plan carrying a usable (non-blank) script. */
function planScriptSteps(plan: NukeToolchainInstallPlan | undefined): NukeToolchainScriptInstallStep[] {
    if (plan === undefined || !Array.isArray(plan.steps)) {
        return [];
    }
    return plan.steps.filter(
        (step): step is NukeToolchainScriptInstallStep =>
            step.kind === 'script' && typeof step.script === 'string' && step.script.trim().length > 0
    );
}

/** Manual steps of one install plan. */
function planManualSteps(plan: NukeToolchainInstallPlan | undefined): NukeToolchainManualInstallStep[] {
    if (plan === undefined || !Array.isArray(plan.steps)) {
        return [];
    }
    return plan.steps.filter((step): step is NukeToolchainManualInstallStep => step.kind === 'manual');
}

/** Prefix every line of one guidance text as a shell comment. */
function commentLines(text: string): string[] {
    return text.split('\n').map((line) => (line.trim().length > 0 ? `# ${line}` : '#'));
}

/** String arguments of one script step, tolerating a malformed plan. */
function planScriptArgs(step: NukeToolchainScriptInstallStep): string[] {
    return Array.isArray(step.args) ? step.args.filter((arg) => typeof arg === 'string') : [];
}

/**
 * Render one install plan as a copyable shell snippet, or `undefined` when the
 * plan carries no usable step and the caller should use the legacy lookup.
 *
 * Script steps become one quoted `bash` line each; manual steps become
 * comments, so a manual-only plan yields guidance only and never a runnable
 * command.
 */
function installCommandFromPlan(plan: NukeToolchainInstallPlan): string | undefined {
    const scriptSteps = planScriptSteps(plan);
    const manualSteps = planManualSteps(plan);
    if (scriptSteps.length === 0 && manualSteps.length === 0) {
        return undefined;
    }
    const lines: string[] = [];
    for (const step of scriptSteps) {
        if (typeof step.description === 'string' && step.description.trim().length > 0) {
            lines.push(...commentLines(step.description));
        }
        const args = planScriptArgs(step)
            .map((arg) => shellQuotePosix(arg))
            .join(' ');
        lines.push(`bash ${shellQuotePosix(step.script)}${args.length > 0 ? ` ${args}` : ''}`);
    }
    for (const step of manualSteps) {
        if (typeof step.description === 'string' && step.description.trim().length > 0) {
            lines.push(...commentLines(step.description));
        }
        if (typeof step.instructions === 'string' && step.instructions.trim().length > 0) {
            lines.push(...commentLines(step.instructions));
        }
    }
    return lines.join('\n');
}

/**
 * Terminal launch arguments for the managed installer.
 *
 * A plan with a script step launches its first script step as
 * `bash <script> <args...>` (raw, unquoted: the terminal runner owns the
 * words). A manual-only plan launches nothing and returns `undefined`, even
 * when a fallback installer is supplied. Only a missing or step-free plan
 * falls back to the legacy path-based arguments built from the installer
 * lookup, including the macOS flag the dashboard previously added itself.
 */
export function openfoamInstallTerminalArgs(
    plan: NukeToolchainInstallPlan | undefined,
    fallback?: Pick<OpenFOAMToolchainInstaller, 'scriptPath' | 'pythonCommand'> & { allowMacOS?: boolean }
): string[] | undefined {
    const [scriptStep] = planScriptSteps(plan);
    if (scriptStep !== undefined) {
        return ['bash', scriptStep.script, ...planScriptArgs(scriptStep)];
    }
    if (plan !== undefined && planManualSteps(plan).length > 0) {
        return undefined;
    }
    const script = fallback?.scriptPath?.trim();
    if (script === undefined || script.length === 0) {
        return undefined;
    }
    const python = fallback?.pythonCommand?.trim();
    return [
        'bash',
        script,
        ...(python !== undefined && python.length > 0 ? ['--python', python] : []),
        ...(fallback?.allowMacOS === true ? ['--allow-macos'] : [])
    ];
}

/**
 * Copyable source-install command for the selected environment.
 *
 * When an install plan is supplied it wins: script steps render as quoted
 * `bash` lines and manual steps as guidance comments (see
 * {@link installCommandFromPlan}). Without a usable plan, uses the locally
 * resolved installer script (probe result or the probe-free
 * `getToolchainInstaller` lookup) and never pipes a remote script into a
 * shell. When no local script can be resolved, returns guidance comments
 * instead of a runnable remote command.
 */
export function openfoamInstallCommand(
    status: FfnEnvironmentStatus | undefined,
    installer?: Pick<OpenFOAMToolchainInstaller, 'scriptPath' | 'pythonCommand'>,
    plan?: NukeToolchainInstallPlan
): string {
    if (plan !== undefined) {
        const fromPlan = installCommandFromPlan(plan);
        if (fromPlan !== undefined) {
            return fromPlan;
        }
    }
    const python = status?.pythonCommand?.trim() || installer?.pythonCommand?.trim();
    const args = python !== undefined && python.length > 0 ? ` --python ${shellQuotePosix(python)}` : '';
    const script = status?.installerScriptPath?.trim() || installer?.scriptPath?.trim();
    if (script === undefined || script.length === 0) {
        return [
            '# The managed installer script could not be located in this build.',
            '# Use "Install in terminal" from a build that bundles it, or run',
            '# extensions/openfoam-studio/python/install_openfoam_toolchain.sh',
            '# from a NukeIDE checkout in a terminal.'
        ].join('\n');
    }
    return [
        '# Installs OpenFOAM and FFN under ~/.nuke-ide/toolchains/openfoam-studio',
        '# (override with NUKE_OPENFOAM_TOOLCHAIN_ROOT). Run from anywhere.',
        `bash ${shellQuotePosix(script)}${args}`
    ].join('\n');
}

/**
 * Whether the Environment card should offer the managed installer.
 *
 * A registered toolchain or an active runtime means setup already exists; hide
 * the source-install actions so they do not read as a permanent environment
 * requirement.
 */
export function needsManagedToolchainInstall(list: OpenFOAMToolchainListResult | undefined): boolean {
    if (list === undefined) {
        return false;
    }
    return !list.toolchains.some(({ registered, descriptor }) => registered && isManagedOpenFOAMToolchain(descriptor));
}

/** Compact case summary derived from the guided form. */
export interface CaseSummary {
    rows: { label: string; value: string }[];
    projectFile?: string;
}

/** Display value of one descriptor-driven parameter. */
export function formatTemplateParameterValue(
    parameter: NonNullable<OpenFOAMTemplateCard['parameters']>[number],
    value: string | boolean | undefined
): string {
    if (parameter.kind === 'boolean') {
        return value === true ? 'Enabled' : 'Disabled';
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (text.length === 0) {
        return '—';
    }
    if (parameter.kind === 'select') {
        const option = parameter.options?.find((entry) => entry.value === text);
        return option?.label ?? text;
    }
    return parameter.unit === undefined || parameter.unit.trim().length === 0 ? text : `${text} ${parameter.unit}`;
}

/**
 * Describe the active template for the Case summary card.
 *
 * The guided slab keeps its Mesh/Time/Physics summary. A descriptor-driven
 * template lists its declared parameter surface and the target project file.
 */
export function describeCaseSummary(
    form: OpenFOAMDashboardForm,
    workspaceDirectory?: string,
    template?: OpenFOAMTemplateCard,
    values?: OpenFOAMTemplateParameterValues
): CaseSummary {
    const projectFile = targetProjectFile(form, workspaceDirectory);
    const templateValue = template === undefined ? OPENFOAM_GUIDED_TEMPLATE_ID : `${template.name} · ${template.id}`;
    if (template !== undefined && template.id !== OPENFOAM_GUIDED_TEMPLATE_ID && (template.parameters ?? []).length > 0) {
        return {
            ...(projectFile === undefined ? {} : { projectFile }),
            rows: [
                { label: 'Template', value: templateValue },
                ...(template.parameters ?? []).map((parameter) => ({
                    label: parameter.label,
                    value: formatTemplateParameterValue(parameter, values?.[parameter.key])
                })),
                { label: 'Output', value: projectFile === undefined ? 'Name the project and output directory.' : projectFile }
            ]
        };
    }
    const processes = form.processes.trim() || '—';
    return {
        ...(projectFile === undefined ? {} : { projectFile }),
        rows: [
            { label: 'Template', value: templateValue },
            {
                label: 'Mesh',
                value: `${form.slabHeight || '—'} m tall · ${form.axialCells || '—'} axial cells`
            },
            {
                label: 'Cross-section',
                value: `${form.crossSectionWidth || '—'} m × ${form.crossSectionDepth || '—'} m`
            },
            {
                label: 'Time',
                value: `end ${form.endTime || '—'} s · dt ${form.timeStep || '—'} s · write every ${form.writeInterval || '—'}`
            },
            {
                label: 'Physics',
                value: `fuel fraction ${form.fuelFraction || '—'} · ${processes} MPI process${processes === '1' ? '' : 'es'}`
            },
            { label: 'Output', value: projectFile === undefined ? 'Name the project and output directory.' : projectFile }
        ]
    };
}

/** One template gallery group. */
export interface TemplateGalleryGroup {
    id: 'guided' | 'reactor' | 'fuel';
    label: 'Guided' | 'Reactor' | 'Fuel';
    cards: OpenFOAMTemplateCard[];
}

/** Fallback guided card used before the template catalog loads. */
export function fallbackGuidedTemplateCard(): OpenFOAMTemplateCard {
    return {
        id: OPENFOAM_GUIDED_TEMPLATE_ID,
        name: 'Guided 1D reactor slab',
        kind: 'guided',
        kindLabel: 'Guided',
        description:
            'One-group neutron diffusion in a 1D slab built through the foamForNuclear Python API. The solver is not started by a build.',
        solver: 'GeN-Foam',
        buildable: true
    };
}

/**
 * Group the catalog into Guided, Reactor, and Fuel sections.
 *
 * Buildable and reference cards share their family group; the guided slot
 * always renders with the static fallback while the catalog is unavailable.
 */
export function templateGallery(cards: readonly FfnTemplateDescriptor[] | undefined): TemplateGalleryGroup[] {
    const { buildable, references } = partitionTemplates(cards);
    const all = [...buildable, ...references];
    const guidedBuildable = buildable.filter((card) => card.kind === 'guided');
    const guidedCards = guidedBuildable.length > 0 ? guidedBuildable : [fallbackGuidedTemplateCard()];
    const groups: TemplateGalleryGroup[] = [
        { id: 'guided', label: 'Guided', cards: guidedCards },
        { id: 'reactor', label: 'Reactor', cards: all.filter((card) => card.kind === 'reactor') },
        { id: 'fuel', label: 'Fuel', cards: all.filter((card) => card.kind === 'fuel') }
    ];
    return groups.filter((group) => group.cards.length > 0);
}

/** Why a reference card cannot be built in this release. */
export function referenceCardReason(card: Pick<OpenFOAMTemplateCard, 'name' | 'solver' | 'limitations'>): string {
    if (card.limitations !== undefined && card.limitations.trim().length > 0) {
        return card.limitations;
    }
    return `${card.name} mirrors the upstream ${card.solver} tutorial, but this release builds only the catalog templates marked buildable. It stays a read-only reference.`;
}

/** One nuclear-data source card. */
export interface NuclearDataSourceCard {
    id: 'guided' | 'openmc';
    title: string;
    description: string;
    active: boolean;
    detail: string;
}

/**
 * Describe the two nuclear-data sources.
 *
 * An OpenMC conversion activates the statepoint card; guided or authored data
 * activates the guided card. Without an active state both cards stay inactive
 * and the tab renders its compact empty state.
 */
export function nuclearSourceCards(state: OpenFOAMCaseState | undefined): NuclearDataSourceCard[] {
    const summary = summarizeNuclearData(state?.nuclearData);
    const provenance = state?.nuclearData.provenance;
    const openmcActive = summary !== undefined && provenance?.source === 'openmc';
    const guidedActive = summary !== undefined && !openmcActive;
    return [
        {
            id: 'guided',
            title: 'Guided template',
            description: 'One built-in zone with the foamForNuclear tutorial cross sections.',
            active: guidedActive,
            detail: guidedActive
                ? `${summary?.zoneNames ?? '—'} · ${summary?.energyGroups ?? '—'} energy group${summary?.energyGroups === '1' ? '' : 's'}`
                : 'Selects automatically for a built or opened guided case.'
        },
        {
            id: 'openmc',
            title: 'OpenMC statepoint',
            description: 'Convert an OpenMC statepoint into zones and group cross sections.',
            active: openmcActive,
            detail: openmcActive
                ? `${summary?.zoneNames ?? '—'} · ${summary?.energyGroups ?? '—'} energy group${summary?.energyGroups === '1' ? '' : 's'} · ${summary?.delayedGroups ?? '—'} delayed groups`
                : 'Uses a patched project copy; the original project is never overwritten.'
        }
    ];
}

/** Human-readable provenance rows for the nuclear-data disclosure. */
export function provenanceRows(provenance: OpenFOAMNuclearDataProvenance | undefined): { label: string; value: string }[] {
    if (provenance === undefined) {
        return [];
    }
    return [
        { label: 'Source', value: provenance.source },
        { label: 'Statepoint', value: provenance.statepointPath },
        { label: 'Model directory', value: provenance.modelDirectory },
        { label: 'State name', value: provenance.stateName }
    ];
}

/** Artifact groups shown by the Results tab. */
export type ArtifactGroupId = 'logs' | 'tables' | 'fields' | 'other';

/** One artifact group. */
export interface ArtifactGroup {
    id: ArtifactGroupId;
    label: string;
    files: string[];
}

const FIELD_EXTENSIONS = new Set(['.vtk', '.vtu', '.vtkhdf', '.xdmf', '.xmf', '.vtx', '.bp', '.h5']);
const TABLE_EXTENSIONS = new Set(['.csv', '.dat', '.txt', '.tsv']);
const LOG_EXTENSIONS = new Set(['.log', '.out', '.err']);

/** Classify one artifact by its extension. */
export function artifactGroupId(file: string): ArtifactGroupId {
    const base = file.replace(/\\/g, '/').split('/').pop() ?? file;
    const dot = base.lastIndexOf('.');
    const extension = dot < 0 ? '' : base.slice(dot).toLowerCase();
    if (LOG_EXTENSIONS.has(extension) || /^log\./i.test(base)) {
        return 'logs';
    }
    if (TABLE_EXTENSIONS.has(extension)) {
        return 'tables';
    }
    if (FIELD_EXTENSIONS.has(extension)) {
        return 'fields';
    }
    return 'other';
}

/** Group artifacts into logs, tables, fields, and other files. */
export function groupArtifacts(files: readonly string[] | undefined): ArtifactGroup[] {
    const groups: ArtifactGroup[] = [
        { id: 'logs', label: 'Logs', files: [] },
        { id: 'tables', label: 'Tables', files: [] },
        { id: 'fields', label: 'Fields', files: [] },
        { id: 'other', label: 'Other', files: [] }
    ];
    const seen = new Set<string>();
    for (const file of files ?? []) {
        if (seen.has(file)) {
            continue;
        }
        seen.add(file);
        const group = groups.find((entry) => entry.id === artifactGroupId(file));
        group?.files.push(file);
    }
    return groups.filter((group) => group.files.length > 0);
}

/** One residual bar for the latest-residual chart. */
export interface ResidualBar {
    label: string;
    value: string;
    /** Bar length in the 0-1 range, scaled against the largest absolute residual. */
    ratio: number;
}

/** Build normalized bars from the latest residual per equation. */
export function residualBars(residuals: readonly FfnResidual[] | undefined): ResidualBar[] {
    const rows = residuals ?? [];
    const magnitude = rows.reduce((max, row) => (Number.isFinite(row.value) ? Math.max(max, Math.abs(row.value)) : max), 0);
    return rows.map((row) => ({
        label: row.label,
        value: Number.isFinite(row.value) ? row.value.toExponential(2) : '—',
        ratio: Number.isFinite(row.value) && magnitude > 0 ? Math.abs(row.value) / magnitude : 0
    }));
}

/** Session status of one solver run. */
export type OpenFOAMRunStatus = 'running' | 'succeeded' | 'failed' | 'cancelled';

/** One in-session run-history entry. */
export interface OpenFOAMRunHistoryEntry {
    id: string;
    status: OpenFOAMRunStatus;
    startedAt: string;
    finishedAt?: string;
    keff?: number;
    power?: number;
    logTail: string;
    artifacts: string[];
    error?: string;
}

/** Maximum run-history entries kept in the session. */
export const OPENFOAM_RUN_HISTORY_LIMIT = 12;

/** Prepend a run-history entry and cap the session list. */
export function appendRunHistory(
    history: readonly OpenFOAMRunHistoryEntry[],
    entry: OpenFOAMRunHistoryEntry,
    limit = OPENFOAM_RUN_HISTORY_LIMIT
): OpenFOAMRunHistoryEntry[] {
    return [entry, ...history.filter((row) => row.id !== entry.id)].slice(0, Math.max(1, limit));
}

/** Human-readable duration of a run, or `—` while it is still running. */
export function formatRunDuration(entry: OpenFOAMRunHistoryEntry): string {
    if (entry.finishedAt === undefined) {
        return 'running';
    }
    const start = Date.parse(entry.startedAt);
    const end = Date.parse(entry.finishedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) {
        return '—';
    }
    const seconds = (end - start) / 1000;
    return seconds < 60 ? `${seconds.toFixed(1)} s` : `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

/** Stable run-history row label. */
export function runHistoryLabel(index: number, entry: OpenFOAMRunHistoryEntry): string {
    if (entry.status === 'running') {
        return `Run ${index + 1} · running`;
    }
    if (entry.status === 'cancelled') {
        return `Run ${index + 1} · cancelled`;
    }
    return `Run ${index + 1} · ${formatKeff(entry.keff)} k-eff`;
}

/** Inputs for the browser-side results report. */
export interface ResultsReportInput {
    state: OpenFOAMCaseState;
    summary?: SummarizeFfnResultsResult;
    run?: RunFfnCaseResult;
    history?: readonly OpenFOAMRunHistoryEntry[];
    generatedAt?: string;
    /** Display label of the selected saved attempt, when one is active. */
    attempt?: string;
    /** Display label of the pinned reference, when it differs from the attempt. */
    reference?: string;
}

/** Basename of one artifact without exposing an absolute path. */
function artifactName(file: string): string {
    return file.replace(/\\/g, '/').split('/').pop() ?? file;
}

/**
 * Build a portable Markdown results report.
 *
 * The report contains the project name, template, solver, nuclear-data state,
 * metrics, residuals, and artifact basenames only; absolute paths never enter
 * the generated text.
 */
export function buildResultsReport(input: ResultsReportInput): string {
    const summary = input.summary;
    const run = input.run;
    const keff = summary?.keff ?? run?.keff;
    const power = summary?.power ?? run?.power;
    const residuals = summary?.residuals ?? [];
    const artifacts = summary?.artifacts ?? run?.artifacts ?? [];
    const lines: string[] = [
        `# ${input.state.metadata.name || 'OpenFOAM Studio case'} — results`,
        '',
        `- Generated: ${input.generatedAt ?? new Date().toISOString()}`,
        `- Template: ${input.state.templateId}`,
        `- Solver: ${input.state.solver}`,
        `- Nuclear-data state: ${input.state.nuclearData.stateName || '—'}`,
        `- Zones: ${input.state.nuclearData.zones.map((zone) => zone.name).join(', ') || '—'}`,
        ...(input.attempt === undefined ? [] : [`- Saved attempt: ${input.attempt}`]),
        ...(input.reference === undefined ? [] : [`- Pinned reference: ${input.reference}`]),
        '',
        '## Metrics',
        '',
        '| Metric | Value |',
        '| --- | --- |'
    ];
    if (input.state.solver === 'OFFBEAT') {
        lines.push(
            `| Fission gas released | ${formatFissionGasRelease(summary?.fissionGasReleasePercent ?? run?.fissionGasReleasePercent)} |`
        );
    } else {
        lines.push(`| Latest k-eff | ${formatKeff(keff)} |`, `| Reported power | ${formatPower(power)} |`);
    }
    if (input.history !== undefined && input.history.length > 0) {
        lines.push(`| Session runs | ${input.history.length} |`);
    }
    lines.push('', '## Residuals', '');
    if (residuals.length === 0) {
        lines.push('No residual lines were found in the solver log.', '');
    } else {
        lines.push('| Equation | Latest residual |', '| --- | --- |');
        for (const row of formatResidualRows(residuals)) {
            lines.push(`| ${row.label} | ${row.value} |`);
        }
        lines.push('');
    }
    lines.push('## Artifacts', '');
    if (artifacts.length === 0) {
        lines.push('No artifact files were found.', '');
    } else {
        for (const group of groupArtifacts(artifacts)) {
            lines.push(`### ${group.label}`, '');
            for (const file of group.files) {
                lines.push(`- ${artifactName(file)}`);
            }
            lines.push('');
        }
    }
    if (input.history !== undefined && input.history.length > 1) {
        lines.push('## Session run history', '', '| Run | Status | k-eff | Power | Duration |', '| --- | --- | --- | --- | --- |');
        input.history.forEach((entry, index) => {
            lines.push(
                `| ${index + 1} | ${entry.status} | ${formatKeff(entry.keff)} | ${formatPower(entry.power)} | ${formatRunDuration(entry)} |`
            );
        });
        lines.push('');
    }
    return `${lines.join('\n').trimEnd()}\n`;
}
