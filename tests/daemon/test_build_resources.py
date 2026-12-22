import json
from pathlib import Path

import jsonschema
import pytest
from nanomuckd.build_resources import apply_cpu_limits


def test_limits_preserve_decks_and_corners():
    config = {
        "STA_THREADS": 1,
        "STA_CORNERS": ["slow", "fast"],
        "KLAYOUT_DRC_OPTIONS": {"workers": 1, "decks": "all"},
    }
    apply_cpu_limits(config, {"staWorkers": 3, "klayoutWorkers": 2, "threads": 12})
    assert config["STA_THREADS"] == 3
    assert config["STA_CORNERS"] == ["slow", "fast"]
    assert config["KLAYOUT_DRC_OPTIONS"] == {"workers": 2, "decks": "all"}
    assert config["KLAYOUT_ANTENNA_OPTIONS"]["workers"] == 2


def test_defaults_unchanged():
    config = {"STA_THREADS": 1}
    apply_cpu_limits(config, {})
    assert config == {"STA_THREADS": 1}


@pytest.mark.parametrize(
    "resources",
    [
        {"threads": 0},
        {"threads": 257},
        {"threads": 1.5},
        {"klayoutWorkers": 33},
        {"staWorkers": -1},
        {"gpu": True},
    ],
)
def test_invalid_resource_settings_rejected(resources):
    schema = json.loads((Path(__file__).parents[2] / "schemas/project.schema.json").read_text())
    with pytest.raises(jsonschema.ValidationError):
        jsonschema.validate(resources, schema["properties"]["asic"]["properties"]["resources"])
