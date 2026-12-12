# Toolchains

OpenFOAM Studio resolves one machine-local OpenFOAM toolchain for each project. A project stores a logical toolchain id, never an absolute install path. The **Manage toolchains** dialog opens from **Case → Environment → OpenFOAM toolchain** and from **Nuke Tools → Environment → OpenFOAM Toolchains**. It registers an existing installation, validates it, and selects it for the project or for this IDE.

Registration only records an installation that already exists on the machine. The Environment card names the active toolchain or says **Not selected**; **Manage toolchains** opens the dialog. When no registered toolchain exists, the dialog offers **Install in terminal**, which runs the managed source installer in a live terminal, plus **Copy install command** and an **Installation guide** link. See [Getting Started](getting-started.md).

## Register an existing installation

1. Open **Case → Environment**, find **OpenFOAM toolchain**, and select **Manage toolchains**.
2. Select **Register** on a detected row, or **Register existing…** to choose a tree. Registration validates the new row.
3. Choose the ESI OpenFOAM `v2606` `etc/bashrc`, for example `/opt/openfoam/OpenFOAM-v2606/etc/bashrc`, when no detected row matches.
4. Review the status, versions, platform, and findings. If the managed tree is incomplete, choose **Repair in terminal**, then **Refresh** and **Validate** when the build exits.
5. When health is **Ready**, choose **Use for this project** or **Use globally**.

Registration writes a machine-local manifest under `~/.nuke-ide/toolchains/openfoam-studio`. It does not move or modify the installation. That directory stores NukeIDE manifests and the managed source trees installed by **Install in terminal** or **Copy install command** under `src/` (OpenFOAM and foamForNuclear). Removing the toolchain root removes those managed sources; remove the Nuke Utils Python environment separately if you also want to remove the Python packages. A descriptor that is invalid, belongs to another provider, omits its `etc/bashrc`, or targets an incompatible platform cannot be validated or selected; each disabled action names the reason in its tooltip.

The active toolchain card shows the resolved id, label, provenance, health, OpenFOAM and foamForNuclear versions, `foamlib`, platform and backend, root, source script, license, warnings, and the latest validation findings. **Refresh** detects installations again. Detection is read-only.

Each candidate row also names its source root and, for a tree under `~/.nuke-ide/toolchains/openfoam-studio`, a **Managed** badge. This distinguishes it from a detected `~/openfoam` build with the same display name. Registering a detected tree validates it in the same action. If the managed tree is incomplete, the selected row lists the missing utilities and **Repair in terminal** reruns the installer to finish the build; after it exits, choose **Refresh**, then **Validate**.

## Discovery and the managed root

Discovery suggests candidates in the **Detected** group. Suggestions can come from an already-sourced `WM_PROJECT_DIR`, user-level manifests, and common installation roots. A detected row is labelled **Not registered** and stays unregistered until **Register** records it. Validation is available after registration. Selecting **Register** on a detected row opens the same register flow as **Register existing…**; approval is still required.

Registered manifests live under:

```text
~/.nuke-ide/toolchains/openfoam-studio/<toolchain-id>/toolchain.json
```

The provider may also register an external root such as `/opt/openfoam`. Use the managed root for provider-owned versions; keep large builds outside the workspace. A workspace `.nuke-ide` folder never installs, sources, or updates a toolchain.

In a NukeLab image, use the toolchain that ships under `$NUKE_DIR` when one is present. Do not install a private build into an ephemeral home directory; the image-provided tree is the durable one.

## Project pin, global selection, and automatic resolution

The provider resolver chooses a registered toolchain in this order:

1. An explicit request from the action that needs it.
2. The project pin stored as `toolchainId` in `.nuke-openfoam`.
3. The global selection saved in this IDE (`openfoamStudio.toolchain`, when not `auto`).
4. The provider's managed `current` pointer.
5. No registered selection: the spawn then inherits the IDE process environment.

Explicit project runtime selections are applied by the frontend service around that order: a per-project Python/`etc/bashrc` chosen in **Project runtime** (or an explicit per-request runtime) wins over the resolver and is never mixed with a toolchain's interpreter, and the legacy `openfoamStudio.bashrc` preference, when set and no explicit runtime applies, is used on its own. An unresolved project or global pin blocks spawns instead of falling through to another toolchain or to the inherited environment.

The active card names the source as **Requested**, **Project pin**, **Global selection**, **Managed selection**, or **Inherited environment**.

- **Use for this project** sets the logical id in a guided or custom project. Save the project to keep the pin in its `.nuke-openfoam` file. The pin travels with the project, so another machine resolves the same id locally or reports it as unavailable.
- **Use globally** saves the choice in this IDE. Projects without a pin inherit it.
- **Active** marks the toolchain the resolver currently uses. **Selected** marks the row you are inspecting; selecting a row does not change the project or the global choice.
- A managed `current` selection never overwrites an explicit pin or global choice. Detected rows stay unregistered until you register them. Moving a project never silently substitutes a different version.

A project or global choice is replaced by selecting another toolchain. Removing a toolchain pinned by the open project is blocked until that project pins something else. Removed ids stay reserved on this machine, so other projects that reference one keep reporting it as unavailable. Re-registering a removed tree assigns a new id. Removing the globally selected toolchain resets the global selection to **Automatic**.

## Health and validation

**Validate** runs the provider checks without changing the project: the ESI OpenFOAM `v2606` line and `WM_PROJECT_DIR`, foamForNuclear, `foamlib`, GeN-Foam or OFFBEAT as applicable, and the source script. The result is one of these named states:

| State                | Meaning                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------ |
| `Not checked`        | No health result is available in this session. The toolchain is not presented as ready.                      |
| `Ready`              | The provider probe completed and every required component passed.                                            |
| `Incomplete`         | The installation exists but a required component is missing, unreadable, or has the wrong version.           |
| `Broken`             | The probe could not complete, for example because the source script or provider failed.                      |
| `Incompatible`       | The recorded platform, architecture, ABI, or backend does not match this host, or the OpenFOAM line differs. |
| `Invalid descriptor` | The stored manifest does not match the supported descriptor schema and must be registered again.             |

Findings carry a severity, a stable `openfoam.*` or `nuke.*` code, a message, and sometimes the affected field or path. Warnings that do not block validation stay visible on the active card. Fix the reported issue and select **Validate** again.

An active toolchain with no current health result reads **Not checked in this session**, even when its stored manifest was ready when it was registered. The dashboard's environment check counts as a session validation for the toolchain it probed (matched by its `etc/bashrc`): such rows read as ready from the environment check and enable the pin actions. An explicit **Validate** always takes precedence, a recorded result is shown as recorded, and only a ready health result enables **Use for this project** and **Use globally**.

## Updates and rollback

Toolchain ids are immutable and versioned, for example `openfoam-v2606-ffn-v2512`. Register or build an update side by side, validate it, then select it for the project or IDE. Existing pins keep the older id until you change them explicitly.

- **Rollback** means selecting the previous registered toolchain, which remains on disk. The panel does not patch a toolchain in place.
- Rebuild foamForNuclear applications such as GeN-Foam and OFFBEAT when the OpenFOAM build changes; treat that as a new toolchain, not an in-place update.
- Do not change the active toolchain while a solver run, build, or install job is using it.
- **Remove** removes the registered record for a toolchain that is neither active nor pinned. It does not delete an external installation; managed removal stays a provider action.

Registration and validation work on existing trees and never clone or build anything themselves. When no registered toolchain exists, the panel also offers **Install in terminal** (plus **Copy install command**), which runs the managed source installer: it downloads ESI OpenFOAM `v2606` (verifying the tarball against its pinned SHA-256, overridable with `OPENFOAM_SHA256`), clones and builds foamForNuclear at the pinned verified `v2512` commit (`FFN_REF` overrides the ref), and pip-installs the foamForNuclear Python API into the selected interpreter, all under `~/.nuke-ide/toolchains/openfoam-studio/src`. Both pinned values are recorded in `toolchain-info.txt` under the toolchain root. An incomplete managed tree offers **Repair in terminal**, which reruns the same installer to finish the build. No network operation starts automatically when a project opens; installation is explicit and runs in a terminal you can watch. See [Getting Started](getting-started.md#install-the-managed-toolchain).

**Install** and **Repair** execute the provider's install plan in a terminal; there is no background installer. **Update** registers a new tree and re-pins the project or global selection to it; **rollback** re-pins the previous registered toolchain.

## Cross-platform and backend limits

| Host or backend | Policy                                                                                                                                                                                                                                                                                         |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Linux native    | Supported for existing source installs and local runs. The recorded platform and architecture must match the host.                                                                                                                                                                             |
| macOS native    | Existing `darwin` trees register and validate like Linux trees. The managed installer refuses a manual macOS run without `--allow-macos` (native builds are not yet qualified); the dashboard's **Install in terminal** / **Repair in terminal** actions add that flag automatically on macOS. |
| Windows native  | Registration is refused because Windows cannot source a POSIX `etc/bashrc`. Run NukeIDE inside WSL or a Linux container and register there.                                                                                                                                                    |
| WSL             | Run NukeIDE in the Linux guest and register the Linux tree; it validates as a Linux native toolchain.                                                                                                                                                                                          |
| Container       | Run NukeIDE inside the container and register the mounted tree. Registration does not inspect an image or manage a container runtime.                                                                                                                                                          |
| NukeLab image   | Prefer the image-provided tree under `$NUKE_DIR`; avoid installing into an ephemeral home directory.                                                                                                                                                                                           |
| SSH or Slurm    | Not a toolchain source; remote profiles stay separate from the local logical pin.                                                                                                                                                                                                              |

A platform, architecture, or ABI mismatch is an **Incompatible** health state. It is never treated as a fallback, and the panel does not run a solver on an incompatible toolchain. Managed install and repair (**Install in terminal**, **Repair in terminal**) build a local tree under the managed root; container and remote toolchain provisioning are not offered — register an existing tree inside the container or on the remote host instead.

## Privacy and licensing

Toolchain paths, hostnames, and the source script are machine-local. Project files and exported evidence carry the logical toolchain id instead of the local root; review any exported artifact before sharing it. The panel shows absolute paths only inside the IDE so you can identify the installation.

The NukeIDE extension is BSD-2-Clause. OpenFOAM, foamForNuclear, GeN-Foam, and OFFBEAT are GPL-3.0. Registering an existing installation does not redistribute it; anyone who bundles a runtime must provide the corresponding source, notices, and license text. Review the upstream license before redistributing a built toolchain. The same boundary is summarized in [Coverage and Limitations](coverage.md#license-boundary).

## Troubleshooting

| Symptom                                       | Action                                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| **Register existing…** is disabled            | Wait for the current toolchain operation to finish.                                                                      |
| **Validate** is disabled                      | Fix the descriptor: wrong provider, missing `etc/bashrc`, invalid manifest, or incompatible platform.                    |
| **Use for this project** is disabled          | Register a detected candidate, validate to **Ready**, or clear the existing project pin.                                 |
| **Remove** is disabled                        | The toolchain is active or pinned by the project. Select another toolchain first.                                        |
| Active toolchain is unavailable               | The logical id has no local match. Register the installation again, or change the project pin; no substitute is chosen.  |
| A known installation is missing from Detected | Select **Refresh**. Confirm the shell or desktop launch exposes the installation, or register its `etc/bashrc` directly. |
