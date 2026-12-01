# AI Context and View Recipes

Nuke Visualizer exposes the active view to NukeAI and can replay a small, reviewed sequence of view steps. Neither surface changes your data: a recipe is a list of UI actions, not a saved project or a statepoint edit.

## What NukeAI sees

While a visualizer surface is active, the viewer publishes a bounded snapshot:

- the active dataset path, tab, and stable view path;
- the selected tally, score, or field entries;
- the active color-by field;
- the camera position and target;
- the latest probe summary (point count, newest value, line sample count and value span);
- the comparison pane count and active pane label.

The snapshot never includes tally arrays, matrices, or file contents, and it never overwrites another domain's context. Ask a follow-up question with `#nukeContext` attached, or use the existing **NukeAI actions** menu in the DAGMC editor, DAGMC viewer, or statepoint header for **Capture View**, **Diagnose Statepoint**, and **Ask About Context**.

The viewer also registers prompt templates for common view requests: "color by the selected field", "show an X cutaway", "probe this point", "compare these statepoints", "capture this view", "explain this statepoint", and "analyze this tally series". A host that renders an action opens a chat request with the prepared prompt; the template itself never moves the camera, changes color-by, or captures an image. The viewer publishes the context those requests need.

## Apply a view recipe

Run **Apply Visualizer Recipe...** (`nuke.viz.applyRecipe`) from the Command Palette. The command asks for a JSON recipe, validates every step, shows a preview, and then applies it.

```json
{
  "steps": [
    { "kind": "camera", "preset": "iso", "fit": true },
    { "kind": "colorBy", "field": "Point: H" },
    { "kind": "clip", "axis": "x", "position": 0.5 }
  ]
}
```

A recipe holds at most 24 steps. `open`, `compare`, and `capture` are confirmation-gated writes; the command shows one confirmation for the whole recipe when any of them is present. Read-only steps run after the preview without another prompt.

| Step      | Risk            | What it does                                                                    |
| --------- | --------------- | ------------------------------------------------------------------------------- |
| `open`    | confirmed write | Opens a workspace statepoint in the statepoint viewer                           |
| `colorBy` | read            | Selects a color-by field, with an optional palette                              |
| `camera`  | read            | Applies a standard preset and/or fits the active view                           |
| `clip`    | read            | Clips on `x`, `y`, or `z` at a 0–1 fraction of the dataset bounds               |
| `probe`   | read            | Opens the probe tool; it does not sample a point programmatically               |
| `compare` | confirmed write | Opens 2–4 renderable 3D files in the comparison workspace                       |
| `capture` | confirmed write | Returns a truthful image preview of the active DAGMC viewport; no file is saved |
| `analyze` | read            | Diagnoses the loaded statepoint, or analyzes a tally series                     |

The preview reports the target files and fields and the limitations of each step. Invalid recipes fail before anything runs: an empty recipe, more than 24 steps, a relative or outside-workspace path, 1 or 5+ comparison files, duplicate comparison files, a layout/file-count mismatch, an unknown axis or preset, a clip fraction outside 0–1, or an oversized caption.

## Truthful limits

- **Probe opens the tool.** Programmatic point and line samples are not part of the recipe contract; the probe step focuses the existing probe UI and leaves sampling to you.
- **Capture is DAGMC-only.** The preview comes from the active DAGMC viewport and reflects only what is visible at the current camera, clipping, selection, color-by, and visibility state. Other viewer types are not captured, and no image file is written.
- **Open and compare need renderable files.** They open workspace paths; they never copy or rewrite the source data.
- **Analysis stays aggregate.** Series analysis returns per-step values, standard deviations, and bin counts, not per-bin arrays. Spatial detail stays in the viewer.
- **View state is not saved.** A recipe changes the current view only. It does not add or modify saved views, the project, or a statepoint.

See [Base Visualizer](base-visualizer.md) for the viewer controls every step uses, and [Statepoint Viewer](openmc/statepoint-viewer.md) for the viewer's own tabs and actions.
