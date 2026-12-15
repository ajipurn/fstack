"""What a role may do with members and roles. It joins the registry after the core's
(app/core/permissions.py), in the Roles area of the roles checklist."""

from enum import StrEnum

from app.core.permissions import Spec


class RbacPermission(StrEnum):
    # As good as the owner's key: a member who holds it can change anyone's role and every
    # role, their own too.
    MANAGE = "roles.manage"


PERMISSIONS = (Spec(RbacPermission.MANAGE, "Roles", "Manage members and roles"),)
