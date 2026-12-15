"""What a role may do with Flows. They join the registry after the core's
(app/core/permissions.py), in the Flows area of the roles checklist."""

from enum import StrEnum

from app.core.permissions import Spec


class FlowPermission(StrEnum):
    VIEW = "flows.view"
    RUN = "flows.run"


PERMISSIONS = (
    Spec(FlowPermission.VIEW, "Flows", "View flows and their runs"),
    Spec(FlowPermission.RUN, "Flows", "Run flows, and cancel, resume and delete their runs"),
)
