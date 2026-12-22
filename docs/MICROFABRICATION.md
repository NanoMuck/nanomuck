# Microfabrication workspace — process, exploratory device and mask review

## Scope

Phase A implements versioned process metadata and inspection. The next implemented
slices add a single-layer thin-film resistor generator, live geometry inspection,
KLayout width/spacing checks and actual GDS **review** exports. These are exploratory,
not a lab-qualified process, production mask flow, manufacturing signoff or cleanroom
authorization. A CMOS PDK is not a substitute for a university lab process.

## Start

Create a project from the sample **Thin-film Resistor Lab**; its guide leads through every step. Or create an
empty project, search (Ctrl+Shift+P) for **Microfabrication process** and choose **Create exploratory profile**.
The inspector displays the substrate, bottom-to-top material stack, thicknesses in nm,
GDS layer/datatype assignments, polarity and rules in µm.

Profiles are referenced by `microfabrication.profile` in the portable project file.
Copy the entire project directory to move it. The dedicated JSON Schema is
`schemas/process-profile.schema.json`. Both schema and starter profile are included in
the Windows daemon build inputs.

## Knowledge and provenance

- **Unknown**: value is null. Never treated as zero or a valid process limit.
- **Assumed**: explicitly illustrative or provisional; not obtained from the lab.
- **Confirmed**: user records a value and a nonblank reference/document in `source`.
  NanoMuck does not authenticate that reference or infer laboratory approval.

Every fact includes a note and provenance. The starter has no confirmed facts and no
numerical geometry limits. Its candidate substrate and GDS mapping are assumptions.
Confirmed facts do not turn the API's `fabricationApproved: false` into true.

## Material property facts

Each material of the stack may list **property facts**: the electrical and thermal numbers a
calculation needs. The list is optional (profiles written before it existed stay valid) and has
at most one fact per name:

| Name | Canonical unit | Also accepted | May be negative |
| --- | --- | --- | --- |
| `sheet_resistance_ohm_sq` | `ohm/sq` | `kohm/sq`, `mohm/sq` (milliohm) | no |
| `resistivity_ohm_m` | `ohm*m` | `ohm*cm`, `uohm*cm` | no |
| `tcr_per_k` | `1/K` | `ppm/K`, `%/K` | yes |
| `thermal_conductivity_w_mk` | `W/(m*K)` | `W/(cm*K)`, `mW/(m*K)` | no |
| `volumetric_heat_capacity_j_m3k` | `J/(m^3*K)` | `J/(cm^3*K)`, `MJ/(m^3*K)` | no |
| `density_kg_m3` | `kg/m^3` | `g/cm^3` | no |
| `thickness_tolerance_nm` | `nm` | `um` | no |

A fact is `{name, value, unit, status, source, note}` and follows the profile's honesty rules:
**unknown** has a null value, **assumed** is a provisional number (give it a source, for
example `teaching assumption`), **confirmed** needs a nonblank source. A value must be finite
and, where that is physical, not negative; it must also stay finite, and not collapse to zero,
when converted to the canonical unit (`1e308 g/cm^3` is refused instead of becoming infinity
in a calculation); its unit must come from the list of its name (a wrong unit is refused, never
converted silently). Both `schemas/process-profile.schema.json` and `validate()` enforce this,
with plain-language messages from the code; a hand-edited file with the wrong kind of JSON value
(a list where a unit belongs, an integer with 400 digits) gets the same kind of message, never a
server error.

The starter profile lists all seven facts as **unknown**: it contains no confirmed fact and no
invented number, so a beginner sees exactly what to ask the lab. The property rows appear in the
inspector's fact table and in its unknown / assumed / confirmed counts.

A calculation asks for what it needs with `require_properties(profile, material_ids, names)`
(`microfabrication.py`). It returns the values converted exactly to the canonical units together
with their status, or raises one `MissingFactsError` that names every missing fact at once
(`sensor-metal / thermal_conductivity_w_mk (unknown, no value)`), so the user records everything
in one go. Nothing is defaulted; an assumed value stays labelled assumed in whatever the
calculation produces. `GET /api/v1/microfabrication/properties/catalogue` serves the names,
plain-language descriptions and units for editors.

## Editing and validation

Press **Edit process values** in tab 01. The name of the process, the laboratory and every value become
fields; **Add layer** and **Add mask** add a row in which everything is unknown, and each row can be renamed and
removed. A removed or renamed mask that the saved resistor or test coupon uses is named in a warning. The values that
**MNT workbench > Materials** copied into a layer stand under this layer with their source and can be taken out. Then
press **Save process revision**.

**Edit versioned profile JSON** holds the same draft as text. The saved inspector is refreshed only after validation succeeds. Invalid
schema versions, unknown properties, negative thicknesses/rules, duplicate IDs/mask
assignments, unsupported GDS IDs and confirmation without provenance are rejected.
Saves check the previous SHA-256 to prevent overwriting another editor's changes,
use the existing atomic writer, and enforce project-contained file references.
No file is overwritten when initializing into an existing process-profile path.
These protections do not establish a distributed filesystem lock for external editors.

GET/POST/PUT `/api/v1/microfabrication/profile` inspect, initialize and save respectively.
All use `descriptorPath`; PUT also requires `profile` and `expectedSha256`.
Process metadata is included in project input fingerprints. Overview/Problems show
unconfirmed process knowledge and invalid profiles rather than a fabrication-ready badge.

## Information required before lab-specific design and fabrication

Ask the lab for supported substrates/materials, deposition and pattern transfer,
thickness/tolerance and material properties, width/spacing/alignment rules, mask
format/scale/polarity, alignment marks, pads, packaging, measurement equipment, training,
supervision, access and cost. A lab-approved document should be versioned and cited in
the profile. Do not fill gaps with SKY130 rules or guessed equipment capabilities.

## Implemented next slices (exploratory B/C)

Choose the sample **Thin-film Resistor Lab** under **Examples**, or add a process
profile to an empty project. The window has four tabs: **01 · Process profile**, **02 · Device & mask
review**, **03 · Test coupon array** and **04 · MNT workbench**. The samples Optical Filter Lab, Pressure Sensor Lab and
Nanowire Sensor Lab work in the fourth one ([MNT workbench](mnt/README.md)).
**Edit process values** provides ordinary controls for values, status, sources and notes;
saving a change raises the revision by itself. Unknown dimensions stay null. A value that is no longer
unknown starts empty and must be filled in before you can save. Advanced JSON remains
available to extend the material/rule arrays. Unsaved edits cannot silently switch
sections or close the workspace.

The Device section generates a connected serpentine and two pads with editable width,
gap, leg length/count, pad size and contact leads. Dimensions are on a 1 nm geometry
grid, which is **not** a lab-approved manufacturing grid. KLayout merges the geometry;
the vector preview comes from those same polygons, not a stock PNG. Zoom/scroll to
inspect it; select a failed check to see its location.
While a size cannot be used, the last drawing stays, pale, with the reason over it;
saving and exporting wait until the drawing fits the numbers again.

Only the rules with IDs `minimum-width` and `minimum-gap` execute KLayout checks.
Unknown rules and all other rules are **not run**. Assumed rules with no findings are
**review**, never passed. A confirmed rule can pass its specific geometry check; this
does not establish process qualification. At most 200 location markers per check are
displayed; the full finding count is retained.

Save the device with a changed revision before exporting. **Export review package**
checks the current profile/device hashes and writes a new run directory containing
actual `device.gds`, full process/device snapshots and check results in `review.json`,
`device.json`, and `sha256.json`. Failed checks are deliberately allowed in exploratory
exports for debugging and lab discussion and remain visible in the report. Export
means file creation succeeded, not that the device passed signoff. Layer/datatype must
be recorded; assumed assignments are retained as assumptions, never silently approved.
Polarity is not inverted and no exposure scale transformation is applied.

Outputs appear in Results library and run history, survive project reopening, and
report **review** rather than a fabrication pass in Overview. Input changes mark prior
results stale. Width/spacing violations also appear in Problems. **Open GDS in native
KLayout** uses the existing embedded-native runtime when configured, without assigning
a CMOS PDK to the device.

Geometry is implemented through the official [KLayout Layout API](https://www.klayout.de/doc-qt5/code/class_Layout.html)
and [Region checks](https://www.klayout.de/doc-qt5/code/class_Region.html).
The daemon uses the cross-platform `klayout` Python package; reinstall development
dependencies with `.venv/Scripts/python -m pip install -e ".[dev]"` on Windows.
The Windows build collects KLayout and includes the schemas and the sample.

## Test coupon arrays

Arrays of resistor variants with a measurement map and recorded review packages: see [THIN_FILM_COUPONS.md](THIN_FILM_COUPONS.md).

## Review packages are deterministic and describe themselves

Identical inputs give byte-identical GDS: the exports write GDSII without the modification
and access timestamps KLayout would otherwise stamp into every library and cell record (they
are written as zero) and with a fixed library name (`NANOMUCK`). Two exports of the same
profile, device or coupon therefore have the same SHA-256 whenever and wherever they run (the
same KLayout version; the version is recorded). A test exports twice, a second apart, and
compares hashes; on 2026-11-23 the coupon package and a device GDS were also written by three
separate processes with different `PYTHONHASHSEED` values on Windows (KLayout 0.30.12) and every
file had the same SHA-256. Bytes written by a different KLayout version, or on another operating
system, were not compared. JSON files in a package are written with LF line ends on every
platform.

A package says how it was made. `review.json` of a device **and** of a coupon run holds the
process profile snapshot (material property facts included), the hashes of the profile and
device or coupon files it was made from, and a `recipe` (format, library name, top cell, layer
and datatype, database unit, "timestamps not written", polarity "as drawn", exposure scale "none
applied", KLayout version). A coupon run's `geometry-checks.json` is covered by `sha256.json`
together with the GDS, `review.json` and `measurements.csv`; `sha256.json` never lists itself.
A coupon package contains nothing that varies between runs, so all of its files are identical
for identical inputs (a device package contains its run identifier in `review.json`).

Run names tell the two exports apart: *Exploratory single-device mask review export* and
*Exploratory coupon mask review export* (the generic kind label in `run_names.py` and
`overview.py` is unchanged; the name is stored in each run's `job.json`, so the Runs list,
Results library, Overview and Problems all show the same words; runs recorded earlier are named
from their stage when the project is opened).

## Measurements: import, immutable datasets and comparison with the estimate

**Where it is.** Tab **03**, below the table of the devices: **Read measured values**. Choose a CSV file of
the project folder or paste its text. **Check** names every problem with its line and writes nothing;
**Read in** keeps the file as it is. The list below has everything that was read in. **Compare with the
estimate** there shows each device with its measured and expected resistance and a remark in words. Readings of
the sheet resistance itself (four-point probe) stand in a table of their own, the first 100 one by one. **Use this
value in the process profile** writes the sheet resistance of all resistance readings together into a layer, as
assumed, and compares again. If you save the coupon while a comparison is open, the window says that the comparison
is old; press **Compare again**. The single resistance rows are in the answers of the routes at the end of this section.

After an authorized fabrication the lab measures the coupon (NanoMuck controls no
instrument). This part brings the numbers back, keeps them exactly as supplied and says how far
they are from the coupon's first-order estimate. It is exploratory: it does not qualify the
process and never changes `fabricationApproved`.

**Workflow.** (1) Save the coupon; give its devices a sheet resistance and a source if you want
an estimate to compare with. (2) Export the review package. Its `measurements.csv` is the
*template*: hand a copy to the lab and keep the original (the package checksums cover it).
(3) Read the filled-in copy in: paste its text or choose a file of the project. (4) Compare.
(5) Optionally adopt the fitted sheet resistance as an *assumed* value of a material.

**The file.** CSV, UTF-8 (a byte-order mark is fine), comma or semicolon delimited (detected
from the header), LF or CRLF. The first row names the columns (case does not matter):

| Column | Required | Meaning |
| --- | --- | --- |
| `device_id` | yes | A device of the saved coupon (`R01` ...). Case-sensitive |
| `quantity` | yes | `resistance`, `sheet_resistance`, `voltage`, `current` or `temperature` |
| `value` | yes | A finite number in `unit`. A point is always the decimal separator; a decimal comma only when the delimiter is `;` |
| `unit` | yes | resistance and sheet resistance: `ohm`, `kohm`, `Mohm`, `mohm` (milliohm); sheet resistance may also end in `/sq`; voltage `V`, `mV`; current `A`, `mA`, `uA`; temperature `C`, `K` |
| `uncertainty` | yes | Absolute, in the unit of `value`, greater than zero: the instrument's stated uncertainty (at least its resolution). It weights the fit |
| `instrument` | yes | Name or model of the measuring instrument |
| `sample_id` | yes | The physical sample measured |
| `temperature_c` | column yes, cell may be blank | Sample temperature in degC; blank is recorded as *not recorded* |
| `calibration_ref` | column yes, cell may be blank | Calibration certificate or reference; blank is recorded as *not recorded* |
| `operator`, `notes` | optional | Free text |

The template's map columns (`pad_a_x_um`, `pad_a_y_um`, `pad_b_x_um`, `pad_b_y_um`,
`estimated_resistance_ohm`) are ignored, never trusted as data; any other extra column is
ignored with a warning and stays in the preserved raw file. The case of the prefix matters
(`mohm` is milliohm, `Mohm` megaohm), Greek omega and a micro sign are understood, a kelvin
reading is offset by 273.15 and its uncertainty is not (a kelvin is a degree), and values are
converted with exact decimal arithmetic. Template rows left without any measurement data are
skipped and listed, never invented.

**What is refused.** The whole file, with nothing written, when any row has: a non-finite
number (`nan`, `inf`, a value that overflows), an unknown unit or quantity, a unit that does not
fit its quantity, a negative resistance or a temperature below absolute zero, a missing or
non-positive uncertainty, a missing value, sample or instrument, a duplicate
`(sample_id, device_id, quantity, instrument)`, a device that is not in the coupon (every such
device is listed in the message), a decimal comma in a comma-delimited file, too many or shifted
cells, text that is not UTF-8, a first row that is not comma- or semicolon-delimited (a
tab-separated export is told to be saved as "CSV UTF-8"), a file larger than 64 MB, or more than
100000 data rows (or more than 100000 empty template rows). All problems of the file are
reported together (the count is complete, the first 100 are listed), each with its line, column
and a code; a dry run (`validate`) shows them without importing.

**The dataset.** An accepted import creates `.wafersmith/measurements/<meas-id>/`:

| File | Content |
| --- | --- |
| `raw.csv` | The file exactly as supplied, byte for byte (byte-order mark and line ends included) |
| `dataset.json` | Parsed rows (as supplied and in SI units), SHA-256 and size of the raw file, importer name and version, time of import, the process profile and coupon paths, hashes and revisions at import, the squares of every coupon device then, warnings, skipped rows, earlier datasets with the same raw hash (`schemas/measurement-dataset.schema.json`) |
| `sha256.json` | SHA-256 of `raw.csv` and `dataset.json`, written last (a dataset exists once it does) |
| `fit-<id>.json` | Fit records added by comparisons, each written once |

Files are created exclusively and nothing in NanoMuck ever rewrites them; importing the same
file again makes a new dataset and reports `duplicateOf` (a duplicate is allowed). A failed write
leaves no half dataset. On every read the hashes are checked: a dataset that no longer matches
is shown with the reason, **refused** for comparison and adoption, and the way forward is to
import the corrected file as a new dataset. This detects accidental or unrecorded change; it
does not protect against someone who rewrites the files and their hashes. Datasets live under
`.wafersmith/measurements/` inside the project folder, so copying the whole project folder
keeps them (a bundle of selected files holds only what you select). There is no delete button on
purpose, and the IDE's own file operations protect `.wafersmith`: to discard a dataset imported
by mistake, delete its folder with the operating system's file manager. A profile fact adopted
from it keeps the source text `fit from dataset <id>`, which then names a dataset that is gone,
so change that fact as well.

**Comparison.** `compare` leaves the dataset untouched and answers, for every `resistance` row:
estimated resistance `R = Rs x squares` (squares are the centreline length divided by the width
from the coupon's measurement map), the residual `measured - estimated`, the relative residual
and the residual in units of the stated uncertainty (the estimate itself is taken as exact: its
sheet resistance carries no uncertainty of its own). `Rs` is the coupon device's own sheet
resistance (with its source) when it has one, otherwise the material's `sheet_resistance_ohm_sq`
fact if the profile records an assumed or confirmed one (name the material when several do).
With neither the answer is *no estimate to compare*: nothing is invented, and the fit below is
still computed because it needs only the data and the geometry. Replicates of a device are also
combined per device (weights `1/uncertainty^2`, combined uncertainty `1/sqrt(sum w)`). That
number takes the stated uncertainties at their word and counts instrument uncertainty only, so
each device entry also lists the `samples` and `instruments` involved, the `reducedChiSquared` of
the readings around their combined value and the `uncertaintyWithScatterOhm` (never smaller than
the combined one); `replicatesDisagree` is set, with a caveat, when a reading is more than 3
stated uncertainties from the combined value (two readings of 90 and 130 ohm, each stated as
+-1 ohm, combine to 110 +- 0.71 ohm, and the scatter-inflated uncertainty says 20 ohm), and a
second caveat says when the readings come from different samples or instruments.
`sheet_resistance` rows are compared with `Rs` itself; voltage, current and temperature rows are
stored but not compared (derive a resistance from V and I before import).

The **fit** is a weighted least-squares fit of `R = Rs x squares` through the origin over the
resistance rows: `Rs = sum(w s R) / sum(w s^2)` with `w = 1/uncertainty^2`, standard error
`1 / sqrt(sum(w s^2))` (this takes the stated uncertainties at their word), chi-squared and the
reduced chi-squared on `n - 1` degrees of freedom, and a scatter-inflated error (the standard
error times `sqrt(max(1, reduced chi-squared))`) for when the points scatter more than their
stated uncertainties allow. It is saved as a **fit record** next to the dataset (content-addressed
by the data, the geometry and the algorithm version, so repeating a comparison does not write a
second one) and is never written into the process profile. **Outliers are flagged, never
removed:** with at least three points, a point is flagged when its resistance per square differs
from the weighted median of all of them by more than 3 times its own uncertainty per square (a
median, so one bad point cannot hide itself by dragging the fit); `farFromEstimate` flags
residuals beyond 3 stated uncertainties. If the coupon or the profile changed since the import,
or a device left the coupon, the answer says so.

Every comparison carries plain-language caveats. The main one: **two-terminal measurements
include the probe contacts, the pads and the narrow leads**, which the track-only estimate does
not contain, so a gap between measured and estimated resistance is not by itself a sheet
resistance error; a four-terminal (Kelvin) structure, or devices with different numbers of
squares, is needed to separate them. Missing calibration references or temperatures, a
temperature spread (the estimate has no TCR), repeated readings that disagree, readings of
different samples or instruments combined per device, and an estimate that was itself adopted
from this dataset are called out as well.

**Adopting a fit** is a separate, explicit action. It records an **assumed**
`sheet_resistance_ohm_sq` fact on one material with the source `fit from dataset <id>` and a note
with the standard error, reduced chi-squared and the contact-resistance caveat, through the
profile's own save path (hash protection, validation, a new revision: `0.1.0` becomes `0.1.1`).
It refuses a stale profile hash, a fit that is out of date for the current coupon, and a
**confirmed** existing value (a fit never replaces a confirmation).

**Routes** (`microfab_data_api.py`; `descriptorPath` is the project file):

| Route | Purpose |
| --- | --- |
| `POST /api/v1/microfabrication/measurements/validate` | Dry run of an import: `{ok, problems[], summary, warnings, skippedRows, duplicateOf}` |
| `POST /api/v1/microfabrication/measurements/import` | `{descriptorPath, csvPath or csvText, filename?}` creates a dataset; a rejection is HTTP 400 with `detail` and `problems[]` |
| `GET /api/v1/microfabrication/measurements` | Datasets (newest first) with integrity and fit records, plus incomplete folders under `problems` |
| `GET /api/v1/microfabrication/measurements/{id}` | One dataset, rows paged (`offset`, `limit`) |
| `GET /api/v1/microfabrication/measurements/{id}/raw` | The raw CSV, byte for byte |
| `POST /api/v1/microfabrication/measurements/compare` | `{datasetId, materialId?, rowLimit?}` residuals, devices, fit record, caveats |
| `POST /api/v1/microfabrication/measurements/adopt-fit` | `{datasetId, fitId, expectedSha256, materialId?, revision?}` |
| `GET /api/v1/microfabrication/properties/catalogue` | Material property vocabulary |

Measured on the development machine (Windows 11, Python 3.13, 2026-11-23, other jobs running at
the same time) with a 100000-row file of 6.2 MB, the limit: parsing takes about 1.1 s, a full
import about 9 s (most of it validating the 47 MB `dataset.json` against its schema), listing
the datasets or reading a page of rows about 0.3 s, a comparison about 1.5 s with the answer cut
to 5000 rows (`rowLimit`; a 4.8 MB answer) and 2.4 s with `rowLimit` 100000 (an 85 MB answer).
The first comparison also writes the fit record of all 100000 points (36 MB). Time and disk use
grow linearly with the rows; a coupon file has tens of them.

## First-order electrical estimate (not simulation)

Supply a sheet resistance in Ω/□ and its explicit source or assumption. The workspace
estimates `R = Rs × Lcentreline / width`, including the narrow contact leads. The value
is unknown until supplied. This ignores pad spreading, corner corrections, contact
resistance, heating, material variation and TCR. It is not a temperature-sensor
calibration, electrothermal simulation, FEM result or fabrication-qualified prediction.
The sheet resistance may also be recorded as a material property fact (above); a comparison with
measurements uses a coupon device's own value first and the material's fact otherwise.

## Remaining work and gates

- Measurements: Kelvin (four-terminal) and van der Pauw structures to separate contact
  resistance from the film, a fit with a contact-resistance offset, temperature correction with
  a sourced TCR, comparison of voltage/current/temperature rows, and instrument connectors
  (real equipment control needs explicit settings, limits and human supervision). Nothing has
  been fabricated and measured with this workflow yet: the comparison code is tested with
  hand-computed numbers and synthetic files, not with a real coupon, so no prediction has been
  validated against a measurement.
- Lab-specific process, materials and rule deck, approved by the actual laboratory.
- Multi-layer devices, alignment/overlay, polarity and mask-writer exposure transforms.
- FEM/electrothermal models with sourced material properties and boundary conditions.
- Released MEMS structures, mechanical stress/release rules, packaging and measurement.
- Laboratory access, training, safety review, cost and explicit fabrication authorization.

These require actual process/model inputs; this workflow does not invent them.
