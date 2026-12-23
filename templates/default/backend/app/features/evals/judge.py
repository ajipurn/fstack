"""The checks a model makes: the `eval-judge` prompt (backend/prompts/eval-judge.md, edited in
Prompts) reads one answer and says of each criterion whether it holds, and why. It isn't told
which candidate answered."""

import re
from collections.abc import Mapping, Sequence
from typing import Any

from app.features.evals.checks import Verdict
from app.features.evals.outputs import JUDGE_PROMPT
from app.llm.output import check_ids
from app.schemas.models import RunPrompt
from app.services import runs
from app.workers.handlers import JobContext

# What the prompt's text can use.
VARIABLES = ("input", "expected", "answer", "criteria")
# The prompt wraps each text in its own tags: one that closes them could go on as the prompt.
CLOSING = re.compile(r"<(?=/\s*(?:input|expected|answer)\s*>)", re.IGNORECASE)


def judge(
    criteria: Sequence[str],
    *,
    variables: Mapping[str, str],
    expected: str,
    answer: str,
    provider_id: str,
    model: str,
    version_id: str,
    ctx: JobContext,
) -> list[Verdict]:
    """A verdict per criterion, in their order."""

    def every_one(data: dict[str, Any]) -> None:
        check_ids(
            [str(n) for n in range(1, len(criteria) + 1)],
            [str(item["number"]) for item in data["criteria"]],
            what="criterion",
        )

    result = runs.run(
        RunPrompt(
            prompt_key=JUDGE_PROMPT,
            variables={
                "input": CLOSING.sub(
                    "&lt;", "\n\n".join(f"{name}:\n{text}" for name, text in variables.items())
                )
                or "(none)",
                "expected": CLOSING.sub("&lt;", expected.strip()) or "(none given)",
                "answer": CLOSING.sub("&lt;", answer),
                "criteria": "\n".join(f"{n}. {text}" for n, text in enumerate(criteria, 1)),
            },
            provider_id=provider_id,
            model=model,
            prompt_version_id=version_id,
        ),
        database_url=ctx.database_url,
        source="job",
        user_id=ctx.user_id,
        job_id=ctx.job_id,
        stop=ctx.lost,
        validate_output=every_one,
    )
    given = {item["number"]: item for item in (result.data or {})["criteria"]}
    return [
        Verdict(given[n]["passed"], given[n]["reason"][:500]) for n in range(1, len(criteria) + 1)
    ]
