# Developer Documentation

This section is for developers who want to understand, modify, or extend `festim-studio`.

## Guides

| Doc                                   | What You'll Learn                                                    |
| ------------------------------------- | -------------------------------------------------------------------- |
| [Architecture](architecture.md)       | How the frontend module, state, RPC, and Python service fit together |
| [State Model](state-model.md)         | The `.nuke-festim` `0.1.0` schema, migration, and state manager      |
| [Python Backends](python-backends.md) | The Python service contract (stdout-JSON, guards, request files)     |
| [Testing](testing.md)                 | Vitest and pytest commands plus the test profiles                    |
| [AI Capabilities](ai-capabilities.md) | The read and preview/apply capability surface and its contracts      |

## Code organisation

```text
src/
├── common/                          # RPC protocols & shared types
│   ├── festim-protocol.ts           # FestimBackendService + request/result DTOs
│   ├── festim-state-schema.ts       # 0.1.0 schema + defaults + validation
│   ├── festim-state-migration.ts    # migrateProjectFile + normalizeProjectFile
│   ├── festim-run-command.ts        # pure MPI launch builder
│   ├── openmc-handoff-command.ts    # nuke.festim.openMcHandoff id + argument parser
│   ├── project-templates.ts         # pure buildFestimProjectTemplate starters
│   └── packages.json / packages.ts  # Python requirements (single source)
├── browser/                         # Frontend code
│   ├── festim-frontend-module.ts    # DI bindings + open handler + tools + menus
│   ├── festim-state-manager.ts      # client-side state store
│   ├── festim-frontend-service.ts   # RPC pass-through
│   ├── commands/                    # project lifecycle, run, view, and OpenMC handoff commands
│   ├── capabilities/                # reads + scoped preview/apply + OpenMC handoff pair + proposal services + context
│   ├── script-generator/            # pure python-exporter
│   ├── widgets/festim-dashboard/    # dashboard ReactWidget + tabs
│   ├── widgets/new-project/         # template picker dialog
│   └── icons/ + widgets/shared/     # mask glyph + container-query styles
├── node/                            # Backend service + module
├── python/ (via festim-studio/python or python/)  # festim_service.py + validator + OpenMC handoff
└── tests/
```

The frontend talks to the backend over `WebSocketConnectionProvider` at `/services/festim-studio`. The backend spawns Python through `nuke-core` environment detection (selected interpreter, never hard-coded) and returns exactly one JSON object on stdout.
