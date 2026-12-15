"""Members and roles' request bodies. Validators raise ValueError with user-facing text."""

from typing import Annotated

from pydantic import Field, field_validator

from app.core.permissions import everything
from app.schemas.models import Model


class RoleWrite(Model):
    name: str = Field(min_length=1, max_length=160)
    permissions: list[str] = Field(default_factory=list, max_length=200)

    @field_validator("permissions")
    @classmethod
    def known_permissions(cls, value: list[str]) -> list[str]:
        """Only what the registry lists (core/permissions, a feature's too): else a 422."""
        listed, known = list(dict.fromkeys(value)), everything()
        if unknown := [p for p in listed if p not in known]:
            raise ValueError(f"Unknown permission: {', '.join(unknown)}.")
        return listed


MemberName = Annotated[str, Field(min_length=1, max_length=160)]


class NewMembers(Model):
    names: list[MemberName] = Field(min_length=1, max_length=50)
    role_id: str = Field(min_length=1, max_length=80)

    @field_validator("names")
    @classmethod
    def unique_names(cls, value: list[str]) -> list[str]:
        """One member per name, whatever its case: the first spelling stays."""
        names: dict[str, str] = {}
        for name in value:
            names.setdefault(name.casefold(), name)
        return list(names.values())


class MemberWrite(Model):
    role_id: str = Field(min_length=1, max_length=80)
    name: MemberName | None = None
