# Accessibility

FESTIM Studio is usable from the keyboard and with a screen reader. This page covers the interaction contract, theme behavior, and the limits that remain upstream of the extension.

## Keyboard

- The dashboard tab bar is a WAI-ARIA tablist. Left/Right move to the previous or next tab (wrapping at the ends), Home/End jump to the first or last tab, and Enter/Space keep the focused tab selected.
- Focus stays on the tab; selecting a tab never dumps focus into the panel. Tab moves into the active panel in visual order.
- Every icon-only action has an accessible name, including Save, Open, New, Rename, coverage Fix, artifact chips, and dialog close buttons.
- Finding Fix/Previous/Next moves focus to the first editable control in the owning card. Results Save & Run opens Review & Run only when local schema errors need a decision.
- Dialogs trap Tab and Shift+Tab, close on Escape, and return focus to the control that opened them. Finding navigation deliberately takes focus to the target control instead.

## Focus and dialogs

- FESTIM-owned controls draw a 2px focus ring from the active theme's `focusBorder`; the ring never changes layout.
- New Project, Review & Run, restart, scalar sweep, OpenMC handoff, AI insight, and the AI change-review confirmation use a labelled modal dialog with `aria-modal`.
- Focus is not moved on async updates. Environment checks, validation completion, run phase, queue state, and progress are announced with `role="status"`; failures use `role="alert"`.

## Screen readers

- Tabs use `role="tablist"`, `role="tab"`, and a single `role="tabpanel"` with `aria-selected`, `aria-controls`, `aria-labelledby`, and roving `tabIndex`.
- Tab names include the finding count, for example "Materials, 1 error".
- Status chips pair an icon with text, never colour alone. Validation, environment, run, queue, and handoff messages are live regions.
- NukeSelect exposes a named combobox with listbox options and an active descendant for the highlighted row.

## Themes and motion

- Light and dark NukeIDE themes pass the axe colour-contrast rule for FESTIM-owned status, badge, warning, disabled, and muted text. FESTIM blends its muted and status text toward `foreground` so the theme's low-contrast muted token stays readable.
- `prefers-reduced-motion: reduce` disables status pulses, spinners, slide-ins, and progress sweeps; the indeterminate progress bar becomes a static fill.
- Wrapping tabs and dialogs remain usable at narrow dock widths.

## Automated audit

`tests/ui/a11y-festim.spec.ts` scans the dashboard root, every tab, and the New Project, Review & Run, restart, sweep, OpenMC handoff, and AI insight dialogs in light and dark themes, plus an 800px-wide pass. It fails on axe `serious`/`critical` violations. Scans are scoped to FESTIM-owned roots; no FESTIM violation is suppressed. Run it after `yarn build:browser`:

```bash
npx playwright test tests/ui/a11y-festim.spec.ts
```

## Known limits

- Theia chrome outside the dashboard (quick pick, notification toasts, menus, editor tabs) is upstream and not audited here.
- NukeSelect option lists portal to `document.body`, outside the dashboard scan root; the trigger, label, and keyboard model are audited.
- The AI change-review confirmation only renders while a finding-fix proposal is pending, which requires a live NukeAI preview. The shared dialog shell it uses is audited through the other FESTIM dialogs.
- The audit is solver-free: it never starts FESTIM or OpenMC. Screen-reader announcements still depend on the assistive technology and browser pairing.
