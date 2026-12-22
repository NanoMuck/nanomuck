# Thin-film and MEMS integration roadmap

Planning baseline: 2026-10-11. This document proposes future implementation;
it does not claim these integrations are installed or fabrication-qualified.
See [MICROFABRICATION.md](MICROFABRICATION.md) for current capabilities.

## Product outcome

One workspace for process definition, parametric device design, native mask editing,
geometry verification, physical simulation, circuit integration, lab review and
measurement comparison. Reuse established tools rather than implementing competing
layout editors or numerical solvers. Start with unreleased thin-film test structures;
do not require a CMOS PDK or assume university cleanroom access.

Workflow: Process → Device → Masks → Checks → Mesh → Physics → Review → Measurement.
Each step exposes prerequisites, parameters with units, actual execution logs,
reopenable outputs and input freshness. A successful solver run is not lab approval.

## Tool choices

| Role | Choice | Integration decision |
| --- | --- | --- |
| Layout, GDS and geometry checks | KLayout | Keep existing Python geometry engine and embedded native viewer/editor. |
| Reusable parametric components | gdsfactory | Optional isolated adapter; test a resistor/pad round trip before committing to its dependency stack. |
| Existing research generators | PHIDL | Later import bridge for user-authored designs, not a second mandatory component engine. |
| Mesh generation | Gmsh | Versioned CLI/Python adapter with named physical regions and boundaries. |
| Electrical/thermal/mechanical FEM | Elmer FEM | External solver through existing Linux/WSL runtime; inspect native tools as needed. |
| Circuit-level models and excitation | ngspice | Reuse existing adapter; derive compact models only from validated simulation/measurement data. |
| Results | Existing IDE results framework | Add interactive mesh/field views, plots and measurement comparisons; native viewer fallback. |

Do not install every package into the desktop daemon. Keep heavy optional tools in
separate version-pinned runtimes, report capabilities/version compatibility and
provide repair actions. Review upstream licenses, dependencies, source obligations
and notices before redistributing any binaries; Apache-2.0 IDE licensing does not
relicense external tools. Keep all required learning workflows usable without paid
services. User Python generators execute code: inspect/trust explicitly and never
auto-execute imported scripts merely to preview a project.

## Existing foundation (exploratory)

- Versioned process profiles with provenance and unknown/assumed/confirmed values.
- Connected single-layer resistor and pads, KLayout width/spacing checks.
- First-order sheet-resistance estimate and real GDS review packages.
- Common run history, hashes, staleness, Problems and embedded KLayout boundaries.

Not yet implemented: general component integration, multilayer mask manufacturing
preparation, FEM, calibrated electrothermal models or released MEMS qualification.

## Milestone 1 — dependable resistor test coupon

Extend the existing generator with straight/meander resistors, four-terminal Kelvin
contacts, labeled parameter arrays and sheet-resistance test structures. Preserve
the exact geometry-to-export connection. A test coupon contains multiple device
dimensions with stable IDs, pads and a measurement map; supported materials remain
process inputs, not assumed available in any lab.

Add gdsfactory adapter evaluation, imported GDS inspection, consistent ports/units,
component settings, cell hierarchy and native-edit reconciliation. External edits
must never silently overwrite parametric source: import as a new revision and mark
it detached from its generator unless regeneration equivalence is established.

Done when: analytic resistance fixtures, disconnected geometry detection, GDS
read-back, port/hierarchy preservation, rule-failure navigation and restart/reopen
tests pass. Include an understandable resistor-array example and measurement sheet.

## Milestone 2 — actual process and multilayer mask preparation

Extend profiles for deposition/pattern-transfer steps, material property sources,
thickness tolerances, contact openings, manufacturing grid, enclosure/overlap rules,
alignment budget, layer order, polarity, writer scale and permitted substrate area.
Unknown facts must block dependent checks, not take guessed defaults.

Add multilayer resistor/contact-pad structures, alignment/vernier/test marks,
die labels and coupon placement. Execute only supported rules; list all omitted
checks. Separate design geometry from exposure geometry: transforms and polarity
require explicit lab settings, a bounded exposure field and preview/read-back checks.

Done when: known good/bad rule fixtures pass, multilayer registration is tested,
mask polarity/scale transformations are verified, and a deterministic review package
contains masks, layer map, process revision, tool versions, recipe and checksums.
An actual lab reviews its own profile before a manufacturing submission is offered.

## Milestone 3 — Gmsh + Elmer electrothermal integration

Build simulation geometry from mask polygons AND the material stack, not GDS alone.
Start with a supported substrate resistor/heater. Name film, substrate, terminals,
interfaces and ambient boundaries consistently through meshing and solving.
Choose volumetric versus thin-layer approximation explicitly; extremely thin films
must not produce misleading meshes or unnoticed aspect-ratio failures.

Expose conductivity/resistivity, temperature dependence, thermal conductivity,
heat capacity, density, contact resistance, substrate dimensions, applied voltage
or current, ambient temperature and heat-transfer conditions with sources and units.
Implement electrical conduction and Joule-heating coupling, then transient thermal
response. Missing properties or boundary conditions block solving.

Show potential, current density, temperature, dissipated power, peak values and
time traces inside the IDE, with legends/units, selectable regions, cross-sections
and mesh visibility. Reports include solver convergence, residuals, mesh refinement
and conservation checks. Raw mesh/solver output is also reopenable.

Done when: straight-resistor electrical and simple heat-transfer benchmarks meet
predeclared tolerances, mesh-refinement studies are recorded, failed/non-converged
runs are rejected as evidence, and a real end-to-end heater example runs in CI or
an explicitly documented tool-enabled integration environment.

## Milestone 4 — sensing, sweeps and circuit integration

Add temperature-sensor exploration with sourced TCR/calibration, heater setpoint
studies, geometry/material/ambient sweeps and statistical tolerance studies. Clearly
distinguish supplied distributions from invented examples; process correlations
and valid ranges must be explicit.

Export a validated lumped electrical/thermal model for ngspice; begin with one-way
model exchange, not a claimed universal bidirectional co-simulator. Compare FEM,
compact model and measurement curves; mark model validity ranges. Demonstrate
external readout/control electronics before assuming monolithic CMOS integration.

Done when: deterministic sweeps, invalid-input limits, compact-model error bounds
and statistical reproducibility tests pass. Examples: heater, temperature-sensitive
resistor and a resistor sensor with circuit readout.

## Milestone 5 — released MEMS, only with a supported process

Extend to a cantilever, then bridge/membrane examples. Require elastic properties,
residual stress, anchors, release/undercut method, film-stack compatibility and
packaging assumptions. Add mechanical static/modal models first; electrostatic
actuation, contact, pull-in and fluid damping are separate validated capabilities.
Do not treat a successful geometry export as a feasible release process.

Done when: analytical beam/modal benchmarks and mesh convergence pass, process
release constraints are checked and documented, and the laboratory agrees to the
specific device/process. Specialized nonlinear models need their own validation.

## Milestone 6 — fabrication handoff and measured validation

Separate exploration exports from laboratory submission packages. Provide mask
inspection, process traveler, sample IDs, review notes, checksums, measurement plan
and recorded approval evidence. Software cannot grant cleanroom authorization.

Import measurement tables with explicit units, instrument metadata, uncertainty,
calibration, sample/device identity and raw-file provenance. Preserve immutable
measurements and version fitted material/model parameters. Add instrument connectors
only after offline imports work; real equipment control requires explicit settings,
limits and human supervision.

Done when: an approved test coupon is fabricated and measured, predictions versus
measurements are published with uncertainties, and a second person reproduces the
design/export/review workflow. This is the strongest completion milestone.

## Shared architecture and UI requirements

Reuse `.sbproj`, runtime abstraction, job/events APIs, Results library and Problems.
Proposed new schemas: material properties, simulation setup and measurement dataset.
Proposed adapters: `daemon/nanomuckd/adapters/{gdsfactory,gmsh,elmer}.py`.
Proposed components: material inspector, simulation setup and field-results viewer.
These paths describe planned files, not existing integrations.

Every run snapshots geometry, process, materials, boundary conditions, tool versions
and settings into `.wafersmith/runs/<id>/`; cancel/timeouts and resource limits
must work. Changing any input invalidates dependent evidence. Reopening results
never starts generation, meshing, solving or fabrication operations.

Use one workflow navigator, a unit-aware inspector and a large central workspace.
Support mask/mesh/field plots side by side, hideable panels, saved layouts and native
full screen. Persistent geometry/region IDs enable selection between masks, mesh,
plots and reports only where the mapping is actually available. Disabled actions
must explain the missing prerequisite and offer the relevant setup page.

## Priority and scope

Next implementation slice: finish the resistor coupon/library workflow and runtime
capability checks. Then implement ONE benchmarked heater chain before generalizing.
Lab information collection can proceed alongside development. Do not delay existing
digital releases for the whole roadmap or interrupt active ASIC/PVT jobs to install
new tools. Keep each milestone runnable, tested and separately releasable.

Completion means a reproducible supported workflow, not support for every MEMS
device, every material or every fabrication facility. Until actual process approval
exists, keep the current exploratory `fabricationApproved: false` semantics.

## Primary references

- [KLayout geometry/DRC](https://www.klayout.org/downloads/master/doc-qt5/manual/drc_basic.html)
- [gdsfactory project](https://github.com/gdsfactory/gdsfactory)
- [PHIDL project](https://github.com/amccaugh/phidl)
- [Gmsh manual and APIs](https://gmsh.info/doc/texinfo/)
- [Elmer FEM official repository, models and licensing](https://github.com/ElmerCSC/elmerfem)
- [ngspice documentation](https://ngspice.sourceforge.io/docs.html)
