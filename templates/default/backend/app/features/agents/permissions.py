"""What a role may do with Agents. They join the registry after the core's
(app/core/permissions.py), in the Agents area of the roles checklist."""

from enum import StrEnum

from app.core.permissions import Spec


class AgentPermission(StrEnum):
    VIEW = "agents.view"
    EDIT = "agents.edit"
    RUN = "agents.run"


PERMISSIONS = (
    Spec(AgentPermission.VIEW, "Agents", "View agents and their sessions"),
    Spec(AgentPermission.EDIT, "Agents", "Create, edit and delete agents"),
    # A run takes images, as the Playground's chat does: running agents lets a role send them.
    Spec(AgentPermission.RUN, "Agents", "Run agents and approve their calls", attaches=True),
)
