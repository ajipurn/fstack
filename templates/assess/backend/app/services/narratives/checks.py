"""Checks on each generated paragraph, beyond its schema (outputs_narratives.py). A failed
check goes back to the model once as a correction (`runs.run_prompt(validate_output=…)`);
failing again fails the participant. They stay few and objective: style lives in the
prompts.

- One paragraph without line breaks (executive_summary: three, each without one).
- No framework codes: the level's competency and key action codes, as imported.
- No digits: payloads carry labels, never numbers, so a number is made up.
- No forbidden terms: per output language, for every section ("*") and per section, such
  as contrast words in strengths. Add a language's list here when you add the language.
- The items the model says it used (`used_items`): offered to this section, describing
  only key actions whose mark the list allows (selection.ALLOWED), each used once, and every
  key action covered.

Spec: docs/narratives.md §10.
"""

import re
from collections.abc import Callable, Iterable
from functools import cache
from typing import Any

from app.llm.output import OutputInvalid, names
from app.services.narratives.selection import ALLOWED, Unit

# Output language → section ("*": every section) → terms the text must not use, matched as
# whole words in any case.
FORBIDDEN: dict[str, dict[str, tuple[str, ...]]] = {
    "en": {
        "*": (
            "key action",
            "key actions",
            "rating",
            "ratings",
            "score",
            "scores",
            "assessor",
            "assessors",
            "competency code",
        ),
        "strengths": ("however", "although", "unfortunately", "weakness", "weaknesses"),
    },
    "id": {
        "*": ("key action", "rating", "skor", "asesor", "asesmen", "simulasi", "kode"),
        "strengths": ("namun", "tetapi", "sayangnya", "kelemahan"),
    },
}
DIGIT = re.compile(r"\d")


@cache
def _terms(language: str, section: str) -> re.Pattern[str] | None:
    lists = FORBIDDEN.get(language, {})
    terms = (*lists.get("*", ()), *lists.get(section, ()))
    if not terms:
        return None
    alternatives = "|".join(re.escape(term) for term in sorted(terms, key=len, reverse=True))
    return re.compile(rf"(?<!\w)(?:{alternatives})(?!\w)", re.IGNORECASE)


@cache
def _codes(codes: tuple[str, ...]) -> re.Pattern[str] | None:
    """The level's codes as whole words, in their case. A one-letter code is left out: it
    would catch "A" and "I"."""
    codes = tuple(code for code in codes if len(code) > 1)
    if not codes:
        return None
    alternatives = "|".join(re.escape(code) for code in sorted(codes, key=len, reverse=True))
    return re.compile(rf"(?<![\w-])(?:{alternatives})(?![\w-])")


def text_problems(text: str, unit: Unit, language: str) -> list[str]:
    """What is wrong with one paragraph's text."""
    problems = []
    if "\n" in text or "\r" in text:
        problems.append("Write each paragraph without line breaks.")
    codes = _codes(unit.codes)
    if codes and (found := sorted(set(codes.findall(text)))):
        problems.append(f"Remove the framework codes {names(found)} from the text.")
    if DIGIT.search(text):
        problems.append("Write no digits or numbers: describe, don't count or score.")
    terms = _terms(language, unit.section)
    if terms and (used := sorted({match.casefold() for match in terms.findall(text)})):
        problems.append(f"Don't use these words: {names(used)}.")
    return problems


def used_items(unit: Unit, used: Iterable[dict[str, Any]]) -> list[str]:
    """What is wrong with the items the model says it used."""
    marks = {action.code: action.mark for action in unit.actions}
    allowed = ALLOWED[unit.section]
    problems: list[str] = []
    seen: set[tuple[str, int]] = set()
    covered: set[str] = set()
    for entry in used:
        name, number = entry["list"], entry["item"]
        label = f"{name} item {number}"
        if name not in unit.offered or not 1 <= number <= len(unit.offered[name]):
            problems.append(f"{label} was not offered: use only the lists and numbers supplied.")
            continue
        if (name, number) in seen:
            problems.append(f"Use {label} once and list every key action it covers there.")
        seen.add((name, number))
        for code in entry["key_actions"]:
            if code not in marks:
                problems.append(f"{code} is not one of the supplied key actions.")
            elif marks[code] not in allowed.get(name, ()):
                problems.append(f"{label} can't describe {code}, whose mark is {marks[code]}.")
            else:
                covered.add(code)
    if missing := [code for code in marks if code not in covered]:
        problems.append(f"Cover every key action; missing: {names(missing)}.")
    return problems


def paragraph(unit: Unit, language: str) -> Callable[[dict[str, Any]], None]:
    """The `validate_output` of one unit: raises OutputInvalid naming what is wrong, and
    trims the text it keeps."""

    def check(data: dict[str, Any]) -> None:
        if unit.section == "executive_summary":
            texts = [text.strip() for text in data["paragraphs"]]
            found = [problem for text in texts for problem in text_problems(text, unit, language)]
            problems = list(dict.fromkeys(found))
            if problems:
                raise OutputInvalid(" ".join(problems))
            data["paragraphs"] = texts
            return
        text = data["paragraph"].strip()
        problems = text_problems(text, unit, language) + used_items(unit, data["used_items"])
        if problems:
            raise OutputInvalid(" ".join(problems))
        data["paragraph"] = text

    return check
