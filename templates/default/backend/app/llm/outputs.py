"""Structured output, keyed by prompt.

A prompt listed in OUTPUTS must answer with JSON matching its schema: the schema
is appended to the system prompt, the reply is validated, and one correction
round-trip is attempted. Every other prompt returns plain text.

Add a prompt in the dashboard (Prompts → Create) or as `prompts/<key>.md` followed by
`uv run tasks.py seed`; list it here only if code needs typed data back:

    class Summary(BaseModel):
        title: str = Field(description="Short headline, at most 8 words")
        key_points: list[str] = Field(description="3-5 bullet points", max_length=8)

    OUTPUTS = {"summarize": Summary}

Variants of a prompt (`summarize_brief`, `summarize_formal`) can share its schema by key
prefix, so new ones are written in the dashboard without code. Add FAMILIES next to
OUTPUTS (a key's own OUTPUTS entry wins, then its longest prefix):

    FAMILIES = {"summarize_": Summary}

A run can also name the schema itself: `run_prompt("draft_b", ..., output="summarize")`
parses a replacement prompt's reply with the schema of the stage it stands in for.

A module lists its prompts in `app/llm/outputs_<m>.py`, an OUTPUTS dict of its own, and
runs find them with these (`app.llm.output.registered()`, app.core.discover); a key listed
twice stops the API and the worker as they start. (`output.py`, the validation helpers,
isn't one.)
"""

from pydantic import BaseModel

OUTPUTS: dict[str, type[BaseModel]] = {}
