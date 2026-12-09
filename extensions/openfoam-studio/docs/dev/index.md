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
│   ├── ffn_service.py     # foamForNuclear bridge
│   ├── ffn_stream.py      # bounded NDJSON run events
│   ├── ffn_fields.py      # saved volume field inventory and export
│   └── ffn_model_metrics.py # latest-write model measurements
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
- **Buildable templates**: `slab-1d-1g`, `2d-fftf`, `generic-pwr`.
- **No raw dictionaries**: the Python bridge is the only writer of OpenFOAM files.
