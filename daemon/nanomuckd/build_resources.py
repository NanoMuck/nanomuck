"""Resource controls change concurrency, never verification decks or corners."""
from __future__ import annotations


def apply_cpu_limits(config: dict, resources: dict) -> None:
    if "staWorkers" in resources:
        config["STA_THREADS"] = resources["staWorkers"]
    if "klayoutWorkers" in resources:
        for key in ("KLAYOUT_DRC_OPTIONS", "KLAYOUT_ANTENNA_OPTIONS", "KLAYOUT_DENSITY_OPTIONS"):
            config[key] = {**config.get(key, {}), "workers": resources["klayoutWorkers"]}
