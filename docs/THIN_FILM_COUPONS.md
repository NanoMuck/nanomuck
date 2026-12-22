# Resistor test coupons

This is the first isolated slice of [the thin-film roadmap](THIN_FILM_MEMS_ROADMAP.md).
It generates real hierarchical KLayout GDS for nine two-terminal serpentine resistors
with different widths and leg counts, annotation IDs and a pad-coordinate measurement
table. It is a review/teaching tool, not a lab-qualified manufacturing recipe.

## In the IDE

Open a project with a process profile (for example the **Thin-film Resistor Lab**
template), search (Ctrl+Shift+P) for **Microfabrication process** and choose
**03 · Test coupon array**.

1. The array starts as the nine teaching variants (widths 5/10/20 µm × 2/4/6 legs) on the
   profile's first mask. Edit columns, separation between devices, the mask, the label
   layer, the coupon-wide sheet resistance and its source, and each device's ID and
   dimensions; **Add device** / **Remove** change the list (1 to 64 devices).
2. The preview updates as you type: the merged mask geometry with device IDs, the profile's
   width/gap rules checked on the **whole array** (so devices placed too close to each other
   are found, not only gaps inside one resistor; click a finding to highlight it), and the
   measurement map: pad A/B centres in µm, squares and the first-order estimate.
3. **Save coupon** writes `process/coupon.json` and references it from the project file
   (`microfabrication.coupon`). The GDS layer and datatype are taken from the process
   profile's mask assignment; a value typed into the file is replaced. A mask without a
   recorded layer and datatype cannot be used. A changed coupon gets the
   next revision by itself; a higher one that you type is kept.
4. **Export review package** creates a new run `.wafersmith/runs/microcoupon-<id>/`
   (never an existing or caller-chosen directory) with `coupon.gds`, `measurements.csv`,
   `review.json`, `geometry-checks.json` (the rule results) and `sha256.json`, which
   covers the other four. `review.json` embeds the process profile snapshot (a device run
   does the same) and the hashes of the profile and coupon files it was made from. The run
   is named *Exploratory coupon mask review export* (a single device's is *Exploratory
   single-device mask review export*) and appears in **Runs**, the **Results
   library** (**Show in Results** opens it there), and the Overview as *review required*;
   it becomes *out of date* when the profile or coupon changes. A failing geometry check
   does not block the export; it is recorded in the run log and `geometry-checks.json`,
   and listed in Problems. The GDS is written without timestamps and with a fixed library
   name, and the whole package contains nothing that varies between runs: exporting the
   same profile and coupon twice gives identical files (the same SHA-256 for each).

API (local daemon): `GET/PUT /api/v1/microfabrication/coupon`,
`POST /api/v1/microfabrication/coupon/preview`, `POST /api/v1/microfabrication/coupon/export`
(takes the expected profile and coupon SHA-256; no output path). Existing single-device
projects are unchanged; `microfabrication.coupon` is optional.

## After fabrication: measure, import, compare

`measurements.csv` of the package is the **measurement template**. Its first six columns are
the measurement map (`device_id`, the pad A and B centres in µm, and the first-order estimate
when a sheet resistance is set); the rest are the columns the measurement importer reads:

```
quantity,value,unit,uncertainty,instrument,temperature_c,calibration_ref,sample_id,operator,notes
```

Each row is prefilled with `quantity=resistance` and `unit=ohm`. Give the lab a **copy**; the
original stays as exported so `sha256.json` remains true. Fill in `value`, `uncertainty` (the
instrument's stated absolute uncertainty, in the unit of the value), `instrument` and
`sample_id`, and record `temperature_c` and `calibration_ref` whenever known. Change `unit` to
`kohm` and so on when that is how the value was read. Rows left without any measurement data
are skipped and reported, never invented. Then read the copy in: tab **03**, below the table of
the devices, **Read measured values** (or `POST /api/v1/microfabrication/measurements/import`).
The file is kept byte for byte as an immutable dataset, compared with the coupon's estimate and
fitted. Formats, the rejection list, the statistics and the
caveats (a two-terminal reading contains contact and lead resistance) are in
[MICROFABRICATION.md](MICROFABRICATION.md#measurements-import-immutable-datasets-and-comparison-with-the-estimate).

## Run in the development environment

From the repository root in PowerShell:

```powershell
$env:PYTHONPATH = 'daemon'
.venv\Scripts\python.exe -m nanomuckd.microfabrication_coupon --output work\resistor-coupon-review
```

The output directory must not exist. Choose a new directory for each revision.
For user settings, add `--input path\to\coupon.json`; `teaching_coupon()` provides
the format. Layer 1/datatype 0 and annotation 1/1 are teaching assumptions, not lab
assignments. All devices must reference the same mask ID. The command line does not
read a project process profile or register a run; the IDE does both (above).

Outputs:

- `coupon.gds`: top cell `RESISTOR_COUPON`, nine named device cells.
- `review.json`: settings snapshot, tool version, GDS recipe (format, library name, layers,
  "timestamps not written"), device bounds, pad coordinates, estimates, input fingerprint and
  limitations; fabricationApproved is false. Run from a project (the IDE), it also holds the
  process profile snapshot and the profile and coupon hashes; the command line has no project,
  so it has neither.
- `measurements.csv`: the measurement template: device IDs, pad A/B centres in µm and the
  estimate (blank without a supplied sheet resistance and source/explicit assumption), then
  empty `value`, `uncertainty`, `instrument`, `temperature_c`, `calibration_ref`, `sample_id`,
  `operator` and `notes` columns with `quantity=resistance` and `unit=ohm` prefilled. Earlier
  versions had a single free-form `measured_resistance_ohm` column.
- `geometry-checks.json` (IDE runs only): the profile's width/gap rule results.
- `sha256.json`: fingerprints of the files above (three from the command line, four in the
  IDE). Preserve the original CSV; collect measurements in a separate copy so exported
  checksums remain valid.

The GDS has no timestamps and a fixed library name, and the command-line package contains no
run-specific value, so the same input written twice gives identical files.

Annotation labels are GDS text, NOT exposed polygon lettering. No process DRC or
mask-writer transforms are performed. Test devices are deliberately separated by a
configurable gap, but that is not a laboratory spacing rule. The estimate excludes
contact/pad/corner effects, self-heating, TCR and process variation.

## Intended learning experiment

1. Ask the laboratory which resistor material, substrate and patterning process
   it supports and obtain dimensions, mask format and approval requirements.
2. Choose widths/lengths based on those rules, not the teaching defaults.
3. Inspect the real GDS in KLayout and review mask mappings with the laboratory.
4. After authorized fabrication, measure each labeled sample with suitable equipment
   under supervision and record conditions; no equipment is controlled by this module.
5. Compare resistance scaling across widths and lengths. Two-terminal measurements
   include contacts/leads and do not independently qualify sheet resistance. Import the
   filled-in template (see above): the comparison reports residuals in units of the stated
   uncertainty and a fitted sheet resistance with its standard error, flags outliers without
   removing them, and says so when there is no estimate to compare with.

## Not included

Kelvin four-terminal structures, straight resistor variants, van der Pauw structures,
gdsfactory, meshing and FEM remain future capabilities, not claimed here. Exports are
exploratory review packages: fabricationApproved is always false.
