"""Modules: a feature plugs into the app by adding files next to a registry, instead of
editing it. The project's own features can, and a template overlay (fstack's assess)
does, so `fstack update` never has to merge into the registries:

- `app/api/routes/<m>.py` with a `router`: mounted after the core routes (api/modules.py)
- `app/db/tables_<m>.py`: tables on `app.db.tables.metadata`, which imports them
- `app/workers/handlers_<m>.py` with HANDLERS (and CHECKS): job kinds (`handlers.registered()`)
- `app/llm/outputs_<m>.py` with OUTPUTS: typed prompts (`app.llm.output.registered()`)

A module whose name starts with `_` is never picked up: keep helpers the others import
there. A default project has no modules, so every registry is the core one as it is.
"""

import functools
import importlib
import pkgutil
from collections.abc import Mapping
from types import ModuleType
from typing import Any


@functools.cache
def modules(package: str, prefix: str = "") -> tuple[ModuleType, ...]:
    """The modules (not subpackages) right in `package` whose name starts with `prefix` and
    not with `_`, imported, in name order. Imported once per process; a test that adds
    modules clears the cache (`modules.cache_clear()`)."""
    parent = importlib.import_module(package)
    names = sorted(
        found.name
        for found in pkgutil.iter_modules(parent.__path__)
        if not found.ispkg and found.name.startswith(prefix) and not found.name.startswith("_")
    )
    return tuple(importlib.import_module(f"{package}.{name}") for name in names)


def collect(
    core: Mapping[str, Any], package: str, prefix: str, attr: str, *, optional: bool = False
) -> dict[str, Any]:
    """A copy of `core` with the `attr` dict of every module `modules(package, prefix)` finds
    merged in. A key that two of them define, or one of them and `core`, is an error naming
    both: one module never silently replaces another's job kind or schema. So is a module
    without `attr` (unless `optional`), a misspelt name say, and one still being imported:
    something it imports reads this registry while it loads (an import cycle)."""
    merged = dict(core)
    owners = dict.fromkeys(core, f"the core {attr}")
    for module in modules(package, prefix):
        if getattr(module.__spec__, "_initializing", False):
            raise RuntimeError(
                f"{module.__name__} is still being imported when its {attr} is read: it"
                f" imports something that reads them. Import that inside a function instead."
            )
        if not optional and not hasattr(module, attr):
            raise RuntimeError(f"{module.__name__} has no {attr}: a {prefix}<m> module lists them.")
        for key, value in getattr(module, attr, {}).items():
            if key in merged:
                raise RuntimeError(
                    f"{attr} key {key!r} is in both {owners[key]} and {module.__name__}:"
                    " rename one of them."
                )
            merged[key] = value
            owners[key] = module.__name__
    return merged
