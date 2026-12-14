"""Tools a model may call: in the Playground (read-only ones) and by agents.

A tool is a plain function with typed arguments (a pydantic model), so the model is told
exactly what to send and what it sends is checked before anything runs. One that changes
something (`read_only=False`) never runs in the Playground, and an agent asks a person
first (`describe` says what it would do). Add a project's tools to TOOLS here; a feature's
go in `app/features/<f>/tools.py` (a TOOLS dict of its own, merged by `registered()`).

A tool answers with text for the model, never raises for a bad input: a mistake goes
back to the model as its answer, so it can try again. Tools that write keep their writes
idempotent per (run, step): a run that resumes after a crash may run a step twice.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field, ValidationError

from app.core.discover import collect
from app.core.utils import dumps, stamp, uid
from app.db.session import transaction
from app.llm.backends import ToolDefinition
from app.services import calls, settings

MAX_OUTPUT_CHARS = 20_000


@dataclass(frozen=True)
class ToolContext:
    """Where a tool runs: the database, and the agent run and step that called it (None in
    the Playground)."""

    database_url: str | None
    run_id: str | None = None
    step: str | None = None


@dataclass(frozen=True)
class AppTool:
    name: str
    description: str
    args: type[BaseModel]
    run: Callable[[ToolContext, Any], str]
    read_only: bool = True
    # What a call that changes something would do, in a sentence a person approves.
    describe: Callable[[Any], str] | None = None

    def definition(self) -> ToolDefinition:
        return ToolDefinition(self.name, self.description, self.args.model_json_schema())

    def public(self) -> dict[str, Any]:
        return {"name": self.name, "description": self.description, "read_only": self.read_only}


class NoArgs(BaseModel):
    pass


def _current_time(ctx: ToolContext, args: NoArgs) -> str:
    with transaction(ctx.database_url, write=False) as db:
        zone = settings.zone(db)
    return datetime.now(zone).isoformat(timespec="seconds")


class UsageArgs(BaseModel):
    days: int = Field(default=7, ge=1, le=365, description="How many days back, 1 to 365")


def _usage_summary(ctx: ToolContext, args: UsageArgs) -> str:
    with transaction(ctx.database_url, write=False) as db:
        totals = calls.summary(db, args.days)["totals"]
    return dumps(
        {
            "days": args.days,
            "requests": totals["calls"],
            "errors": totals["errors"],
            "input_tokens": totals["input_tokens"],
            "output_tokens": totals["output_tokens"],
            "cost_usd": round(totals["cost_usd"], 6),
            "unpriced_requests": totals["unpriced_calls"],
        }
    )


class NoteArgs(BaseModel):
    text: str = Field(min_length=1, max_length=4000, description="What the note says")


def _save_note(ctx: ToolContext, args: NoteArgs) -> str:
    """One note per run step: a step that runs again finds the note it saved."""
    if not ctx.run_id or not ctx.step:
        return "Notes are saved by agent runs only."
    with transaction(ctx.database_url) as db:
        row = db.execute(
            "SELECT id FROM trans_agent_notes WHERE run_id=? AND step=?", (ctx.run_id, ctx.step)
        ).fetchone()
        if row is None:
            note_id = uid()
            # Only while the run is there: a session deleted meanwhile takes no note.
            saved = db.execute(
                "INSERT INTO trans_agent_notes (id, run_id, step, body, created_at)"
                " SELECT ?,?,?,?,? FROM trans_agent_runs WHERE id=?",
                (note_id, ctx.run_id, ctx.step, args.text, stamp(), ctx.run_id),
            ).rowcount
            if not saved:
                return "The run is gone, so the note wasn't saved."
        else:
            note_id = row["id"]
    return f"Saved note {note_id[:8]}."


TOOLS: dict[str, AppTool] = {
    tool.name: tool
    for tool in (
        AppTool(
            "current_time",
            "The current date and time in the workspace's time zone (ISO 8601, with its offset).",
            NoArgs,
            _current_time,
        ),
        AppTool(
            "usage_summary",
            "Model requests, tokens and spend in USD over the last `days` days.",
            UsageArgs,
            _usage_summary,
        ),
        AppTool(
            "save_note",
            "Save a short note for the team. A person approves each note before it is saved.",
            NoteArgs,
            _save_note,
            read_only=False,
            describe=lambda args: f"Save a note: “{args.text[:300]}”",
        ),
    )
}


def registered() -> dict[str, AppTool]:
    """TOOLS with every feature's (app/features/<f>/tools.py) merged in; a name two of them
    use fails here."""
    return collect(TOOLS, "tools", "TOOLS")


def find(name: str) -> AppTool | None:
    return registered().get(name)


def describe(tool: AppTool, arguments: dict[str, Any]) -> str:
    """What a call would do, for a person to approve: the tool's own words when its
    arguments are valid, else its name and the arguments as sent."""
    if tool.describe is not None:
        try:
            return tool.describe(tool.args.model_validate(arguments))[:1000]
        except ValidationError:
            pass
    return f"{tool.name} {dumps(arguments)}"[:1000]


def public_list() -> list[dict[str, Any]]:
    listed = sorted(registered().values(), key=lambda t: (not t.read_only, t.name))
    return [tool.public() for tool in listed]


def run(tool: AppTool, arguments: dict[str, Any], ctx: ToolContext) -> tuple[str, bool]:
    """(the answer for the model, whether it ran). Bad arguments, or the tool failing, are
    answers too: the model reads what went wrong and may try again."""
    try:
        args = tool.args.model_validate(arguments)
    except ValidationError as invalid:
        problems = "; ".join(
            f"{'.'.join(str(p) for p in e['loc']) or 'arguments'}: {e['msg']}"
            for e in invalid.errors()[:5]
        )
        return f"Invalid arguments for {tool.name}: {problems}", False
    try:
        output = tool.run(ctx, args)
    except Exception as exc:  # noqa: BLE001 — a tool's failure is the model's to read
        return f"{tool.name} failed: {type(exc).__name__}: {str(exc)[:300]}", False
    return str(output)[:MAX_OUTPUT_CHARS], True
