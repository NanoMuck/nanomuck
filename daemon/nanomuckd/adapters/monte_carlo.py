from __future__ import annotations

import asyncio
import csv
import json
import math
import random
import re
import statistics
from collections import Counter
from collections.abc import Awaitable, Callable, Iterable
from copy import deepcopy
from dataclasses import dataclass, replace
from pathlib import Path

from nanomuckd import pdks
from nanomuckd.adapters import waveform_checks
from nanomuckd.adapters.ngspice import NgSpiceAdapter
from nanomuckd.adapters.spice_reason import NO_SIZE, ON_LINE
from nanomuckd.adapters.verilator import CompilerOutput, SimulationFailed, failed
from nanomuckd.failures import Reason
from nanomuckd.models import Job, JobArtifact, ProjectInfo
from nanomuckd.runtime.base import stops_with_run

# How ngspice names a transistor of a kit: m.x7.xm1.msky130_fd_pr__nfet_01v8_lvt
WAY = re.compile(r"m\.(?:\S+\.)?(x[^.\s]+)\.m([^.\s]+)(?=\s|$)", re.I)
MEASURE = re.compile(r"(?:^|\s)([wl])\s*=\s*([-+.\de]+)", re.I)


def _without_spread(error: SimulationFailed, said: list[str], pdk: str) -> SimulationFailed | None:
    """The reason of a stopped run with process spread, when the kit does not vary this size.

    ngspice says the same about a size in the wrong unit; that one keeps its own reason."""
    profile = pdks.NODES[pdk]
    rows = [line.strip() for line in said if line.strip()]
    at = next((index for index, row in enumerate(rows) if NO_SIZE.search(row)), 0)
    if not at or not profile.analog.process_sizes:
        return None
    way = WAY.match(rows[at - 1])
    size = {name.lower(): float(value) for name, value in MEASURE.findall(rows[at - 1])}
    if way and way[2].lower().startswith(profile.family):
        if any(value < 1e-3 for value in size.values()):  # metres, where micrometres are meant
            return None
        told = ", ".join(f"{name}={size[name]:.4g}" for name in "wl" if name in size)
        which = f"{way[1].upper()} ({way[2]}{f', {told}' if told else ''}) is not one of them."
    elif ON_LINE.match(rows[at - 1]) and not (error.reason and error.reason.line):
        which = "A transistor of this circuit has another one."  # some versions name no part
    else:  # a part of the person's own, without its model
        return None
    ended = re.search(r"\((ngspice [^()]*)\)$", str(error))
    return failed(ended[1] if ended else "", replace(
        error.reason or Reason(""), action="settings.monteCarlo",
        message=f"{profile.title} has the process spread only for some sizes. {which}",
        hint=f"{profile.analog.process_sizes} Or choose \"mismatch\" as the kind of variation, or "
             "run the circuit in the five corners."))


def _nothing_varied(records: list[dict], variation: str, parameters: dict) -> str | None:
    """What to say when all samples measured exactly the same: such a run shows no spread."""
    if len(records) < 2 or any(record["measurements"] != records[0]["measurements"]
                               for record in records):
        return None
    look = ("a part of the circuit uses " + " or ".join(f"{{{name}}}" for name in parameters)
            + ", and measure something that depends on it."
            if parameters and variation == "tolerance" else
            "the circuit has parts of the process kit, and measure something that depends on them.")
    return (f"All {len(records)} samples gave exactly the same values, so this run says nothing "
            f"about the spread. Check that {look}")


def _without_beat(samples: list[int]) -> str:
    """Why a report has fewer rows than samples, as a sentence before its note."""
    if not samples:
        return ""
    named = ", ".join(map(str, samples[:10])) + (" and more" if len(samples) > 10 else "")
    return (f"Sample {named} has no regular beat, so it counts as missed and is not in the table "
            "or in the average. " if len(samples) == 1 else
            f"Samples {named} have no regular beat, so they count as missed and are not in the "
            "table or in the average. ")


def _same(one: Path, other: Path) -> bool:
    return one.is_file() and other.is_file() and one.read_bytes() == other.read_bytes()


@dataclass(frozen=True)
class Sample:
    number: int
    seed: int
    parameters: dict[str, float]
    source: str
    folder: Path


Measured = tuple[JobArtifact, list[dict]]  # the curves of a sample, and what they gave
CHECKED = 2  # the samples that run alone, and again in the common run as its check
MARK = "nanomuck-sample"
CURVES = ("waveforms.dat", "phase.dat")
TROUBLE = re.compile(r"\b(?:error|fatal|aborted|singular|too small|no convergence|failed)\b", re.I)
VOLTAGE = re.compile(r"\s*\S+\s+[-+]?[\d.]+(?:e[-+]?\d+)?\s*", re.I)  # of a net, by its name


def _trouble(lines: Iterable[str]) -> set[str]:
    return {said for line in lines if TROUBLE.search(line) and not VOLTAGE.fullmatch(line)
            and (said := line.strip())}


def _in_a_block(source: str, names: Iterable[str]) -> str | None:
    """The first of these .param that stands in a .subckt, where alterparam does not find it."""
    inside = "\n".join(re.findall(r"(?ims)^[ \t]*\.subckt\b.*?^[ \t]*\.ends\b", source))
    return next((name for name in names if re.search(
        rf"(?im)^[ \t]*\.param[ \t]+{re.escape(name)}[ \t]*=", inside)), None)


class MonteCarloAdapter(NgSpiceAdapter):
    """Seeded native ngspice trials with explicit tolerance or PDK variation."""

    @stops_with_run
    async def run(self, job, project, cancel, on_stage, on_log):
        config = project.descriptor.get("monteCarlo")
        analog = project.descriptor.get("analog")
        if not config or not analog or not (analog.get("netlist") or analog.get("schematic")):
            raise SimulationFailed(
                "Monte Carlo needs monteCarlo settings and a circuit: a drawing or a netlist."
            )
        root = Path(project.root)
        run_dir = root / ".wafersmith" / "runs" / job.id
        run_dir.mkdir(parents=True, exist_ok=True)
        # A netlist beside a drawing is a test of its own (the OTA sample has one): it stays first.
        drawn = not analog.get("netlist")
        circuit = analog["schematic"] if drawn else analog["netlist"]
        beside = "" if drawn or not analog.get("schematic") else (
            f", not the drawing {analog['schematic']}")
        await on_log(f"The samples are made from {circuit}{beside}.")
        if drawn:
            source_path = await self.export_drawing(root, project, circuit, analog.get("pdk"),
                                                    run_dir, cancel, on_stage, on_log)
            if source_path is None:
                return []
        else:
            source_path = self.projects._inside_root(project.root, circuit)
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
                raise failed("", Reason(str(error), action="settings.analog")) from error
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
        analysis = analog["analysis"]
        samples = self._draw(config, source, patterns, run_dir)
        records = []
        example_wave = silent_wave = None
        about: dict[str, dict] = {}
        inside: Counter[str] = Counter()
        together: dict[int, Measured] = {}
        usual: set[str] = set()  # what ngspice said that sounds like trouble, in samples it ended

        def measured(sample: Sample, artifacts: list[JobArtifact]) -> Measured:
            wave = next(a for a in artifacts if a.name == "waveforms.csv")
            header, rows = waveform_checks.read_curves(root / wave.path)
            results = [waveform_checks.measure(measurement, header, rows, analysis["type"])
                       for measurement in config["measurements"]]
            for result in results:
                # A sample that does not swing is an answer: it counts as missed.
                if result.get("problem") not in {None, waveform_checks.NO_BEAT}:
                    raise SimulationFailed(f"{result['name']}: {result['problem']}.")
            return wave, results

        def job_of(sample: Sample) -> Job:
            return Job(id=f"{job.id}/{sample.folder.name}", projectRoot=project.root,
                       projectName=project.descriptor["name"])

        async def alone(sample: Sample) -> Measured | None:
            descriptor = deepcopy(project.descriptor)
            descriptor["analog"].pop("schematic", None)
            # The samples are counted by the measurements; a limit would stop at the first bad one.
            descriptor["analog"].pop("checks", None)
            descriptor["analog"]["netlist"] = (
                sample.folder / "bench.cir").relative_to(root).as_posix()
            sample_project = ProjectInfo(
                root=project.root, descriptorPath=project.descriptorPath, descriptor=descriptor
            )
            self._bench(sample)
            for name in CURVES:  # those of a common run that was given up are no answer
                for left in (name, name.replace(".dat", ".csv")):
                    (sample.folder / left).unlink(missing_ok=True)
            await on_stage(f"sample {sample.number}/{len(samples)}", None)
            heard = CompilerOutput(on_log)
            try:
                artifacts = await super(MonteCarloAdapter, self).run(
                    job_of(sample),
                    sample_project,
                    cancel,
                    on_stage,
                    heard,
                    random_seed=sample.seed,
                    written_in=circuit,
                    drawn=drawn,
                    variation=None if variation == "tolerance" else variation,
                )
            except SimulationFailed as error:
                if variation in {"process", "combined"} and (
                        told := _without_spread(error, heard.lines, analog["pdk"])):
                    raise told from error
                raise
            usual.update(_trouble(heard.lines))
            return None if cancel.is_set() else measured(sample, artifacts)

        async def read(sample: Sample) -> Measured:
            self._bench(sample)
            one = job_of(sample)
            artifacts = self._read_back(one, sample.folder, root, analysis, sample.source, circuit,
                                        drawn=drawn)
            return measured(sample, await waveform_checks.finish(
                one, artifacts, sample.folder / "waveforms.csv", analysis, None, sample.folder,
                root, on_log))

        for sample in samples:
            if cancel.is_set():
                return []
            if sample.number == CHECKED + 1 and len(samples) > CHECKED + 1:
                if name := _in_a_block(source, parameters):
                    await on_log(
                        f"{name} stands inside a .subckt. ngspice cannot change it there between "
                        "two samples, so each sample runs alone and loads the models again. It is "
                        f"faster with the .param line of {name} outside of the .subckt.")
                else:
                    together = await self._together(job, analog.get("pdk"), run_dir, samples,
                                                    usual, read, cancel, on_stage, on_log)
                if cancel.is_set():
                    return []
            answer = together.get(sample.number) or await alone(sample)
            if answer is None:
                return []
            waveform, results = answer
            example_wave = example_wave or waveform
            if any(result["value"] is None for result in results):
                silent_wave = silent_wave or waveform
            for result in results:
                about[result["name"]] = {
                    "unit": result["unit"], "where": result["where"],
                    "limits": {side: result[side] for side in ("minimum", "maximum")}}
                inside[result["name"]] += result["passed"]
            records.append(
                {
                    "sample": sample.number,
                    "seed": sample.seed,
                    "parameters": sample.parameters,
                    "measurements": {result["name"]: result["value"] for result in results},
                    "passed": all(result["passed"] for result in results),
                }
            )
            job.progress = max(job.progress or 0, sample.number / len(samples))
        # Every record of the report has all its numbers. The file with all samples is samples.csv.
        everyone = records
        records = [one for one in everyone if None not in one["measurements"].values()]
        silent = [one["sample"] for one in everyone if None in one["measurements"].values()]
        csv_path = run_dir / "samples.csv"
        with csv_path.open("w", encoding="utf-8", newline="") as handle:
            names = list(dict.fromkeys(one["name"] for one in config["measurements"]))
            writer = csv.writer(handle)
            writer.writerow(["sample", "seed", "passed", *parameters, *names])
            for record in everyone:
                writer.writerow(
                    [
                        record["sample"],
                        record["seed"],
                        int(record["passed"]),
                        *record["parameters"].values(),
                        *(record["measurements"][name] for name in names),
                    ]
                )
        # For a look: the numbers, the curves of the first sample and of the first without a beat.
        shown = [
            JobArtifact(
                name="samples.csv", path=csv_path.relative_to(root).as_posix(), mediaType="text/csv"
            ),
            *{one.path: one for one in (example_wave, silent_wave) if one}.values(),
        ]
        if not records:
            job.artifacts = shown
            signals = " or ".join(dict.fromkeys(
                one["signal"] for one in config["measurements"]
                if one.get("statistic") == "frequency"))
            raise SimulationFailed(
                f"No sample has a regular beat in {signals}, so there is no frequency to compare. "
                "Look at the curve: does the circuit start to swing, and does the run hold at "
                f"least {waveform_checks.ENOUGH} equal periods?")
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
        same = _nothing_varied(records, variation, parameters)
        report = {
            "seed": config["seed"],
            "variation": variation,
            "samples": len(everyone),
            "passed": sum(r["passed"] for r in records),
            "summary": summary,
            "records": records,
            "toolVersions": job.toolVersions,
            "corner": analog.get("corner"),
            **{key: value for key, value in analysis.items() if key == "temperature"},
            **({"noSpread": same} if same else {}),
            **({"withoutBeat": silent} if silent else {}),
            "note": _without_beat(silent) + (same or (
                ("Sample pass fraction estimates" if any(
                    value is not None for one in about.values() for value in one["limits"].values())
                 else "No limits are set, so no sample was checked. The spread estimates")
                + " the declared distributions and models; "
                "it is not a manufacturing yield guarantee."
            )),
        }
        report_path = run_dir / "monte-carlo.json"
        self.projects._atomic_write(
            report_path, json.dumps(report, indent=2, allow_nan=False) + "\n"
        )
        job.artifacts = [
            JobArtifact(
                name="monte-carlo.json",
                path=report_path.relative_to(root).as_posix(),
                mediaType="application/json; profile=monte-carlo",
            ),
            *shown,
        ]
        if same:
            await on_log(same)
        for number in silent:
            await on_log(f"Sample {number}: no regular beat found.")
        missed = [f"{count} {what}" for count, what in (
            (len(records) - report["passed"], "are outside the limits"),
            (len(silent), "found no regular beat")) if count]
        if missed:
            said = " and ".join(missed).replace(" ", f" of {len(everyone)} samples ", 1)
            raise SimulationFailed(f"{said}; see monte-carlo.json")
        return job.artifacts

    def _draw(self, config: dict, source: str, patterns: dict[str, re.Pattern],
              run_dir: Path) -> list[Sample]:
        """The numbers of every sample, and its circuit."""
        rng = random.Random(config["seed"])
        samples = []
        for number in range(1, config["samples"] + 1):
            text, draws = source, {}
            for name, specification in config.get("parameters", {}).items():
                if specification["distribution"] == "normal":
                    value = rng.gauss(specification["mean"], specification["sigma"])
                else:
                    value = rng.uniform(specification["minimum"], specification["maximum"])
                if not math.isfinite(value):
                    raise SimulationFailed("Parameter sampling produced a non-finite value")
                draws[name] = value
                text = patterns[name].sub(f".param {name}={value:.17g}", text)
            samples.append(Sample(number, rng.randrange(1, 2147483647), draws, text,
                                  run_dir / f"sample-{number:04d}"))
        return samples

    def _bench(self, sample: Sample) -> None:
        sample.folder.mkdir(parents=True, exist_ok=True)
        self.projects._atomic_write(sample.folder / "bench.cir", sample.source)

    async def _together(self, job: Job, pdk: str | None, run_dir: Path, samples: list[Sample],
                        usual: set[str], read: Callable[[Sample], Awaitable[Measured]],
                        cancel: asyncio.Event, on_stage, on_log) -> dict[int, Measured]:
        """The samples in one start of ngspice, which then loads the models of the kit only once.

        The first ones have run alone and run here again: the others count only when these give the
        same digits, and ngspice says no trouble that it did not say there (``usual``). A sample
        that is missing in the answer has to run alone."""
        first, folder = samples[0], run_dir / "together"
        folder.mkdir(exist_ok=True)
        deck = (first.folder / "simulation.cir").read_text(encoding="utf-8")
        circuit, _, control = deck.rpartition("\n.control\n")
        settings, seed, commands = control.removesuffix("quit\n.endc\n.end\n").partition(
            f"setseed {first.seed}\n")
        curves = [name for name in CURVES if f"wrdata {name} " in commands]
        if not seed or not curves:
            return {}
        steps = []
        for sample in samples:
            place = sample.folder.name
            (folder / place).mkdir(exist_ok=True)
            steps += [f"alterparam {name.lower()}={value:.17g}\n"
                      for name, value in sample.parameters.items()]
            steps += [f"setseed {sample.seed}\n",
                      commands.replace("\nwrdata ", f"\nwrdata {place}/"),
                      f"destroy all\necho {MARK} {sample.number}\n"]
        self.projects._atomic_write(
            folder / "simulation.cir",
            f"{circuit}\n.control\n{settings}{''.join(steps)}quit\n.endc\n.end\n")
        if (startup := first.folder / ".spiceinit").is_file():
            self.projects._atomic_write(folder / ".spiceinit", startup.read_text(encoding="utf-8"))

        ready: dict[int, Measured] = {}
        odd: list[str] = []
        stop = asyncio.Event()
        last = 0  # the sample whose mark was heard last

        async def heard(line: str) -> None:
            nonlocal last
            if not (mark := re.fullmatch(rf"{MARK} (\d+)", line.strip())):
                await on_log(line)
                odd.extend(_trouble(line.splitlines()) - usual)
                return
            if stop.is_set():
                return
            if int(mark[1]) != last + 1:
                stop.set()
                await alone_from(last + 1, f"Sample {last + 1} gave no answer there")
                return
            last += 1
            sample = samples[last - 1]
            made = folder / sample.folder.name
            if odd:
                why = f'ngspice said "{odd[0]}" there'
            elif sample.number <= CHECKED:
                if all(_same(made / name, sample.folder / name) for name in curves):
                    return
                why = f"Sample {sample.number} gave other digits there than alone"
            else:
                try:
                    sample.folder.mkdir(exist_ok=True)
                    for name in curves:
                        (made / name).replace(sample.folder / name)
                    ready[sample.number] = await read(sample)
                    job.progress = sample.number / len(samples)
                    return
                except (SimulationFailed, OSError):
                    why = f"Sample {sample.number} did not end well there"
            stop.set()
            await alone_from(sample.number, why)

        async def alone_from(number: int, why: str) -> None:
            rest = max(number, CHECKED + 1)
            await on_log(f"{why}, so " + (f"the samples from {rest} on run alone."
                                          if rest < len(samples) else f"sample {rest} runs alone."))

        async def pass_on() -> None:
            await cancel.wait()
            stop.set()

        # Line by line, so that the progress is seen. Without stdbuf nothing is lost but time.
        kit = self._ngspice(pdk)
        at = kit.index(self.executable)
        command = [*kit[:at], "stdbuf", "-oL", *kit[at:], "simulation.cir"]
        await on_log(f"Samples {CHECKED + 1} to {len(samples)} run in one start of ngspice, which "
                     f"saves the time to load the models. The first {CHECKED} samples run there "
                     "again, as a check.")
        await on_stage(f"samples {CHECKED + 1} to {len(samples)}", command)
        watch = asyncio.create_task(pass_on())
        try:
            await self.runtime.run(command, folder, heard, stop)
        finally:
            watch.cancel()
        if not stop.is_set() and not cancel.is_set() and last < len(samples):
            await alone_from(last + 1, "ngspice ended there too early")
        return ready
