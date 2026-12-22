from __future__ import annotations

import csv
import json
import math
import random
import re
import statistics
from collections import Counter
from copy import deepcopy
from pathlib import Path

from nanomuckd import pdks
from nanomuckd.adapters import waveform_checks
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.verilator import SimulationFailed
from nanomuckd.models import Job, JobArtifact, ProjectInfo


class MonteCarloAdapter(NgSpiceAdapter):
    """Seeded native ngspice trials with explicit tolerance or PDK variation."""

    async def run(self, job, project, cancel, on_stage, on_log):
        config = project.descriptor.get("monteCarlo")
        analog = project.descriptor.get("analog")
        if not config or not analog or not analog.get("netlist"):
            raise SimulationFailed(
                "Monte Carlo needs monteCarlo settings and a saved analog netlist."
            )
        root = Path(project.root)
        source_path = self.projects._inside_root(project.root, analog["netlist"])
        source = source_path.read_text(encoding="utf-8")
        if re.search(r"(?im)^\s*\.(control|include|lib)\b", source):
            raise SimulationFailed(
                "Monte Carlo bench must be self-contained; declare the PDK in analog.pdk."
            )
        variation = config.get("variation", "tolerance")
        if variation != "tolerance":
            try:
                pdks.check_variation(analog.get("pdk"), variation, analog.get("corner", "tt"))
            except ValueError as error:
                raise SimulationFailed(str(error)) from error
        parameters = config.get("parameters", {})
        patterns = {}
        for name in parameters:
            pattern = re.compile(
                rf"(?im)^[ \t]*\.param[ \t]+{re.escape(name)}[ \t]*=[ \t]*\S+[ \t]*$")
            if len(pattern.findall(source)) != 1:
                raise SimulationFailed(
                    f"Define exactly one standalone .param {name}=value in the bench."
                )
            patterns[name] = pattern
        rng = random.Random(config["seed"])
        run_dir = root / ".wafersmith" / "runs" / job.id
        run_dir.mkdir(parents=True, exist_ok=True)
        records = []
        example_wave = None
        about: dict[str, dict] = {}
        inside: Counter[str] = Counter()
        for index in range(config["samples"]):
            if cancel.is_set():
                return []
            sample_source = source
            draws = {}
            for name, specification in parameters.items():
                if specification["distribution"] == "normal":
                    value = rng.gauss(specification["mean"], specification["sigma"])
                else:
                    value = rng.uniform(specification["minimum"], specification["maximum"])
                if not math.isfinite(value):
                    raise SimulationFailed("Parameter sampling produced a non-finite value")
                draws[name] = value
                sample_source = patterns[name].sub(
                    f".param {name}={value:.17g}", sample_source
                )
            sample_seed = rng.randrange(1, 2147483647)
            sample_dir = run_dir / f"sample-{index + 1:04d}"
            sample_dir.mkdir(parents=True, exist_ok=True)
            bench = sample_dir / "bench.cir"
            self.projects._atomic_write(bench, sample_source)
            descriptor = deepcopy(project.descriptor)
            descriptor["analog"].pop("schematic", None)
            # The samples are counted by the measurements; a limit would stop at the first bad one.
            descriptor["analog"].pop("checks", None)
            descriptor["analog"]["netlist"] = bench.relative_to(root).as_posix()
            sample_project = ProjectInfo(
                root=project.root, descriptorPath=project.descriptorPath, descriptor=descriptor
            )
            sample_job = Job(
                id=f"{job.id}/sample-{index + 1:04d}",
                projectRoot=project.root,
                projectName=project.descriptor["name"],
            )
            await on_stage(f"sample {index + 1}/{config['samples']}", None)
            artifacts = await super().run(
                sample_job,
                sample_project,
                cancel,
                on_stage,
                on_log,
                random_seed=sample_seed,
                written_in=analog["netlist"],
                variation=None if variation == "tolerance" else variation,
            )
            if cancel.is_set():
                return []
            waveform = next(a for a in artifacts if a.name == "waveforms.csv")
            if example_wave is None:
                example_wave = waveform
            header, rows = waveform_checks.read_curves(root / waveform.path)
            kind = analog["analysis"]["type"]
            results = [waveform_checks.measure(measurement, header, rows, kind)
                       for measurement in config["measurements"]]
            for result in results:
                if "problem" in result:
                    raise SimulationFailed(f"{result['name']}: {result['problem']}.")
                about[result["name"]] = {
                    "unit": result["unit"], "where": result["where"],
                    "limits": {side: result[side] for side in ("minimum", "maximum")}}
                inside[result["name"]] += result["passed"]
            records.append(
                {
                    "sample": index + 1,
                    "seed": sample_seed,
                    "parameters": draws,
                    "measurements": {result["name"]: result["value"] for result in results},
                    "passed": all(result["passed"] for result in results),
                }
            )
            job.progress = (index + 1) / config["samples"]
        summary = {}
        for measurement in config["measurements"]:
            name = measurement["name"]
            values = [r["measurements"][name] for r in records]
            summary[name] = {
                "mean": statistics.fmean(values),
                "stddev": statistics.stdev(values) if len(values) > 1 else 0,
                "minimum": min(values),
                "maximum": max(values),
                "signal": measurement["signal"],
                "statistic": measurement.get("statistic", "final"),
                **about[name],
                "inside": inside[name],
            }
        report = {
            "seed": config["seed"],
            "variation": variation,
            "samples": len(records),
            "passed": sum(r["passed"] for r in records),
            "summary": summary,
            "records": records,
            "toolVersions": job.toolVersions,
            "corner": analog.get("corner"),
            "note": (
                "Sample pass fraction estimates the declared distributions and models; "
                "it is not a manufacturing yield guarantee."
            ),
        }
        report_path = run_dir / "monte-carlo.json"
        self.projects._atomic_write(
            report_path, json.dumps(report, indent=2, allow_nan=False) + "\n"
        )
        csv_path = run_dir / "samples.csv"
        with csv_path.open("w", encoding="utf-8", newline="") as handle:
            names = list(summary)
            writer = csv.writer(handle)
            writer.writerow(["sample", "seed", "passed", *parameters, *names])
            for record in records:
                writer.writerow(
                    [
                        record["sample"],
                        record["seed"],
                        int(record["passed"]),
                        *record["parameters"].values(),
                        *(record["measurements"][name] for name in names),
                    ]
                )
        job.artifacts = [
            JobArtifact(
                name="monte-carlo.json",
                path=report_path.relative_to(root).as_posix(),
                mediaType="application/json; profile=monte-carlo",
            ),
            JobArtifact(
                name="samples.csv", path=csv_path.relative_to(root).as_posix(), mediaType="text/csv"
            ),
            *([example_wave] if example_wave else []),
        ]
        if missed := len(records) - report["passed"]:
            raise SimulationFailed(f"{missed} of {len(records)} samples are outside the limits; "
                                   "see monte-carlo.json")
        return job.artifacts
