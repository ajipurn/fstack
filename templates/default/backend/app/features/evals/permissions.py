"""What a role may do with Evals. They join the registry after the core's
(app/core/permissions.py), in the Evals area of the roles checklist."""

from enum import StrEnum

from app.core.permissions import Spec


class EvalPermission(StrEnum):
    VIEW = "evals.view"
    EDIT = "evals.edit"
    RUN = "evals.run"


PERMISSIONS = (
    Spec(EvalPermission.VIEW, "Evals", "View evals, their cases and results"),
    Spec(EvalPermission.EDIT, "Evals", "Create, edit and delete evals and their cases"),
    Spec(EvalPermission.RUN, "Evals", "Run evals, and cancel, resume and delete their runs"),
)
