# Shared Services

These services are the reusable backbone of `nuke-visualizer`. Every plugin — Base Visualizer, OpenMC, or your own — should use them instead of reinventing infrastructure.

---

## HealthCheckFramework

**File:** `src/browser/services/health-check-framework.ts`

Plugin-agnostic dependency verification. Each plugin registers its package requirements; the framework runs unified health checks across all registered plugins.

### Usage

```typescript
@inject(HealthCheckFramework)
protected readonly healthFramework: HealthCheckFramework;

@postConstruct()
protected init(): void {
    this.healthFramework.registerHealthRequirements({
        id: 'my-plugin',
        name: 'My Plugin',
        packages: [
            { name: 'my-package', required: true },
            { name: 'optional-pkg', required: false, condaOnly: true }
        ]
    });
}
```

### API

| Method                            | Description                              |
| --------------------------------- | ---------------------------------------- |
| `registerHealthRequirements(req)` | Register a plugin's package requirements |
| `getRequirements(pluginId)`       | Get registered requirements for a plugin |
| `getAllRequirements()`            | Get all registered requirements          |
| `runHealthCheck(pluginId)`        | Run health check for one plugin          |
| `runAllHealthChecks()`            | Run health checks for all plugins        |

### Health Check Result

```typescript
interface UnifiedHealthReport {
  healthy: boolean; // true if ALL plugins pass
  plugins: PluginHealthReport[];
}

interface PluginHealthReport {
  pluginId: string;
  pluginName: string;
  healthy: boolean; // true if all required packages found
  checks: HealthCheckItem[];
}
```

### Integration with Nuke Core

Health checks delegate actual package detection to `NukeCoreService` (from `nuke-core`). The framework does not know about conda, pip, or uv — it just asks nuke-core "are these packages available?" and formats the result.

---

## PythonCommandHelper

**File:** `src/node/services/python-command-helper.ts`

The single point of contact for all Python operations on the backend. Detects interpreters, executes scripts, and parses JSON output.

### Usage

```typescript
@inject(PythonCommandHelper)
protected readonly pythonHelper: PythonCommandHelper;

async runAnalysis(filePath: string): Promise<MyResult> {
    // Detect Python with required packages
    const python = await this.pythonHelper.detectPython(MY_REQUIREMENTS);

    // Execute a script and parse JSON output
    const result = await this.pythonHelper.executeScriptJson<MyResult>(
        this.pythonHelper.findScript('my_script.py'),
        ['analyze', filePath],
        { requirements: MY_REQUIREMENTS }
    );
    return result;
}
```

### API

| Method                                    | Description                                                      |
| ----------------------------------------- | ---------------------------------------------------------------- |
| `detectPython(requirements?, envs?)`      | Find a Python with required packages                             |
| `detectPythonForBaseVisualizer(envs?)`    | Shorthand for base viz requirements                              |
| `checkPackages(command, requirements?)`   | Check if a specific Python has packages                          |
| `executeScript(path, args, options?)`     | Run a script by absolute path, return `{stdout, stderr, status}` |
| `executeScriptJson(path, args, options?)` | Run a script by absolute path and parse stdout as one JSON value |
| `findScript(name)`                        | Resolve a script in the extension's `python/` directory          |
| `getExtensionPath()`                      | Get root path of nuke-visualizer                                 |

### Execution and startup

`executeScript` runs the detected interpreter asynchronously with a literal argument list. The singleton helper queues scripts
after detection so converters and model edits cannot write shared files concurrently. Other backend requests can proceed while
a script runs. The default timeout is 60 seconds per running script and the output limit is 10 MiB per stream. Both are
overridable. A normal exit preserves the numeric status and both streams, including JSON errors on nonzero exit. A failed launch,
signal, timeout or buffer overflow yields a null status. Version checks use the asynchronous Nuke Core probe separately.

The Plot Cross-Sections command and Nuclear Data share one XS editor. Keep it out of the default layout. On visible attach or
show, the editor requests nuclides, thermal materials and group structures once. An environment change invalidates the requests,
including pending results. A hidden editor waits until shown to refresh. Disposing the editor releases its subscriptions.

### Script Discovery

`findScript('my_script.py')` delegates to nuke-core's `resolvePythonScript` and returns the first existing candidate:

1. Electron `extraResources/python/<package>/<script>` (outside `app.asar`)
2. `<resolved package>/python/<script>` (development and `asarUnpack` installs)
3. `<app>/extensions/<package>/python/<script>`
4. Monorepo development fallbacks relative to the resolver module and the current working directory

Always use `findScript()` instead of hardcoding paths, and pass its absolute result to `executeScript`/`executeScriptJson`.

---

## PlotlyService

**File:** `src/browser/plotly/plotly-service.ts`

Displays interactive 2D plots in IDE-native widgets. Uses Plotly.js — no Python server needed.

### Usage

```typescript
@inject(PlotlyService)
protected readonly plotlyService: PlotlyService;

async showSpectrum(data: OpenMCSpectrumData): Promise<void> {
    const trace = PlotlyUtils.createSpectrumTrace(data, 'Flux Spectrum');
    const figure: PlotlyFigure = {
        data: [trace],
        layout: { xaxis: { type: 'log' }, yaxis: { type: 'log' } },
        title: 'Energy Spectrum'
    };
    await this.plotlyService.showPlot(figure, 'my-spectrum-widget');
}
```

### API

| Method                        | Description                                          |
| ----------------------------- | ---------------------------------------------------- |
| `showPlot(figure, widgetId?)` | Create or update a plot widget with the given figure |

### PlotlyFigure

```typescript
interface PlotlyFigure {
  data: Partial<Plotly.Data>[];
  layout: Partial<Plotly.Layout>;
  config?: Partial<Plotly.Config>;
  title?: string;
  id?: string;
}
```

### PlotlyUtils

**File:** `src/browser/plotly/plotly-utils.ts`

Helper namespace for converting domain data to Plotly traces:

| Function                             | Input                   | Output                        |
| ------------------------------------ | ----------------------- | ----------------------------- |
| `createSpectrumTrace(data, name)`    | `OpenMCSpectrumData`    | Scatter trace with error bars |
| `createSpatialTrace(data, name)`     | `OpenMCSpatialPlotData` | Scatter trace with error bars |
| `createMultiScoreTraces(data, type)` | `OpenMCMultiScoreData`  | Array of traces               |

---

## NativeVtkViewerWidget

**File:** `src/browser/plugins/openmc/widgets/native-vtk-viewer-widget.tsx`

The standard widget for 3D visualizations: it takes converted VTK text and renders it natively with three.js — no server, no iframe.

### Usage

```typescript
// Create via WidgetFactory
const widget = (await this.widgetManager.getOrCreateWidget(NativeVtkViewerWidget.ID, {
  uri: fileUri.toString(),
  id: 'my-prefix-' + filePath
})) as NativeVtkViewerWidget;

// Convert via RPC, read the file text, hand it to the widget
const vtkText = (await this.fileService.read(convertedUri)).value.toString();
await widget.setVtkText(vtkText);
```

### Key Properties & Methods

| Member               | Description                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `static ID`          | Widget type identifier (`native-vtk-viewer-widget`)                                                          |
| `setVtkText(text)`   | Parse VTK XML text and render it (guarded by a load token, so stale conversions cannot overwrite newer ones) |
| `setTallyText(kind)` | Tally-native subclass entry point (mesh/slice/source routing)                                                |

### States

The widget renders different UI based on state:

- **Empty:** Shows "No Visualization Loaded" with a browse button
- **Loading:** Animated spinner with status message
- **Warning:** Yellow banner (non-fatal issues like spatial mismatch)
- **Error:** Red banner with retry button (conversion/parse failure points at the generic VTK viewer)
- **Active:** native three.js canvas with color-by, clip, and screenshot controls

### Multi-Instance

Native viewer widgets are bound per file so each tab gets a fresh instance. The widget ID is derived from the file path to prevent duplicates:

```typescript
widget.id = `${NativeVtkViewerWidget.ID}:${filePath}`;
```

---

## NukeCoreService

**Not defined in nuke-visualizer** — imported from `nuke-core`.

The frontend counterpart to `PythonCommandHelper`. Provides:

| Event                   | Fires When                                          |
| ----------------------- | --------------------------------------------------- |
| `onEnvironmentChanged`  | User switches Python env                            |
| `onEnvironmentFallback` | Fallback env is used because primary lacks packages |

Plugins should listen to these events and clear cached data when the environment changes:

```typescript
this.nukeCoreService.onEnvironmentChanged((event) => {
  this.clearStatepoint();
  this.messageService.info('Environment changed — reload your data.');
});
```

---

## Summary: Which Service Do I Need?

| Task                                   | Service                            |
| -------------------------------------- | ---------------------------------- |
| Check if Python packages are installed | `HealthCheckFramework`             |
| Run a Python script                    | `PythonCommandHelper`              |
| Show a 2D chart                        | `PlotlyService`                    |
| Show a converted 3D dataset            | `NativeVtkViewerWidget.setVtkText` |
| React to env changes                   | `NukeCoreService`                  |
| Log to output channel                  | `OutputChannelManager` (Theia)     |
| Show toast notifications               | `MessageService` (Theia)           |
