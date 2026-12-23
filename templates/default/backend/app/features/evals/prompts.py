"""What of Evals runs on a prompt: each eval on the prompt it tries, and all of them on the
judge's. Prompts lists them under the prompt, and keeps it until they go
(app/services/prompts.py)."""

from app.db.session import Connection
from app.features.evals.outputs import JUDGE_PROMPT
from app.services.prompts import User


def used_by(db: Connection, key: str | None) -> dict[str, list[User]]:
    """The evals of each prompt (one prompt's, given `key`), by name."""
    sql = "SELECT id, name, prompt_key FROM master_eval_sets"
    rows = db.execute(
        f"{sql} WHERE prompt_key=? ORDER BY name" if key else f"{sql} ORDER BY name",
        (key,) if key else (),
    ).fetchall()
    found: dict[str, list[User]] = {}
    if key in (None, JUDGE_PROMPT):
        found[JUDGE_PROMPT] = [User(label="Evals (the judge)", href="/evals")]
    for row in rows:
        user = User(label=f"Eval {row['name']}", href=f"/evals/{row['id']}")
        found.setdefault(row["prompt_key"], []).append(user)
    return found
