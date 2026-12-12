# OpenFOAM channel fixture

A minimal single-region OpenFOAM case used to exercise the same-mesh CFD field
import end to end. It is synthetic: a straight rectangular channel meshed with a
2 x 2 x 2 block of hexahedra (8 cells, 27 points, length 2 m, cross-section
1 m x 1 m). It is not a nuclear or engineering reference case.

## Layout

```
openfoam-channel/
├── openfoam-channel.foam          # empty case marker (select this file)
├── system/controlDict             # icoFoam, startTime 0, endTime 1
├── system/fvSchemes
├── system/fvSolution
├── constant/transportProperties   # nu = 0.01 m^2/s
├── constant/polyMesh/{points,faces,owner,neighbour,boundary}
├── 0/{U,T,nut,tritProd}
└── 1/{U,T,nut,tritProd}
```

- Boundary patches in OpenFOAM order: `inlet` (type `patch`, tag 1),
  `outlet` (type `patch`, tag 2), `walls` (type `wall`, tag 3).
- `0/` and `1/` carry non-uniform internal fields so the imported field ranges
  vary between the two source times.
  - `U` (`volVectorField`, m/s): axial speed around 0.04-0.09 m/s.
  - `T` (`volScalarField`, K): 500-640 K at t = 0, 500-676 K at t = 1
    (the inlet fixed value is 500 K; interior cells are 550-676 K).
  - `nut` (`volScalarField`, m^2/s): positive, 1e-4-8e-4.
  - `tritProd` (`volScalarField`, 1/m^3/s): positive, 1-16e17.
- All dictionaries are ASCII; the whole directory is well under 100 KB.

## Provenance

The case was generated once by a deterministic script (not committed) that
mirrors `blockMesh` orderings for a 2 x 2 x 2 hex block:

1. Points are written x-fastest, then y, then z; cell `i + 2 j + 4 k` uses the
   standard OpenFOAM hex vertex order (bottom face counter-clockwise, then top).
2. Face vertices follow the OpenFOAM hex face table; interior faces are stored
   once with the owner orientation, and boundary faces are appended per patch
   in `inlet`, `outlet`, `walls` order so `startFace`/`nFaces` stay contiguous.
3. `owner` lists every face; `neighbour` lists the interior faces only.
4. Fields use `internalField nonuniform List<...>` with the counts in the
   header and `zeroGradient`/`fixedValue` boundary entries per patch.

The committed files are the generator's output, so regenerating with the same
rule reproduces them byte for byte apart from timestamps.

## Reader verification

The fixture was checked with both readers on the FESTIM full profile
(pyvista 0.49, foam2dolfinx 1.1, DOLFINx 0.11):

```python
import pyvista
from pathlib import Path
from foam2dolfinx import OpenFOAMReader

case = Path("openfoam-channel/openfoam-channel.foam").resolve()
reader = pyvista.POpenFOAMReader(str(case))
assert reader.time_values == [0.0, 1.0]
reader.set_active_time_value(1.0)
block = reader.read()
mesh = block["internalMesh"]
assert mesh.n_cells == 8
assert list(mesh.cells_dict) == [12]  # VTK_HEXAHEDRON
assert list(block["boundary"].keys()) == ["inlet", "outlet", "walls"]
assert {"U", "T", "nut", "tritProd"} <= set(mesh.cell_data.keys())

foam = OpenFOAMReader(str(case), cell_type=12)
temperature = foam.create_dolfinx_function_with_point_data(t=1.0, name="T")
assert temperature.function_space.mesh.topology.cell_name() == "hexahedron"
facet_tags = foam.create_facet_meshtags(t=1.0)
assert sorted(set(int(v) for v in facet_tags.values)) == [1, 2, 3]
```

The backend test (`tests/python/test_cfd_handoff.py`) runs the same checks; the
field import itself copies the case to a temporary directory and never writes
into this fixture.
