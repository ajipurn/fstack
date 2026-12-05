"""The narrative prompts' typed answers (a module of app/llm/outputs.py).

A paragraph names the library items it was written from (`used_items`), then the text;
checks.py holds what a schema can't (items offered, marks, coverage, codes, digits, words).
The executive summary is exactly three paragraphs.

Spec: docs/narratives.md §10.
"""

import builtins
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field


class UsedItem(BaseModel):
    model_config = ConfigDict(extra="forbid")

    list: Literal["strengths", "development", "advice"] = Field(
        description="The library list the item is in"
    )
    item: int = Field(ge=1, description="The item's number in that list")
    # `list` is a field here, so the type is spelled builtins.list.
    key_actions: builtins.list[str] = Field(
        min_length=1, max_length=40, description="Codes of the supplied key actions it describes"
    )


class NarrativeParagraph(BaseModel):
    """The model picks the library items first, then writes one paragraph from them."""

    model_config = ConfigDict(extra="forbid")

    used_items: list[UsedItem] = Field(
        max_length=40, description="The items used, in writing order; [] without key actions"
    )
    paragraph: str = Field(
        min_length=40, max_length=4000, description="One paragraph, no line breaks"
    )


Text = Annotated[str, Field(min_length=40, max_length=3000)]


class ExecutiveSummary(BaseModel):
    model_config = ConfigDict(extra="forbid")

    paragraphs: list[Text] = Field(
        min_length=3,
        max_length=3,
        description="Overview and strengths; development; conclusion. No line breaks in any",
    )


OUTPUTS: dict[str, type[BaseModel]] = {
    "narrative_strengths": NarrativeParagraph,
    "narrative_development": NarrativeParagraph,
    "narrative_advice": NarrativeParagraph,
    "narrative_competency_summary": NarrativeParagraph,
    "narrative_executive_summary": ExecutiveSummary,
}
