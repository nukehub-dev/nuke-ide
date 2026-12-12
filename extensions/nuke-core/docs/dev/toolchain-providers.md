# Toolchain providers

NukeIDE has one generic contract for optional, machine-local toolchains. It is deliberately inert: a bare build with no provider has no toolchain settings, probes, installers, or UI.

## Ownership

- `nuke-core` owns the descriptor schema, provider contribution point, registry, generic resolution order, and change notifications.
- An optional extension owns its provider: discovery, validation commands, register/install/update recipe, compatibility, license notice, and UI copy.
- A project owns a logical `toolchainId`, never a machine path.
- Local settings own machine-specific absolute paths and overrides.
- The user-level toolchain root owns manifests: `~/.nuke-ide/toolchains/<provider>/<id>/toolchain.json`.

Do not put large builds in a workspace `.nuke-ide/` folder and do not add tool-specific paths to core.

## Contract

Source: `src/common/toolchain-protocol.ts`.

```ts
interface NukeToolchainProvider {
  readonly id: string;
  discover(): Promise<NukeToolchainDescriptor[]>;
  validate(descriptor: NukeToolchainDescriptor): Promise<NukeToolchainHealthResult>;
  resolve?(request: Omit<NukeToolchainResolveRequest, 'provider'>): Promise<NukeToolchainResolution | undefined>;
  currentId?(): Promise<string | undefined>;
  remove?(id: string): Promise<NukeToolchainOperationResult>;
  planInstall?(request?: NukeToolchainInstallRequest): Promise<NukeToolchainInstallPlan>;
}
```

A descriptor records `id`, `provider`, `kind`, `backend`, platform/ABI, versions, root/paths, environment, source, license, health, and a bounded private payload. Validate it with `isValidNukeToolchainDescriptor` before exposing it.

Providers are registered through `NukeToolchainContribution`:

```ts
@injectable()
class ExampleToolchainContribution implements NukeToolchainContribution {
  registerToolchains(registry: NukeToolchainRegistry): void {
    registry.register(this.provider);
  }
}
```

`NukeToolchainRegistry` resolves explicit → project → setting → provider `current` → (provider-specific) detected. A pin that matches no descriptor is terminal and never falls through to another toolchain, even when the provider supplies no `resolve`. A provider error or malformed descriptor is isolated and logged; it must not break other providers or IDE startup.

## Install plans

`planInstall` is a pure, fail-closed plan: given a `NukeToolchainInstallRequest` (`{ kind?, options? }`) it returns ordered, data-only JSON steps and executes nothing — no download, clone, build, or script run. Steps are discriminated by `kind`: a `script` step carries `script` + `args` + `description`; a `manual` step carries `instructions` (+ `description`).

Ask through `NukeToolchainRegistry.planToolchainInstall(providerId, request?)`, which returns `{ success, plan?, findings }`:

- unknown provider (including zero providers registered) → `success: false`, `nuke.toolchain-provider-unavailable`;
- provider without `planInstall`, or a hook returning no steps → `success: false`, `nuke.toolchain-install-plan-unsupported` (“no install plan”) — never an empty success;
- hook throws → caught, `success: false`, `nuke.toolchain-install-plan-failed`.

**v1 execution boundary:** there is no background job executor. A host may launch a confirmed script step in a terminal only on explicit user action (for example OpenFOAM Studio's **Install in terminal** / **Repair in terminal**); manual steps are shown as instructions. **Update** in v1 means registering a new side-by-side toolchain, validating it, then re-pinning (project, global selection, or `current`); **rollback** means re-pinning the previous registered toolchain. No migration preview, in-place patching, or cleanup of the superseded tree is claimed.

## Optional-build rule

- The registry boots with zero providers.
- Excluding an extension removes its provider, settings, commands, status bar, capabilities, file handlers, and startup probes.
- A project pinned to an unavailable provider resolves to an explicit unavailable state; it must not silently use another toolchain.
- Cross-extension actions that target an optional extension use command-existence checks and disappear when the target is absent.

## Provider checklist

- `discover()` is bounded, cancellable, and side-effect free.
- `validate()` is the only probe path and runs only on explicit user action or a clearly labeled health check.
- `planInstall()` is pure: it returns data-only steps and executes nothing; a host launches a confirmed plan only on explicit user action.
- No network, clone, build, or script execution at startup.
- Paths are canonicalized and contained; symlink escapes and unexpected replacements are rejected.
- Manifest writes are atomic, bounded, private, and versioned.
- Platform/ABI/version mismatch is a named `incompatible` state.
- Old project pins keep working after an update; migration is explicit.
- License and source provenance are visible before install.
- Never auto-execute a workspace `.nuke-ide` script.

## First provider

`openfoam-studio` registers `openfoam-studio` and stores manifests for existing OpenFOAM v2606 installations. Its `planInstall` returns the managed source installer (absolute script resolved probe-free, `--python` for the selected interpreter, `--allow-macos` on macOS) as a script step for the terminal-launched **Install in terminal** / **Repair in terminal** actions, or a manual step naming the stable in-repo installer location when no script resolves; see the OpenFOAM user toolchain guide.

## Verification

- Unit-test descriptor validation, contribution isolation, resolution precedence, malformed/foreign descriptor filtering, zero-provider behavior, and the fail-closed install-plan cases (no providers, no hook, hook throws).
- Build with an optional provider excluded and verify boot plus absence of its commands/settings.
- Browser-test detection, register-existing, validation, project pin, global pin, and the unavailable state.
