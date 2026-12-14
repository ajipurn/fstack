"""Agents' tool: `save_note`, one that changes something, so an agent asks a person before
each call (`describe`) and the Playground never offers it. It writes once per run step
(`ToolContext.step`): a run that resumes after a crash may run a step twice."""

from pydantic import BaseModel, Field

from app.core.utils import stamp, uid
from app.db.session import transaction
from app.services.tools import AppTool, ToolContext


class NoteArgs(BaseModel):
    text: str = Field(min_length=1, max_length=4000, description="What the note says")


def save_note(ctx: ToolContext, args: NoteArgs) -> str:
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


TOOLS = {
    "save_note": AppTool(
        "save_note",
        "Save a short note for the team. A person approves each note before it is saved.",
        NoteArgs,
        save_note,
        read_only=False,
        describe=lambda args: f"Save a note: “{args.text[:300]}”",
    )
}
