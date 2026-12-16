"""Translate explicit Normal when KT's empty patch inherits a priority tier."""

from copy import deepcopy
import hashlib
import json

from kohakuterrarium.llm.presets.store import load_presets
from kohakuterrarium.llm.profiles.resolve import create_preset, get_profile
from kohakuterrarium.studio.identity.llm.profiles import get_preset_definition


def _normal_name(preset):
    encoded = json.dumps(["normal", preset.name, preset.to_dict()], sort_keys=True)
    return "workbench-" + hashlib.sha256(encoded.encode()).hexdigest()[:20]


def normal_selector(selector):
    base, _, suffix = selector.partition("@")
    if "speed=normal" not in suffix.split(","):
        return selector
    preset = get_preset_definition(base)
    if not preset or preset.variation_groups.get("speed", {}).get("normal") != {}:
        return selector
    if "priority" not in (preset.service_tier, preset.extra_body.get("service_tier")):
        return selector
    # Keep the original preset intact and retain all other variation groups.
    normal = deepcopy(preset)
    normal.name = _normal_name(preset)
    if normal.service_tier == "priority":
        normal.service_tier = ""
    if normal.extra_body.get("service_tier") == "priority":
        normal.extra_body.pop("service_tier")
    if get_profile(normal.name, normal.provider) is None:
        create_preset(normal)
    return f"{normal.provider}/{normal.name}@{suffix}"


def display_selector(selector):
    base, sep, suffix = selector.partition("@")
    provider, _, name = base.partition("/")
    if name.startswith("workbench-") and "speed=normal" in suffix.split(","):
        for (owner, original), preset in load_presets().items():
            if owner == provider and _normal_name(preset) == name:
                return f"{owner}/{original}{sep}{suffix}"
    return selector
