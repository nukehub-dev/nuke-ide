# Nuke Essentials Extension

Shared UI components, themes, and essential features for NukeIDE.

## Overview

`nuke-essentials` provides the visual foundation and common UI patterns used across all NukeIDE extensions.

## What It Provides

### 🎨 Themes

Six custom IDE themes with consistent accent colors and nuclear-engineering-inspired palettes:

| Theme          | ID                   | Type  |
| -------------- | -------------------- | ----- |
| **Dark**       | `nukeide-dark`       | Dark  |
| **Light**      | `nukeide-light`      | Light |
| **Blue Dark**  | `nukeide-blue-dark`  | Dark  |
| **Blue Light** | `nukeide-blue-light` | Light |
| **Red Dark**   | `nukeide-red-dark`   | Dark  |
| **Red Light**  | `nukeide-red-light`  | Light |

Switch themes via **Settings → Color Theme**. Semantic primary/secondary buttons, links, badges, muted descriptions, sidebar titles, picker highlights and the Welcome switch thumb/track states are validated at accessible contrast across all six palettes; brand accent colors remain separate from interactive fills.

### 🧩 Shared UI Components

React components available for import by other extensions:

| Component        | Path                                           | Purpose                              |
| ---------------- | ---------------------------------------------- | ------------------------------------ |
| `Tooltip`        | `nuke-essentials/lib/theme/browser/components` | Hover tooltip with themed styling    |
| `ColorPicker`    | `nuke-essentials/lib/theme/browser/components` | Hex color input with preset swatches |
| `LoadingSpinner` | `nuke-essentials/lib/theme/browser/components` | Themed loading indicator             |
| `Logo`           | `nuke-essentials/lib/theme/browser/components` | NukeIDE logo SVG                     |

### 🚀 Getting Started Widget

A welcome panel shown on first launch with:

- Quick links to common actions
- **New Jupyter Notebook** in **Start** when Nuke Notebook is included, opening one untitled notebook without writing a workspace file
- Contributed walkthroughs (for example **Get started with AI**), rendered inline and opened full-view from **Help → Open Walkthrough…**
- NukeIDE tips and quotes
- Recent projects
- An accessible **Show NukeIDE welcome page on startup** switch whose label is tied to the control, toggles once per click/keyboard activation, keeps the latest rapid choice even after the Welcome tab closes and reverts if saving the latest choice fails

Re-open it anytime via **Help → Welcome**.

### 🧹 View Filter

Controls optional built-in Theia UI filtering via Theia's `ContributionFilterRegistry`. The standard **Debug** and **Testing** views, commands and keybindings remain enabled so Nuke Python's debugpy sessions and pytest Test Explorer controller have their full UI. The generic Outline view is closed once after layout init because CAD/OpenMC provide domain outlines; its factory remains available from the View menu. Edit `FILTERED_CONTRIBUTIONS` / `STALE_WIDGET_IDS` in `src/view-filter/browser/view-filter-contribution.ts` to change either list.

### ℹ️ About Dialog

IDE about page with version info and acknowledgments.

## Usage from Another Extension

```typescript
import { Tooltip } from 'nuke-essentials/lib/theme/browser/components';
import { ColorPicker } from 'nuke-essentials/lib/theme/browser/components';

// Use themed tooltip
<Tooltip content="Click to apply">
    <button>Apply</button>
</Tooltip>

// Use color picker
<ColorPicker
    color={selectedColor}
    onChange={(color) => setSelectedColor(color)}
/>
```

## Dependencies

- `@theia/core` — Theia platform
- `@theia/monaco` — Monaco editor theming
- `@theia/getting-started` — Getting started framework

## License

BSD-2-Clause
