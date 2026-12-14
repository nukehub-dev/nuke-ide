# Developer Documentation

OpenFOAM Studio is split into a shared TypeScript contract, a Node backend service, and a Python foamForNuclear bridge.

## Pages

- [Architecture](architecture.md) — extension layout, RPC flow, project schema, and process lifecycle.
- [Python Backends](python-backends.md) — request/result contract, environment probe, build/run mapping, and log parsing.
- [Runtime Provenance](runtime-provenance.md) — attempt-owned launch records, observed runtime values, Continue comparison, and portable export.
- [Testing](testing.md) — unit, typecheck, lint, and gated full-profile runs.

## Source map

```text
extensions/openfoam-studio/
├── package.json
├── tsconfig.json
├── src/
│   ├── browser/           # tabbed dashboard, state manager, handoff dialog
│   ├── common/            # protocol and `.nuke-openfoam` state schema
│   └── node/              # backend service, streaming jobs, DI module
├── python/
│   ├── ffn_service.py     # foamForNuclear bridge and request dispatch
│   ├── ffn_stream.py      # bounded NDJSON run events
│   ├── ffn_fields.py      # saved volume field inventory and export
│   ├── ffn_model_metrics.py # latest-write model measurements
│   ├── openfoam_custom.py # authored case build, check, and field inventory
│   ├── openfoam_cht.py    # conjugate fluid–solid checking and measurements
│   ├── openfoam_mesh_inspection.py # regional quality evidence and checker sets
│   ├── openfoam_thermal_benchmark.py # conduction, heat budget, and slab fixture
│   ├── openfoam_remote.py # SSH/Slurm transport and checkpoint transfer
│   └── openfoam_sampling.py # point, line, and surface measurements
├── tests/python/          # pytest suites
└── docs/                  # this documentation
```

The package declares a frontend entry at `lib/browser/openfoam-studio-frontend-module` for the dashboard module. Browser contributions are intentionally separate from the bridge contract; the backend and Python service can be tested without a frontend.

## Contracts at a glance

- **RPC path**: `/services/openfoam-studio`.
- **Service symbol**: `OpenFOAMStudioBackendService`.
- **Project suffix**: `.nuke-openfoam`.
- **State schema**: `0.1.0`.
- **Target FFN**: `v2512`; **target OpenFOAM**: ESI `v2606`.
- **Buildable templates**: `slab-1d-1g`, `2d-fftf`, `3d-small-esfr`, `msr`, `htgr`, `generic-pwr`.
- **Toolchain manifests**: version-1 descriptors under `~/.nuke-ide/toolchains/openfoam-studio`; projects store only a logical id.
- **AI evidence**: `nuke.openfoam.readEngineeringEvidence` accepts opaque Studio-issued ids and revalidates the owning build or attempt revision.
- **No raw dictionaries**: the Python bridge is the only writer of OpenFOAM files.
