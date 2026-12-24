"""What a role may do: the one list of permissions, `registry()`. The routes' gates
(`allowed()` in app/api/deps.py) read it, the owner's key holds all of it, and a feature that
gives people roles offers it as the checklist of what each may do.

A project adds one here: a `Permission` member and its `Spec` in PERMISSIONS, then gates its
routes with `allowed(Permission.X)`. A feature lists its own in
`app/features/<f>/permissions.py`: a StrEnum of its own and a PERMISSIONS tuple of their
Specs. A stored permission that is no longer listed is dropped as it is read, so taking one
out of the code (or a feature out of the project) takes it from every role.
"""

from collections.abc import Iterable
from dataclasses import dataclass
from enum import StrEnum

from app.core.discover import collect


class Permission(StrEnum):
    PROMPTS_VIEW = "prompts.view"
    PROMPTS_EDIT = "prompts.edit"
    PROMPTS_RUN = "prompts.run"
    PLAYGROUND_USE = "playground.use"
    USAGE_VIEW = "usage.view"
    USAGE_MANAGE = "usage.manage"
    JOBS_VIEW = "jobs.view"
    JOBS_MANAGE = "jobs.manage"
    PROVIDERS_VIEW = "providers.view"
    PROVIDERS_MANAGE = "providers.manage"
    MODELS_MANAGE = "models.manage"
    SETTINGS_EDIT = "settings.edit"


@dataclass(frozen=True)
class Spec:
    permission: str  # a member of Permission, or of a feature's own StrEnum
    area: str  # groups the dashboard's checklist: "Prompts"
    title: str  # what it lets a role do, as a person reads it: "View prompts"
    # It also lets a role keep and remove the images sent to a model with a message
    # (`attaching()` in app/api/deps.py): the Playground's, and a feature's that sends them.
    attaches: bool = False


P = Permission
PERMISSIONS: tuple[Spec, ...] = (
    Spec(P.PROMPTS_VIEW, "Prompts", "View prompts"),
    Spec(P.PROMPTS_EDIT, "Prompts", "Edit, publish and delete prompts"),
    Spec(P.PROMPTS_RUN, "Prompts", "Run prompts"),
    Spec(P.PLAYGROUND_USE, "Playground", "Use the Playground", attaches=True),
    Spec(P.USAGE_VIEW, "Usage", "View usage"),
    Spec(P.USAGE_MANAGE, "Usage", "Clear usage history"),
    Spec(P.JOBS_VIEW, "Jobs", "View jobs"),
    Spec(P.JOBS_MANAGE, "Jobs", "Submit, cancel and retry jobs"),
    Spec(P.PROVIDERS_VIEW, "Providers", "View providers and their models"),
    Spec(P.PROVIDERS_MANAGE, "Providers", "Add, edit, test and delete providers"),
    Spec(P.MODELS_MANAGE, "Models", "Sync, price, delete and restore models"),
    Spec(P.SETTINGS_EDIT, "Settings", "Change the workspace's appearance and time zone"),
)


def registry() -> tuple[Spec, ...]:
    """Every permission there is, in the dashboard's order: PERMISSIONS, then each feature's,
    in feature order. Read when called, never at import: a feature's permissions module
    imports this one. A permission two of them list is an error naming both."""
    core = {spec.permission: spec for spec in PERMISSIONS}
    found = collect(
        core,
        "permissions",
        "PERMISSIONS",
        items=lambda specs: ((spec.permission, spec) for spec in specs),
    )
    return tuple(found.values())


def everything() -> frozenset[str]:
    """Every permission the registry lists: what the owner's key may do."""
    return frozenset(spec.permission for spec in registry())


def parse(stored: Iterable[str]) -> frozenset[str]:
    """A role's stored permissions, without any the registry no longer lists."""
    known = everything()
    return frozenset(value for value in stored if value in known)


def ordered(permissions: Iterable[str]) -> list[str]:
    """In the registry's order, as the API answers them."""
    held = set(permissions)
    return [spec.permission for spec in registry() if spec.permission in held]
