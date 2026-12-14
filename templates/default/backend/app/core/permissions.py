"""What a role may do: the one list of permissions, `registry()`. The routes' gates
(`allowed()` in app/api/deps.py), the roles API and the dashboard's checklist all read it.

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
    AGENTS_VIEW = "agents.view"
    AGENTS_EDIT = "agents.edit"
    AGENTS_RUN = "agents.run"
    AUDIO_VIEW = "audio.view"
    AUDIO_EDIT = "audio.edit"
    USAGE_VIEW = "usage.view"
    USAGE_MANAGE = "usage.manage"
    JOBS_VIEW = "jobs.view"
    JOBS_MANAGE = "jobs.manage"
    PROVIDERS_VIEW = "providers.view"
    PROVIDERS_MANAGE = "providers.manage"
    MODELS_MANAGE = "models.manage"
    SETTINGS_EDIT = "settings.edit"
    ROLES_MANAGE = "roles.manage"


@dataclass(frozen=True)
class Spec:
    permission: str  # a member of Permission, or of a feature's own StrEnum
    area: str  # groups the dashboard's checklist: "Prompts"
    title: str  # what it lets a role do, as a person reads it: "View prompts"


P = Permission
PERMISSIONS: tuple[Spec, ...] = (
    Spec(P.PROMPTS_VIEW, "Prompts", "View prompts"),
    Spec(P.PROMPTS_EDIT, "Prompts", "Edit, publish and delete prompts"),
    Spec(P.PROMPTS_RUN, "Prompts", "Run prompts"),
    Spec(P.PLAYGROUND_USE, "Playground", "Use the Playground"),
    Spec(P.AGENTS_VIEW, "Agents", "View agents and their sessions"),
    Spec(P.AGENTS_EDIT, "Agents", "Create, edit and delete agents"),
    Spec(P.AGENTS_RUN, "Agents", "Run agents and approve their calls"),
    Spec(P.AUDIO_VIEW, "Audio", "View recordings and transcripts"),
    Spec(P.AUDIO_EDIT, "Audio", "Upload, transcribe, speak and delete recordings"),
    Spec(P.USAGE_VIEW, "Usage", "View usage"),
    Spec(P.USAGE_MANAGE, "Usage", "Clear usage history"),
    Spec(P.JOBS_VIEW, "Jobs", "View jobs"),
    Spec(P.JOBS_MANAGE, "Jobs", "Submit, cancel and retry jobs"),
    Spec(P.PROVIDERS_VIEW, "Providers", "View providers and their models"),
    Spec(P.PROVIDERS_MANAGE, "Providers", "Add, edit, test and delete providers"),
    Spec(P.MODELS_MANAGE, "Models", "Sync, price, delete and restore models"),
    Spec(P.SETTINGS_EDIT, "Settings", "Change the workspace's appearance and time zone"),
    Spec(P.ROLES_MANAGE, "Roles", "Manage members and roles"),
)


def registry() -> tuple[Spec, ...]:
    """Every permission there is, in the dashboard's order: PERMISSIONS, then each feature's,
    in feature order. Read when called, never at import: a feature's permissions module
    imports this one. A permission two of them list is an error naming both."""
    core = {spec.permission: spec for spec in PERMISSIONS}
    found = collect(core, "permissions", "PERMISSIONS", key=lambda spec: spec.permission)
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
