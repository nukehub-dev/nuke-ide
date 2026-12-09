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
 * Self-contained engineering report renderer.
 *
 * One checked payload produces both artifacts: human-readable HTML with inline
 * styles and inline SVG charts, and the matching machine-readable JSON. The
 * HTML has no scripts, no remote styles, no fonts, and no network requests. It
 * can be opened offline after the project, run store, and images are gone.
 *
 * Every string is escaped as HTML text. Operator-local absolute paths and
 * credentials are redacted before rendering or serializing, and evidence paths
 * must be portable relative references. Instruction-like log text stays data:
 * it is displayed as text and never becomes markup.
 *
 * Embedded images use a bounded size strategy: at most four images, at most
 * 1,500,000 base64 characters each, and 6,000,000 characters in total. The
 * committed fixture with one chart and one table measures about 15 KB of HTML
 * and 8 KB of JSON; charts are generated as SVG rather than rasterized.
 *
 * @module openfoam-studio/browser
 */

import { stableStringify } from '../../common/openfoam-benchmark';
import type {
    OpenFOAMEngineeringReportPayload,
    OpenFOAMReportChart,
    OpenFOAMReportGap,
    OpenFOAMReportImage,
    OpenFOAMReportTable
} from '../../common/openfoam-benchmark';
import { isPortableRelativePath } from '../../common/openfoam-benchmark';

/** Maximum number of embedded images in one report. */
export const OPENFOAM_REPORT_MAX_IMAGES = 4;

/** Maximum base64 characters per embedded image. */
export const OPENFOAM_REPORT_MAX_IMAGE_CHARS = 1_500_000;

/** Maximum base64 characters across all embedded images. */
export const OPENFOAM_REPORT_MAX_TOTAL_IMAGE_CHARS = 6_000_000;

/** A rendered engineering report. */
export interface OpenFOAMEngineeringReportArtifacts {
    html: string;
    json: string;
}

const credentialPattern = /\b(token|password|passwd|secret|api[_-]?key|authorization)\b(\s*[:=]\s*)([^\s,;]+)/gi;
const bearerPattern = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const remoteUrlPattern = /\b(?:ssh|https?):\/\/[^\s"'`<>]+/gi;
const windowsPathPattern = /(?:^|[\s([{"'=:])(?:[A-Za-z]:[\\/]|\\\\)[^\s"'`<>]+/g;
const absolutePathPattern = /(^|[\s([{"'=:])\/(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g;

/**
 * Redact credentials and operator-local absolute paths from portable text.
 *
 * Relative evidence paths such as `case/log.icoFoam` are preserved; absolute
 * POSIX paths, drive-letter paths, UNC paths, remote URLs, bearer tokens, and
 * `key=value` credential pairs are replaced with a fixed label.
 */
export function redactPortableText(value: string): string {
    return value
        .replace(bearerPattern, 'Bearer [redacted]')
        .replace(remoteUrlPattern, '[redacted remote target]')
        .replace(credentialPattern, (_match, name: string, separator: string) => name + separator + '[redacted]')
        .replace(windowsPathPattern, (_match, prefix: string) => prefix + '[operator path]')
        .replace(absolutePathPattern, (_match, prefix: string) => prefix + '[operator path]');
}

function escapeHtml(value: unknown): string {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function escapeAttribute(value: unknown): string {
    return escapeHtml(value);
}

function number(value: number | undefined, digits = 6): string {
    if (value === undefined || !Number.isFinite(value)) {
        return '—';
    }
    if (value === 0) {
        return '0';
    }
    if (Math.abs(value) < 1e-3 || Math.abs(value) >= 1e6) {
        return value.toExponential(4);
    }
    return Number(value.toPrecision(digits)).toString();
}

function percent(value: number | undefined): string {
    return value === undefined || !Number.isFinite(value) ? '—' : (value * 100).toFixed(4) + '%';
}

function list(items: readonly string[] | undefined, empty: string): string {
    if (!items || items.length === 0) {
        return '<p class="muted">' + escapeHtml(empty) + '</p>';
    }
    return '<ul>' + items.map((item) => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul>';
}

function section(id: string, title: string, body: string, description?: string): string {
    return (
        '<section id="' +
        escapeAttribute(id) +
        '"><h2>' +
        escapeHtml(title) +
        '</h2>' +
        (description === undefined ? '' : '<p class="muted">' + escapeHtml(description) + '</p>') +
        body +
        '</section>'
    );
}

function table(title: string, columns: readonly string[], rows: readonly (readonly string[])[], caption?: string): string {
    if (columns.length === 0) {
        return '';
    }
    const head = '<tr>' + columns.map((column) => '<th scope="col">' + escapeHtml(column) + '</th>').join('') + '</tr>';
    const body = rows
        .map((row) => '<tr>' + columns.map((_, index) => '<td>' + escapeHtml(row[index] ?? '') + '</td>').join('') + '</tr>')
        .join('');
    return (
        '<div class="table-wrap"><table><caption>' +
        escapeHtml(title) +
        (caption ? ' · ' + escapeHtml(caption) : '') +
        '</caption><thead>' +
        head +
        '</thead><tbody>' +
        (body || '<tr><td colspan="' + columns.length + '">No rows recorded.</td></tr>') +
        '</tbody></table></div>'
    );
}

function assessmentRows(payload: OpenFOAMEngineeringReportPayload): string {
    return table(
        'Completion, convergence, conservation, and field assessments',
        ['Assessment', 'Result', 'Criterion', 'Detail', 'Source', 'Window'],
        payload.assessments.map((assessment) => [
            assessment.label,
            assessment.state,
            assessment.criterion ?? '—',
            assessment.detail ?? '—',
            assessment.source ?? '—',
            assessment.window ? assessment.window.from + ' → ' + assessment.window.to : '—'
        ])
    );
}

function meshChecks(payload: OpenFOAMEngineeringReportPayload): string {
    const { mesh } = payload;
    const summary: string[] = [];
    if (mesh.cells !== undefined) {
        summary.push('<div><dt>Realized cells</dt><dd>' + escapeHtml(mesh.cells) + '</dd></div>');
    }
    if (mesh.regions && mesh.regions.length > 0) {
        summary.push('<div><dt>Regions</dt><dd>' + escapeHtml(mesh.regions.join(', ')) + '</dd></div>');
    }
    for (const [label, value] of [
        ['Maximum aspect ratio', mesh.maxAspectRatio],
        ['Maximum non-orthogonality', mesh.maxNonOrthogonality],
        ['Maximum skewness', mesh.maxSkewness]
    ] as const) {
        if (value !== undefined) {
            summary.push('<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(number(value)) + '</dd></div>');
        }
    }
    if (mesh.source) {
        summary.push('<div><dt>Source</dt><dd><code>' + escapeHtml(mesh.source) + '</code></dd></div>');
    }
    const checkTable = table(
        'Mesh quality checks',
        ['Check', 'Result', 'Criterion', 'Detail', 'Source'],
        mesh.checks.map((entry) => [entry.label, entry.state, entry.criterion ?? '—', entry.detail ?? '—', entry.source ?? '—'])
    );
    return (summary.length ? '<dl class="summary">' + summary.join('') + '</dl>' : '') + checkTable;
}

function chartSvg(chart: OpenFOAMReportChart): { svg: string; table: string } {
    const width = 720;
    const height = 340;
    const left = 72;
    const right = 24;
    const top = 28;
    const bottom = 64;
    const allPoints = chart.series.flatMap((series) =>
        series.points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    );
    if (allPoints.length === 0) {
        return { svg: '<p class="muted">The selected chart has no finite points.</p>', table: '' };
    }
    const xs = allPoints.map((point) => point.x);
    const ys = allPoints.map((point) => point.y);
    let xMin = Math.min(...xs);
    let xMax = Math.max(...xs);
    let yMin = Math.min(...ys);
    let yMax = Math.max(...ys);
    if (xMin === xMax) {
        xMin -= 1;
        xMax += 1;
    }
    if (yMin === yMax) {
        const padding = Math.abs(yMin) * 0.1 || 1;
        yMin -= padding;
        yMax += padding;
    }
    const px = (value: number): number => left + ((value - xMin) / (xMax - xMin)) * (width - left - right);
    const py = (value: number): number => top + ((yMax - value) / (yMax - yMin)) * (height - top - bottom);
    const ticks = (minimum: number, maximum: number): number[] =>
        Array.from({ length: 5 }, (_, index) => minimum + ((maximum - minimum) * index) / 4);
    const axis = [
        '<line x1="' + left + '" y1="' + top + '" x2="' + left + '" y2="' + (height - bottom) + '" stroke="currentColor" opacity="0.5"/>',
        '<line x1="' +
            left +
            '" y1="' +
            (height - bottom) +
            '" x2="' +
            (width - right) +
            '" y2="' +
            (height - bottom) +
            '" stroke="currentColor" opacity="0.5"/>'
    ];
    for (const tick of ticks(yMin, yMax)) {
        const y = py(tick);
        axis.push(
            '<line x1="' + (left - 5) + '" y1="' + y.toFixed(2) + '" x2="' + left + '" y2="' + y.toFixed(2) + '" stroke="currentColor"/>'
        );
        axis.push(
            '<text x="' +
                (left - 9) +
                '" y="' +
                (y + 4).toFixed(2) +
                '" text-anchor="end" class="axis">' +
                escapeHtml(number(tick, 4)) +
                '</text>'
        );
    }
    for (const tick of ticks(xMin, xMax)) {
        const x = px(tick);
        axis.push(
            '<line x1="' +
                x.toFixed(2) +
                '" y1="' +
                (height - bottom) +
                '" x2="' +
                x.toFixed(2) +
                '" y2="' +
                (height - bottom + 5) +
                '" stroke="currentColor"/>'
        );
        axis.push(
            '<text x="' +
                x.toFixed(2) +
                '" y="' +
                (height - bottom + 20) +
                '" text-anchor="middle" class="axis">' +
                escapeHtml(number(tick, 4)) +
                '</text>'
        );
    }
    const dashes = ['', '7 4', '2 4', '10 3 2 3'];
    const series = chart.series.map((entry, index) => {
        const points = entry.points
            .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
            .map((point) => px(point.x).toFixed(2) + ',' + py(point.y).toFixed(2))
            .join(' ');
        return (
            '<polyline class="series-' +
            index +
            '" points="' +
            points +
            '" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="' +
            dashes[index % dashes.length] +
            '"/>'
        );
    });
    const svg =
        '<figure class="chart"><svg role="img" aria-labelledby="chart-title" viewBox="0 0 ' +
        width +
        ' ' +
        height +
        '" preserveAspectRatio="xMidYMid meet">' +
        '<title id="chart-title">' +
        escapeHtml(chart.title) +
        '</title><desc>' +
        escapeHtml(chart.caption ?? chart.title + ' plotted over ' + chart.xLabel) +
        '</desc>' +
        axis.join('') +
        series.join('') +
        '<text x="' +
        (left + (width - left - right) / 2).toFixed(2) +
        '" y="' +
        (height - 12) +
        '" text-anchor="middle" class="axis">' +
        escapeHtml(chart.xLabel) +
        '</text>' +
        '<text x="16" y="' +
        (top + (height - top - bottom) / 2).toFixed(2) +
        '" text-anchor="middle" transform="rotate(-90 16 ' +
        (top + (height - top - bottom) / 2).toFixed(2) +
        ')" class="axis">' +
        escapeHtml(chart.yLabel) +
        '</text>' +
        '</svg>' +
        (chart.caption ? '<figcaption>' + escapeHtml(chart.caption) + '</figcaption>' : '') +
        '</figure>';
    let dataTable = '';
    if (chart.includeTable !== false) {
        const max = Math.max(...chart.series.map((entry) => entry.points.length));
        const rows = Array.from({ length: max }, (_, index) => {
            const x = chart.series.map((entry) => entry.points[index]?.x).find((value) => value !== undefined);
            return [number(x), ...chart.series.map((entry) => number(entry.points[index]?.y))];
        });
        dataTable = table(
            chart.title + ' data',
            ['x', ...chart.series.map((entry) => entry.name + (entry.unit ? ' (' + entry.unit + ')' : ''))],
            rows,
            'Accessible data behind the chart'
        );
    }
    return { svg, table: dataTable };
}

function images(imagesToRender: readonly OpenFOAMReportImage[]): string {
    if (imagesToRender.length === 0) {
        return '';
    }
    return (
        '<div class="images">' +
        imagesToRender
            .map(
                (image) =>
                    '<figure><img alt="' +
                    escapeAttribute(image.caption ?? image.name) +
                    '" src="data:' +
                    escapeAttribute(image.mediaType) +
                    ';base64,' +
                    image.dataBase64 +
                    '"/>' +
                    (image.caption ? '<figcaption>' + escapeHtml(image.caption) + '</figcaption>' : '') +
                    '</figure>'
            )
            .join('') +
        '</div>'
    );
}

function benchmarkSection(payload: OpenFOAMEngineeringReportPayload): string {
    const benchmark = payload.benchmark;
    if (!benchmark) {
        return section(
            'benchmark',
            'Benchmark',
            '<p class="muted">No benchmark evidence was selected for this export.</p>',
            'The report names this gap below when a reference comparison was expected.'
        );
    }
    const summary = [
        ['Verdict', benchmark.verdict],
        ['Evidence class', benchmark.evidenceLabel],
        ['Reference method', benchmark.referenceMethod],
        ['Exact write', benchmark.write ? benchmark.write.id + ' (' + number(benchmark.write.value) + ' s)' : '—'],
        ['Steady window', benchmark.window ? number(benchmark.window.from) + '–' + number(benchmark.window.to) + ' s' : '—'],
        ['Sampling', benchmark.sampling ?? '—']
    ] as const;
    const rows = benchmark.rows.map((row) => [
        row.label,
        row.unit,
        number(row.reference),
        number(row.measured),
        number(row.absoluteError),
        row.relativeError === undefined ? '—' : percent(row.relativeError),
        row.verdict
    ]);
    return section(
        'benchmark',
        'Benchmark: ' + benchmark.title,
        '<p><span class="badge ' +
            (benchmark.verdict === 'passed' ? 'ok' : benchmark.verdict === 'failed' ? 'error' : 'muted') +
            '">' +
            escapeHtml(benchmark.verdict) +
            '</span></p>' +
            '<dl class="summary">' +
            summary.map(([label, value]) => '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(value) + '</dd></div>').join('') +
            '</dl>' +
            (benchmark.referenceProvenance ? '<p class="muted">' + escapeHtml(benchmark.referenceProvenance) + '</p>' : '') +
            (benchmark.provenance ? '<p class="muted">Measured from ' + escapeHtml(benchmark.provenance) + '.</p>' : '') +
            table(
                'Reference versus measured values',
                ['Comparison', 'Unit', 'Reference', 'Measured', 'Absolute error', 'Relative error', 'Result'],
                rows
            ) +
            '<h3>Assumptions</h3>' +
            list(benchmark.assumptions, 'No assumptions recorded.') +
            '<h3>Limitations</h3>' +
            list(benchmark.limitations, 'No limitations recorded.')
    );
}

function summaryGrid(entries: readonly (readonly [string, string])[]): string {
    return (
        '<dl class="summary">' +
        entries.map(([label, value]) => '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(value) + '</dd></div>').join('') +
        '</dl>'
    );
}

function thermalBenchmarkSection(payload: OpenFOAMEngineeringReportPayload): string {
    const benchmark = payload.thermalBenchmark;
    if (!benchmark) {
        return '';
    }
    const values = benchmark.referenceValues;
    const summary: (readonly [string, string])[] = [
        ['Verdict', benchmark.verdict],
        ['Evidence class', benchmark.evidenceLabel],
        ['Reference method', benchmark.referenceMethod],
        [
            'Exact write',
            benchmark.write ? benchmark.write.id + ' (' + number(benchmark.write.value) + ' ' + benchmark.write.unit + ')' : '—'
        ],
        [
            'Steady window',
            benchmark.window ? number(benchmark.window.from) + '–' + number(benchmark.window.to) + ' ' + benchmark.window.unit : '—'
        ],
        ['Sampling', benchmark.sampling ?? '—'],
        ['Driving difference', values ? number(values.drivingDifference) + ' K' : '—'],
        ['Total resistance', values ? number(values.totalResistance) + ' ' + values.unit.resistance : '—'],
        ['Heat flux density', values ? number(values.fluxDensity) + ' ' + values.unit.fluxDensity : '—'],
        ['Interface temperature', values ? number(values.interfaceTemperature) + ' ' + values.unit.temperature : '—'],
        ['Heat rate', values ? number(values.heatRate) + ' ' + values.unit.heatRate : '—']
    ];
    const rows = benchmark.rows.map((row) => [
        row.label,
        row.region ?? '—',
        row.unit,
        number(row.reference),
        number(row.measured),
        number(row.absoluteError),
        row.relativeError === undefined ? '—' : percent(row.relativeError),
        '|' + number(row.tolerance.absolute) + '| or ' + percent(row.tolerance.relative),
        row.source ?? '—',
        row.verdict
    ]);
    return section(
        'thermal-benchmark',
        'Thermal benchmark: ' + benchmark.title,
        '<p><span class="badge ' +
            (benchmark.verdict === 'passed' ? 'ok' : benchmark.verdict === 'failed' ? 'error' : 'muted') +
            '">' +
            escapeHtml(benchmark.verdict) +
            '</span></p>' +
            summaryGrid(summary) +
            (benchmark.referenceProvenance ? '<p class="muted">' + escapeHtml(benchmark.referenceProvenance) + '</p>' : '') +
            (benchmark.provenance ? '<p class="muted">Measured from ' + escapeHtml(benchmark.provenance) + '.</p>' : '') +
            table(
                'Thermal reference versus measured values',
                [
                    'Comparison',
                    'Region',
                    'Unit',
                    'Reference',
                    'Measured',
                    'Absolute error',
                    'Relative error',
                    'Tolerance',
                    'Source',
                    'Result'
                ],
                rows
            ) +
            (benchmark.checks && benchmark.checks.length > 0
                ? table(
                      'Thermal benchmark checks',
                      ['Check', 'Result', 'Detail'],
                      benchmark.checks.map((check) => [check.label, check.state, check.detail])
                  )
                : '') +
            '<h3>Reference equations</h3>' +
            list(
                benchmark.equations.map((entry) => entry.label + ': ' + entry.equation),
                'No equations recorded.'
            ) +
            '<h3>Assumptions</h3>' +
            list(benchmark.assumptions, 'No assumptions recorded.') +
            '<h3>Limitations</h3>' +
            list(benchmark.limitations, 'No limitations recorded.')
    );
}

function thermalEnergyBudgetSection(payload: OpenFOAMEngineeringReportPayload): string {
    const budget = payload.thermalEnergyBudget;
    if (!budget) {
        return '';
    }
    const scope = budget.scope.kind === 'region' ? 'Region ' + (budget.scope.region ?? '—') : 'Whole case';
    const interval = budget.interval.from.id + ' → ' + budget.interval.to.id + ' (' + number(budget.interval.durationS) + ' s)';
    const cadence = (budget.cadence.maxStepS === undefined ? '—' : number(budget.cadence.maxStepS) + ' s') + ' · ' + budget.cadence.basis;
    const coverage =
        budget.coverage.state +
        ' · ' +
        budget.coverage.sampleCount +
        ' samples · ' +
        (budget.coverage.largestSpacingS === undefined ? '—' : number(budget.coverage.largestSpacingS) + ' s largest spacing') +
        ' · ' +
        number(budget.coverage.coveredFraction * 100) +
        '% covered';
    const boundary = budget.totals.boundaryJ;
    const source = budget.totals.sourceJ;
    const storage = budget.totals.storageJ;
    const residual = budget.totals.residualJ;
    const summary: (readonly [string, string])[] = [
        ['Method', budget.method],
        ['Scope', scope],
        ['Interval', interval],
        ['Cadence', cadence],
        ['Coverage', coverage],
        ['Boundary energy', boundary.state === 'available' ? number(boundary.valueJ) + ' J' : 'Unavailable'],
        ['Source energy', source.state === 'available' ? number(source.valueJ) + ' J' : 'Unavailable'],
        ['Storage change', storage.state === 'available' ? number(storage.deltaUJ) + ' J' : 'Unavailable'],
        [
            'Residual',
            residual.state === 'available'
                ? number(residual.valueJ) + ' J (' + residual.verdict + ')'
                : 'Unavailable (' + residual.verdict + ')'
        ],
        ['Tolerance', residual.toleranceJ === undefined ? '—' : number(residual.toleranceJ) + ' J'],
        [
            'Interface pairs',
            budget.interfaceChecks.length === 0 ? '—' : budget.interfaceChecks.map((check) => check.pairId + ': ' + check.state).join('; ')
        ]
    ];
    const terms = budget.terms.map((term) => [
        term.label,
        term.state,
        term.valueJ === undefined ? '—' : number(term.valueJ) + ' ' + term.unit,
        term.region ?? '—',
        term.patch ?? '—',
        term.counted ? 'Counted' : 'Context',
        term.sampleCount.toString(),
        term.method,
        term.signConvention,
        term.source
    ]);
    const gaps =
        budget.gaps.length === 0
            ? ''
            : '<h3>Unavailable gaps</h3><ul class="gaps">' +
              budget.gaps
                  .map(
                      (gap) =>
                          '<li><strong>' +
                          escapeHtml(gap.label) +
                          '</strong>: ' +
                          escapeHtml(gap.detail) +
                          (gap.blocksResidual ? ' (blocks the residual)' : '') +
                          '</li>'
                  )
                  .join('') +
              '</ul>';
    return section(
        'thermal-energy-budget',
        'Integrated energy budget',
        '<p class="muted">' +
            escapeHtml(
                'Every counted boundary and source history is integrated over the same interval with the composite trapezoidal rule. Values are joules; the residual is Σ(E_boundary + E_source) − (U_end − U_start).'
            ) +
            '</p>' +
            summaryGrid(summary) +
            '<p class="muted">' +
            escapeHtml(residual.detail) +
            '</p>' +
            table(
                'Integrated energy terms',
                ['Term', 'State', 'Signed energy', 'Region', 'Patch', 'Counting', 'Samples', 'Method', 'Sign convention', 'Source'],
                terms
            ) +
            gaps
    );
}

function thermalBudgetSection(payload: OpenFOAMEngineeringReportPayload): string {
    const budget = payload.thermalBudget;
    if (!budget) {
        return '';
    }
    const scope = budget.scope.kind === 'region' ? 'Region ' + (budget.scope.region ?? '—') : 'Whole case';
    const window =
        budget.evaluation.mode === 'window' && budget.evaluation.from && budget.evaluation.to
            ? budget.evaluation.from.id + ' → ' + budget.evaluation.to.id
            : (budget.evaluation.write?.id ?? '—');
    const terms = budget.terms.map((term) => [
        term.label,
        term.state,
        term.value === undefined ? '—' : number(term.value) + ' ' + term.unit,
        term.region ?? '—',
        term.patch ?? '—',
        term.counted ? 'Counted' : 'Context',
        term.signConvention,
        term.write?.id ?? (term.window ? term.window.from.id + ' → ' + term.window.to.id : '—'),
        term.source
    ]);
    const totals = budget.totals;
    const residual = totals.residualW;
    const summary: (readonly [string, string])[] = [
        ['Scope', scope],
        ['Evaluation', budget.evaluation.label],
        ['Mode', budget.evaluation.mode === 'window' ? 'Time-window balance' : 'Instantaneous read'],
        ['Window or write', window],
        [
            'Contributions',
            totals.contributionsW.state === 'available'
                ? number(totals.contributionsW.valueW) + ' W'
                : 'Incomplete (' + number(totals.contributionsW.partialValueW) + ' W counted)'
        ],
        [
            'Storage release rate',
            totals.storageW ? (totals.storageW.state === 'available' ? number(totals.storageW.valueW) + ' W' : 'Unavailable') : '—'
        ],
        ['Residual', residual.state === 'available' ? number(residual.valueW) + ' W' : 'Incomplete'],
        ['Tolerance', residual.toleranceW === undefined ? '—' : number(residual.toleranceW) + ' W'],
        ['Reference contribution', residual.referenceW === undefined ? '—' : number(residual.referenceW) + ' W'],
        ['Result', residual.verdict]
    ];
    const inventory = totals.inventoryJ;
    return section(
        'thermal-budget',
        'Heat budget',
        '<p><span class="badge ' +
            (residual.verdict === 'passed' ? 'ok' : residual.verdict === 'failed' ? 'error' : 'muted') +
            '">' +
            escapeHtml(residual.verdict) +
            '</span></p>' +
            summaryGrid(summary) +
            '<p class="muted">' +
            escapeHtml(residual.detail) +
            '</p>' +
            (inventory && inventory.state === 'available'
                ? '<p class="muted">Inventory ' +
                  number(inventory.fromJ) +
                  ' J → ' +
                  number(inventory.toJ) +
                  ' J; ΔU = ' +
                  number(inventory.deltaJ) +
                  ' J (' +
                  escapeHtml(inventory.method ?? 'identified integration method') +
                  ').</p>'
                : '') +
            table(
                'Heat-budget terms',
                ['Term', 'State', 'Signed value', 'Region', 'Patch', 'Counting', 'Sign convention', 'Write or window', 'Source'],
                terms
            ) +
            (budget.gaps.length > 0
                ? '<h3>Unavailable gaps</h3><ul class="gaps">' +
                  budget.gaps
                      .map(
                          (gap) =>
                              '<li><strong>' +
                              escapeHtml(gap.label) +
                              '</strong> <code>' +
                              escapeHtml(gap.id) +
                              '</code><br/>' +
                              escapeHtml(gap.detail) +
                              '</li>'
                      )
                      .join('') +
                  '</ul>'
                : '')
    );
}

function convergenceSection(payload: OpenFOAMEngineeringReportPayload): string {
    const study = payload.meshConvergence;
    if (!study) {
        return section('convergence', 'Mesh convergence', '<p class="muted">No mesh-convergence study was selected for this export.</p>');
    }
    const summary = [
        ['Quantity', study.quantity],
        ['Exact write', study.writeId],
        ['Classification', study.classification],
        ['Safety factor', number(study.safetyFactor)],
        ['Observed order', number(study.observedOrder)],
        ['Extrapolated value', number(study.extrapolatedValue) + (study.unit ? ' ' + study.unit : '')],
        ['Fine-grid GCI', percent(study.gciFine)],
        ['Asymptotic ratio', number(study.asymptoticRatio)],
        ['Asymptotic range', study.asymptoticInRange === undefined ? '—' : study.asymptoticInRange ? 'Yes' : 'No']
    ];
    if (study.ratios) {
        summary.push(['Refinement ratios', number(study.ratios.fineMedium) + ' / ' + number(study.ratios.mediumCoarse)]);
    }
    return section(
        'convergence',
        'Mesh convergence (GCI)',
        '<p class="muted">Three-grid Richardson extrapolation with the standard 1.25 safety factor. GCI is relative to the fine value.</p>' +
            (study.reason ? '<p class="notice">' + escapeHtml(study.reason) + '</p>' : '') +
            '<dl class="summary">' +
            summary.map(([label, value]) => '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(value) + '</dd></div>').join('') +
            '</dl>' +
            table(
                'Realized levels',
                ['Level', 'Cells', 'Size', 'Value'],
                study.levels.map((level) => [
                    level.label,
                    String(level.cells),
                    number(level.size) + (level.sizeUnit ? ' ' + level.sizeUnit : ''),
                    number(level.value) + (level.unit ? ' ' + level.unit : '')
                ])
            )
    );
}

function evidenceSection(payload: OpenFOAMEngineeringReportPayload): string {
    const references = payload.evidence ?? [];
    if (references.length === 0) {
        return section('evidence', 'Evidence references', '<p class="muted">No relative evidence references were recorded.</p>');
    }
    return section(
        'evidence',
        'Evidence references',
        table(
            'Relative references',
            ['Path', 'Role'],
            references.map((reference) => [reference.path, reference.role]),
            'Paths are relative to the owning attempt or sweep'
        )
    );
}

function logsSection(payload: OpenFOAMEngineeringReportPayload): string {
    if (!payload.logExcerpts || payload.logExcerpts.length === 0) {
        return section('logs', 'Log excerpts', '<p class="muted">No log excerpt was selected.</p>');
    }
    return section(
        'logs',
        'Log excerpts',
        payload.logExcerpts
            .map(
                (excerpt) =>
                    '<h3><code>' +
                    escapeHtml(excerpt.source) +
                    (excerpt.firstLine ? ':' + excerpt.firstLine : '') +
                    '</code></h3><pre>' +
                    escapeHtml(excerpt.lines.join('\n')) +
                    '</pre>'
            )
            .join('')
    );
}

function gapsSection(gaps: readonly OpenFOAMReportGap[]): string {
    if (gaps.length === 0) {
        return section('gaps', 'Named gaps', '<p class="muted">All selected evidence was available at export.</p>');
    }
    return section(
        'gaps',
        'Named gaps',
        '<ul class="gaps">' +
            gaps
                .map(
                    (gap) =>
                        '<li><strong>' +
                        escapeHtml(gap.label) +
                        '</strong> <code>' +
                        escapeHtml(gap.id) +
                        '</code><br/>' +
                        escapeHtml(gap.detail) +
                        '</li>'
                )
                .join('') +
            '</ul>',
        'These artifacts or checks were expected but unavailable at export.'
    );
}

const reportStyles = `
:root { color-scheme: light dark; --bg: #ffffff; --fg: #1c2024; --muted: #5b6570; --line: #d5dbe1; --panel: #f6f8fa; --accent: #2867a8; --ok: #176b3a; --warn: #8a5a00; --err: #a32626; }
@media (prefers-color-scheme: dark) { :root { --bg: #161a1f; --fg: #e5e9ee; --muted: #a8b3bf; --line: #38414b; --panel: #1e242b; --accent: #7cb3e8; --ok: #6fd39b; --warn: #e2b458; --err: #f08a8a; } }
* { box-sizing: border-box; }
html { background: var(--bg); color: var(--fg); }
body { margin: 0 auto; max-width: 1080px; padding: 32px 24px 64px; font: 15px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
h1 { margin: 0 0 4px; font-size: 28px; line-height: 1.2; }
h2 { margin: 32px 0 10px; padding-bottom: 6px; border-bottom: 1px solid var(--line); font-size: 20px; }
h3 { margin: 20px 0 8px; font-size: 16px; }
p { margin: 8px 0; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
pre { padding: 12px; overflow: auto; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; white-space: pre-wrap; word-break: break-word; }
.muted { color: var(--muted); }
.notice { padding: 8px 12px; border-left: 3px solid var(--warn); background: var(--panel); }
.meta { display: flex; flex-wrap: wrap; gap: 6px 20px; margin: 12px 0 0; color: var(--muted); }
.summary { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px 20px; margin: 12px 0; }
.summary div { padding: 8px 10px; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; }
.summary dt { font-size: 12px; text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted); }
.summary dd { margin: 2px 0 0; overflow-wrap: anywhere; }
.table-wrap { overflow-x: auto; margin: 12px 0; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
caption { padding: 6px 0; text-align: left; font-weight: 600; }
th, td { padding: 7px 9px; border: 1px solid var(--line); text-align: left; vertical-align: top; overflow-wrap: anywhere; }
thead th { background: var(--panel); }
tbody tr:nth-child(even) { background: color-mix(in srgb, var(--panel) 60%, transparent); }
.badge { display: inline-block; padding: 1px 8px; border: 1px solid var(--line); border-radius: 999px; font-size: 12px; font-weight: 600; text-transform: capitalize; }
.badge.ok { color: var(--ok); border-color: var(--ok); }
.badge.error { color: var(--err); border-color: var(--err); }
.badge.muted { color: var(--muted); }
.gaps li { margin: 8px 0; }
.chart { margin: 16px 0; }
.chart svg { width: 100%; height: auto; color: var(--accent); }
.chart .axis { fill: var(--muted); stroke: none; font-size: 12px; }
.chart figcaption { color: var(--muted); font-size: 13px; }
.series-0 { color: var(--accent); } .series-1 { color: var(--warn); } .series-2 { color: var(--ok); } .series-3 { color: var(--err); }
.legend { display: flex; flex-wrap: wrap; gap: 12px; margin: 4px 0 8px; padding: 0; list-style: none; font-size: 13px; }
.legend li { display: flex; gap: 6px; align-items: center; }
.swatch { width: 18px; height: 0; border-top: 3px solid currentColor; }
.images { display: grid; gap: 16px; margin: 12px 0; }
.images img { max-width: 100%; height: auto; border: 1px solid var(--line); }
.images figcaption { color: var(--muted); font-size: 13px; }
footer { margin-top: 40px; padding-top: 12px; border-top: 1px solid var(--line); color: var(--muted); font-size: 13px; }
@media print { body { max-width: none; padding: 0; } h2 { break-after: avoid; } table, figure { break-inside: avoid; } }
`;

function renderHtml(payload: OpenFOAMEngineeringReportPayload, gaps: readonly OpenFOAMReportGap[]): string {
    const chart = payload.chart ? chartSvg(payload.chart) : undefined;
    const legend = payload.chart
        ? '<ul class="legend">' +
          payload.chart.series
              .map(
                  (series, index) =>
                      '<li><span class="swatch series-' +
                      index +
                      '"></span>' +
                      escapeHtml(series.name) +
                      (series.unit ? ' (' + escapeHtml(series.unit) + ')' : '') +
                      '</li>'
              )
              .join('') +
          '</ul>'
        : '';
    const chartSection = payload.chart ? section('chart', 'Selected chart', legend + (chart?.svg ?? '') + (chart?.table ?? '')) : '';
    const tables = (payload.tables ?? [])
        .map((entry: OpenFOAMReportTable) =>
            section(
                'table-' +
                    entry.title
                        .replace(/[^A-Za-z0-9_-]+/g, '-')
                        .slice(0, 40)
                        .toLowerCase(),
                entry.title,
                table(entry.title, entry.columns, entry.rows, entry.caption)
            )
        )
        .join('');
    const measurements =
        payload.measurements && payload.measurements.length > 0
            ? section(
                  'measurements',
                  'Measurements',
                  table(
                      'Measured values',
                      ['Quantity', 'Value', 'Unit', 'Method', 'Source', 'Note'],
                      payload.measurements.map((measurement) => [
                          measurement.label,
                          number(measurement.value, 8),
                          measurement.unit,
                          measurement.method ?? '—',
                          measurement.source ?? '—',
                          measurement.note ?? '—'
                      ])
                  )
              )
            : '';
    const runtimeToolchain =
        payload.runtime.toolchainState === 'applied'
            ? `${payload.runtime.toolchainProvenance ?? 'applied'}${payload.runtime.toolchainId ? ` · ${payload.runtime.toolchainId}` : ''}`
            : (payload.runtime.toolchainState ?? '—');
    const runtime = [
        ['Solver', payload.runtime.solver ?? '—'],
        ['Execution', payload.runtime.executionMode ?? '—'],
        ['OpenFOAM', payload.runtime.openfoamVersion ?? '—'],
        ['Distribution', payload.runtime.solverDistribution ?? '—'],
        ['foamForNuclear', payload.runtime.ffnVersion ?? '—'],
        ['Python', payload.runtime.pythonVersion ?? '—'],
        ['Processes', payload.runtime.processes === undefined ? '—' : String(payload.runtime.processes)],
        ['Platform', payload.runtime.platform ?? '—'],
        ['Toolchain', runtimeToolchain],
        ['Runtime source', payload.runtime.runtimeSource ?? '—'],
        [
            'Unavailable runtime values',
            payload.runtime.unavailable === undefined || payload.runtime.unavailable.length === 0
                ? '—'
                : payload.runtime.unavailable.join(', ')
        ]
    ];
    const writes = payload.writes.length
        ? '<p>Exact writes: ' +
          payload.writes
              .map(
                  (write) =>
                      '<code>' + escapeHtml(write.id) + '</code> (' + escapeHtml(number(write.value)) + ' ' + escapeHtml(write.unit) + ')'
              )
              .join(', ') +
          '.</p>'
        : '<p class="muted">No exact write was recorded.</p>';
    const evidence = evidenceSection(payload);
    return (
        '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8"/>\n<meta name="viewport" content="width=device-width, initial-scale=1"/>\n<title>' +
        escapeHtml(payload.title) +
        '</title>\n<style>' +
        reportStyles +
        '</style>\n</head>\n<body>\n<header>\n<h1>' +
        escapeHtml(payload.title) +
        '</h1>\n<p class="meta"><span>Exported ' +
        escapeHtml(payload.exportedAt) +
        '</span><span>OpenFOAM Studio engineering report</span><span>Schema ' +
        escapeHtml(payload.version) +
        '</span></p>\n</header>\n' +
        section(
            'case',
            'Reviewed case',
            '<dl class="summary"><div><dt>Project</dt><dd>' +
                escapeHtml(payload.case.name) +
                '</dd></div>' +
                (payload.case.kind ? '<div><dt>Kind</dt><dd>' + escapeHtml(payload.case.kind) + '</dd></div>' : '') +
                (payload.case.solver ? '<div><dt>Solver</dt><dd>' + escapeHtml(payload.case.solver) + '</dd></div>' : '') +
                (payload.case.regions !== undefined ? '<div><dt>Regions</dt><dd>' + escapeHtml(payload.case.regions) + '</dd></div>' : '') +
                '</dl>' +
                (payload.case.description ? '<p>' + escapeHtml(payload.case.description) + '</p>' : '') +
                writes
        ) +
        section(
            'runtime',
            'Solver and runtime',
            '<dl class="summary">' +
                runtime
                    .map(([label, value]) => '<div><dt>' + escapeHtml(label) + '</dt><dd>' + escapeHtml(value) + '</dd></div>')
                    .join('') +
                '</dl>'
        ) +
        section('assessments', 'Outcome assessments', assessmentRows(payload)) +
        section('mesh', 'Mesh checks', meshChecks(payload)) +
        section(
            'methods',
            'Reference and measurement methods',
            payload.methods.length
                ? table(
                      'Methods',
                      ['Method', 'Detail', 'Source'],
                      payload.methods.map((method) => [method.label, method.detail, method.source ?? '—'])
                  )
                : '<p class="muted">No method description was recorded.</p>'
        ) +
        measurements +
        benchmarkSection(payload) +
        thermalBenchmarkSection(payload) +
        thermalBudgetSection(payload) +
        thermalEnergyBudgetSection(payload) +
        convergenceSection(payload) +
        chartSection +
        tables +
        section('images', 'Viewer images', images(payload.images ?? [])) +
        evidence +
        logsSection(payload) +
        gapsSection(gaps) +
        section('limitations', 'Scope and limitations', list(payload.limitations, 'No additional limitations were recorded.')) +
        '<footer>Self-contained report generated from one checked evidence payload. No scripts, remote assets, credentials, or operator-local absolute paths are included. Opening this file requires no network access.</footer>\n</body>\n</html>\n'
    );
}

function dedupeGaps(gaps: readonly OpenFOAMReportGap[]): OpenFOAMReportGap[] {
    const seen = new Set<string>();
    const result: OpenFOAMReportGap[] = [];
    for (const gap of gaps) {
        if (!seen.has(gap.id)) {
            seen.add(gap.id);
            result.push(gap);
        }
    }
    return result;
}

function sanitizeImages(imagesToCheck: readonly OpenFOAMReportImage[] | undefined, gaps: OpenFOAMReportGap[]): OpenFOAMReportImage[] {
    if (!imagesToCheck || imagesToCheck.length === 0) {
        return [];
    }
    const accepted: OpenFOAMReportImage[] = [];
    let total = 0;
    for (const [index, image] of imagesToCheck.entries()) {
        const label = typeof image?.name === 'string' && image.name.length > 0 ? image.name : 'image ' + (index + 1);
        const validType = image?.mediaType === 'image/png' || image?.mediaType === 'image/jpeg' || image?.mediaType === 'image/svg+xml';
        const validData =
            typeof image?.dataBase64 === 'string' &&
            image.dataBase64.length > 0 &&
            /^[A-Za-z0-9+/]+={0,2}$/.test(image.dataBase64) &&
            image.dataBase64.length % 4 === 0;
        if (accepted.length >= OPENFOAM_REPORT_MAX_IMAGES) {
            gaps.push({ id: 'image-limit', label: 'Viewer image omitted', detail: label + ' exceeded the report image limit.' });
            continue;
        }
        if (!validType || !validData) {
            gaps.push({
                id: 'image-invalid-' + index,
                label: 'Viewer image unavailable',
                detail: label + ' is not a bounded base64 PNG, JPEG, or SVG image.'
            });
            continue;
        }
        if (
            image.dataBase64.length > OPENFOAM_REPORT_MAX_IMAGE_CHARS ||
            total + image.dataBase64.length > OPENFOAM_REPORT_MAX_TOTAL_IMAGE_CHARS
        ) {
            gaps.push({
                id: 'image-size-' + index,
                label: 'Viewer image omitted',
                detail: label + ' exceeded the embedded image size strategy.'
            });
            continue;
        }
        total += image.dataBase64.length;
        accepted.push({
            name: redactPortableText(label),
            mediaType: image.mediaType,
            dataBase64: image.dataBase64,
            ...(image.caption === undefined ? {} : { caption: redactPortableText(image.caption) })
        });
    }
    return accepted;
}

function walkStrings(value: unknown, key?: string): unknown {
    if (typeof value === 'string') {
        return key === 'dataBase64' ? value : redactPortableText(value);
    }
    if (Array.isArray(value)) {
        return value.map((entry) => walkStrings(entry));
    }
    if (value !== null && typeof value === 'object') {
        const result: Record<string, unknown> = {};
        for (const [name, entry] of Object.entries(value as Record<string, unknown>)) {
            if (entry !== undefined) {
                result[name] = walkStrings(entry, name);
            }
        }
        return result;
    }
    return value;
}

/**
 * Build both report artifacts from one checked payload.
 *
 * The JSON is stable: object keys are sorted recursively, so re-exporting the
 * same payload yields byte-identical machine-readable evidence. The HTML uses
 * the same sanitized payload plus named gaps.
 */
export function buildEngineeringReport(payload: OpenFOAMEngineeringReportPayload): OpenFOAMEngineeringReportArtifacts {
    const gaps: OpenFOAMReportGap[] = [...(payload.gaps ?? [])];
    if (!Number.isFinite(Date.parse(payload.exportedAt))) {
        gaps.push({
            id: 'exported-at',
            label: 'Export time unavailable',
            detail: 'The payload did not carry a valid ISO export timestamp.'
        });
    }
    const clean = walkStrings(JSON.parse(JSON.stringify(payload))) as OpenFOAMEngineeringReportPayload;
    clean.evidence = (payload.evidence ?? []).filter((reference) => isPortableRelativePath(reference.path));
    for (const [index, reference] of (payload.evidence ?? []).entries()) {
        if (!isPortableRelativePath(reference.path)) {
            gaps.push({
                id: 'evidence-not-portable-' + index,
                label: 'Evidence reference omitted',
                detail: 'A reference with an absolute or non-portable path was removed from the portable export.'
            });
        }
    }
    clean.images = sanitizeImages(payload.images, gaps);
    clean.logExcerpts = (clean.logExcerpts ?? [])
        .filter((excerpt) => isPortableRelativePath(excerpt.source))
        .map((excerpt) => ({ ...excerpt, lines: excerpt.lines.slice(0, 400) }));
    if (
        payload.chart &&
        payload.chart.series.every((series) => series.points.every((point) => !Number.isFinite(point.x) || !Number.isFinite(point.y)))
    ) {
        gaps.push({ id: 'chart-empty', label: 'Selected chart unavailable', detail: 'The chart had no finite points at export.' });
    }
    clean.gaps = dedupeGaps(gaps);
    const json = stableStringify(clean) + '\n';
    const html = renderHtml(clean, clean.gaps);
    return { html, json };
}
