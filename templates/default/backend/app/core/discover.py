"""Features: a feature is a package `app/features/<f>/` that plugs into the app with modules
named after the registry they fill, instead of editing it. fstack's own features and a
project's do, so `fstack update` never has to merge into the registries:

- `routes.py` with a `router`: mounted after the core routes (api/modules.py)
- `uploads.py` with a `router` under /api/uploads/ and MAX_BODY_BYTES: large raw bodies
  (api/modules.py)
- `tables.py`: tables on `app.db.tables.metadata`, which imports them
- `handlers.py` with HANDLERS (and CHECKS): job kinds (`handlers.registered()`)
- `outputs.py` with OUTPUTS: typed prompts (`app.llm.output.registered()`)
- `tools.py` with TOOLS: tools a model may call (`app.services.tools.registered()`)
- `permissions.py` with PERMISSIONS: what a role may do (`app.core.permissions.registry()`)
- `settings.py` with a `Settings`: env vars of its own (`app.core.config.feature_settings()`)
- `prompts.py` with `used_by(db, key)`: what of it runs on each prompt
  (`app.services.prompts.used_by()`)
- `keys.py` with `holder`, `resume` and `signed_in`: who a key other than the owner's is
  (`app.services.auth.keyring()`); one feature at most has one

Anything else in a feature (its services, schemas) is the feature's own: nothing reads it.
A package whose name starts with `_` is no feature. Without features, every registry is the
core one as it is.
"""

import functools
import importlib
import importlib.util
import pkgutil
from collections.abc import Callable, Iterable, Mapping
from types import ModuleType
from typing import Any

PACKAGE = "app.features"


def features() -> tuple[str, ...]:
    """The features: the subpackages of app.features, by name, but the ones starting with `_`."""
    package = importlib.import_module(PACKAGE)
    return tuple(
        sorted(
            found.name
            for found in pkgutil.iter_modules(package.__path__)
            if found.ispkg and not found.name.startswith("_")
        )
    )


@functools.cache
def parts(part: str) -> tuple[ModuleType, ...]:
    """Each feature's `app.features.<f>.<part>` module that exists, imported, in feature
    order. Imported once per process; a test that adds features clears the cache
    (`parts.cache_clear()`)."""
    names = [f"{PACKAGE}.{feature}.{part}" for feature in features()]
    return tuple(importlib.import_module(name) for name in names if importlib.util.find_spec(name))


def collect(
    core: Mapping[str, Any],
    part: str,
    attr: str,
    *,
    optional: bool = False,
    items: Callable[[Any], Iterable[tuple[str, Any]]] = lambda found: found.items(),
) -> dict[str, Any]:
    """A copy of `core` with the `attr` of every feature's `part` module merged in, in feature
    order: a dict, or anything else that `items` reads as (key, value) pairs. A key that two of
    them define, or one of them and `core`, is an error naming both: one feature never silently
    replaces another's job kind or schema. So is a module without `attr` (unless `optional`), a
    misspelt name say, and one still being imported: something it imports reads this registry
    while it loads (an import cycle)."""
    merged = dict(core)
    owners = dict.fromkeys(core, f"the core {attr}")
    for module in parts(part):
        if getattr(module.__spec__, "_initializing", False):
            raise RuntimeError(
                f"{module.__name__} is still being imported when its {attr} is read: it"
                f" imports something that reads them. Import that inside a function instead."
            )
        if not optional and not hasattr(module, attr):
            raise RuntimeError(
                f"{module.__name__} has no {attr}: a feature's {part} module lists them."
            )
        for name, value in items(getattr(module, attr, {})):
            if name in merged:
                raise RuntimeError(
                    f"{attr} key {str(name)!r} is in both {owners[name]} and {module.__name__}:"
                    " rename one of them."
                )
            merged[name] = value
            owners[name] = module.__name__
    return merged
