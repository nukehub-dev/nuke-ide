# Display Units and Coordinate Systems

The FESTIM workbench stores every project value in its canonical unit and always generates canonical `model.py`. A display-unit preference changes what an author reads and types in the dashboard; it never rewrites a saved number, an expression, or the generated script. Coordinate-system guidance makes cylindrical and spherical assumptions visible before a run, and the CAD unit note explains how imported geometry reaches FESTIM in metres.

---

## Display Units

Open **Settings → Display units** and pick a unit for length, concentration, energy, pressure, and time. The note under the section and every changed field repeat the same rule: **values stay stored in SI; this only changes display**. **Reset to SI** returns all five pickers to the canonical setting.

![FESTIM Settings Display units panel with the SI storage note and the five unit pickers](images/festim-units.png)

| Quantity      | Canonical/stored unit | Display choices    | Conversion                                                 |
| ------------- | --------------------- | ------------------ | ---------------------------------------------------------- |
| Length        | m                     | m, mm, cm          | `mm → ×0.001`, `cm → ×0.01`                                |
| Concentration | atoms/m^3             | atoms/m^3, mol/m^3 | divides or multiplies by Avogadro’s number (6.02214076e23) |
| Energy        | eV                    | eV, J              | `1 eV = 1.602176634e-19 J`                                 |
| Pressure      | Pa                    | Pa, bar, atm       | `1 bar = 100000 Pa`, `1 atm = 101325 Pa`                   |
| Time          | s                     | s, h               | `1 h = 3600 s`                                             |

Activation energies are stored in **eV** because that is the unit FESTIM accepts for `E_D`, `E_K_S`, `E_H`, `E_S`, `Q*`, and the reaction energies. Choosing **J** only changes the displayed number. Solubility values (`m^-3 Pa^-0.5`, `m^-3 Pa^-1`) and other non-mappable units stay in their canonical form.

### What converts

- Mesh geometry: 1D vertices, disconnected block vertices, volume borders, surface positions, preset domain bounds, and DOLFINx locator thresholds display in the chosen length unit and write metres.
- Single-value material numbers: `D_0`, `E_D`, `K_S_0`, `E_K_S`, and the thermal triple. `E_D` and `E_K_S` follow the energy display unit; thermal values always show their FESTIM unit.
- Source and initial-condition constants, boundary-condition constants (concentration, particle flux, temperature, heat flux, pressure), and heat-source values.
- Drift `Q*`, `V_H`, and `σ_h`; enclosure volume and pressures; settings final time, initial/maximum stepsize, and the export-time absolute window.

### What stays canonical

- **Expressions and callables** (`lambda t:`, `ufl` spatial/conditional text, and pressure expressions) are never rewritten. The editor shows an “expression is SI” hint whenever a quantity has a display preference.
- **Per-species dictionaries** have no single numeric unit, so they stay in the canonical unit with an explicit note.
- **Solubility and other non-mappable units** are not converted.
- **Comma-separated lists** such as export times and stepsize milestones stay in SI seconds; single-value time fields follow the hours/seconds preference.

Because the preference lives in `FestimState.displayUnits` and code generation ignores it, opening a project with millimetres, bar, or hours selected produces exactly the same saved numbers and Python as opening it with SI selected.

---

## Coordinate Systems

The Mesh tab’s **Coordinate system** picker sets the assumption used by integration and derived quantities. A guide next to the picker shows the axis sketch and the integration weight.

| Choice          | Dimension rule    | Coordinates            | Integration weight                      |
| --------------- | ----------------- | ---------------------- | --------------------------------------- |
| **Cartesian**   | Any 1D/2D/3D mesh | `x`, `x[0]`–`x[2]`     | 1                                       |
| **Cylindrical** | 1D or 2D only     | `x[0] = r`, `x[1] = z` | `2πr` (1/(2πr) per unit mesh measure)   |
| **Spherical**   | 1D only           | `x[0] = r`             | `4πr²` (1/(4πr²) per unit mesh measure) |

Cylindrical quantities are per unit axial length, and radial vertices must be non-negative. Validation reports a spherical 2D/3D mesh, a cylindrical 3D mesh, or a negative radius with a fix suggestion; the guide explains the assumption but never replaces that validation.

### Derived exports outside Cartesian

`TotalVolume`, `AverageVolume`, `MaximumVolume`, `MinimumVolume`, `TotalSurface`, `AverageSurface`, `MaximumSurface`, `MinimumSurface`, and `CustomQuantity` are implemented for Cartesian meshes only. **`SurfaceFlux` is the sole derived quantity allowed on a cylindrical or spherical mesh.** The Exports tab shows the coordinate guide and disables the other derived quantities when the case is non-Cartesian; use a **Profile1D** or a field export (`SpeciesExport`, `TemperatureExport`, `CustomFieldExport`, `ReactionRateExport`) for the rest.

---

## CAD Unit Scale

FESTIM geometry is always in metres. When nuke-cad hands a mesh to FESTIM, the handoff scales the CAD coordinates by the document unit:

| CAD document unit         | Metre scale |
| ------------------------- | ----------- |
| mm                        | ×0.001      |
| cm                        | ×0.01       |
| m                         | ×1          |
| no declared unit (legacy) | ×0.01       |

The **From CAD** section on the Mesh tab shows this note next to the handoff actions. Mesh-size fields in the CAD dialog stay in CAD model units; they are not display-unit fields. Review the imported mesh and the generated XDMF before running, especially when a CAD file was authored without explicit units.

---

## Related Guides

- [Simulation Dashboard](simulation-dashboard.md) — the full tab reference.
- [Getting Started](getting-started.md) — build and run a first 1D case.
- [Coverage and Limitations](coverage.md) — the FESTIM class boundary.
