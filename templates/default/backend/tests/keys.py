"""A keys module for tests (`app.services.auth.keyring()`): `key_for(["prompts.view"])` is a
member's key that holds just that, and no other key is anyone's. The `keyring` fixture
(tests/conftest.py) puts it in place of a feature's, so a test can make a key that holds
exactly some permissions with or without one; tests/test_discover.py plugs it in as a
feature's keys.py."""

from collections.abc import Iterable

from app.core.permissions import parse
from app.core.security import digest
from app.db.session import Connection
from app.services.auth import Access, Holder

KEY = "test-key:"
# The members who signed in, oldest first.
sign_ins: list[str] = []


def key_for(permissions: Iterable[str]) -> str:
    """The key of a member who holds exactly `permissions`."""
    return KEY + ",".join(sorted(permissions))


def _access(member_id: str) -> Access:
    return {
        "member": {"id": member_id, "name": f"Holds {member_id.removeprefix('m:') or 'nothing'}"},
        "role": {"id": member_id, "name": "Test"},
        "permissions": parse(member_id.removeprefix("m:").split(",")),
    }


def holder(db: Connection, key: str) -> Holder | None:
    if not key.startswith(KEY):
        return None
    member_id = f"m:{key.removeprefix(KEY)}"
    return {"member_id": member_id, "key_id": digest(key)[:16], "access": _access(member_id)}


def resume(db: Connection, member_id: str, key_id: str) -> Access | None:
    key = KEY + member_id.removeprefix("m:")
    return _access(member_id) if digest(key)[:16] == key_id else None


def signed_in(db: Connection, member_id: str) -> None:
    sign_ins.append(member_id)
