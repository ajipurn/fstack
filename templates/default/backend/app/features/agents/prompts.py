"""What of Agents runs on a prompt: each agent runs on its own, its instructions
(`agent-<name>`). Prompts lists them under the prompt, and keeps the prompt until they go
(app/services/prompts.py)."""

from app.db.session import Connection
from app.services.prompts import User


def used_by(db: Connection, key: str | None) -> dict[str, list[User]]:
    """The agents that run on each prompt (one prompt's, given `key`), by name."""
    sql = "SELECT id, name, prompt_key FROM master_agents"
    rows = db.execute(
        f"{sql} WHERE prompt_key=? ORDER BY name" if key else f"{sql} ORDER BY name",
        (key,) if key else (),
    ).fetchall()
    found: dict[str, list[User]] = {}
    for row in rows:
        user = User(label=f"Agent {row['name']}", href=f"/agents/{row['id']}")
        found.setdefault(row["prompt_key"], []).append(user)
    return found
