"""What of Flows runs on a prompt: each flow asks the prompts its `Flow.prompts` names.
Prompts lists the flow under each, and keeps them until it goes (app/services/prompts.py)."""

from app.db.session import Connection
from app.features.flows import catalog
from app.services.prompts import User


def used_by(db: Connection, key: str | None) -> dict[str, list[User]]:
    """The flows that ask each prompt (one prompt's, given `key`), in catalog order."""
    found: dict[str, list[User]] = {}
    for flow in catalog.FLOWS:
        for prompt in flow.prompts:
            if key is None or prompt == key:
                user = User(label=f"Flow {flow.title}", href=f"/flows/{flow.name}")
                found.setdefault(prompt, []).append(user)
    return found
