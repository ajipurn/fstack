"""Report narratives, the pure parts (app/services/narratives): the ranking rule, what each
paragraph is written from and its exact model input, the digests, the overall category and
the checks on generated text; and the spec (docs/narratives.md) the code cites."""

import re
from pathlib import Path

import pytest

from app.llm import output
from app.llm.output import OutputInvalid
from app.services.narratives import checks, inputs, levels, ranking, selection
from app.services.narratives.levels import RatingLevel
from app.services.narratives.library import Competency, KeyAction, Level
from app.services.narratives.ranking import CompetencyInput

# ── ranking ──────────────────────────────────────────────────────────────────


def comp(code: str, order: int, rating: int | None, plus: int, slash: int, minus: int, mean):
    return CompetencyInput(code, code, order, rating, plus, slash, minus, 0, mean)


def test_strengths_take_the_top_two_and_break_ties_by_mean_score() -> None:
    found = ranking.rank(
        [
            comp("A", 1, 3, 1, 2, 0, 3.1),
            comp("B", 2, 3, 1, 2, 0, 3.3),
            comp("C", 3, 2, 0, 2, 1, 2.9),
            comp("D", 4, 1, 0, 0, 5, 1.3),
            comp("E", 5, 1, 0, 1, 3, 1.6),
        ]
    )
    assert found.strengths == ("B", "A")
    assert found.developments == ("D", "E")
    rows = {row["code"]: row for row in found.order}
    assert (rows["B"]["role"], rows["B"]["slot"], rows["B"]["decided_by"]) == (
        "strength",
        1,
        "mean_score",
    )
    assert rows["A"]["decided_by"] == "rating"  # A is ahead of C on its rating
    assert (rows["D"]["role"], rows["D"]["decided_by"]) == ("development", "mean_score")
    assert rows["C"]["role"] is None and rows["C"]["strength_candidate"]
    assert rows["C"]["development_candidate"]  # a candidate for both, picked for neither
    assert found.issues == ()


def test_the_last_tie_breakers_are_mark_counts_then_framework_order() -> None:
    found = ranking.rank(
        [
            comp("A", 1, 3, 1, 2, 0, None),
            comp("B", 2, 3, 2, 0, 0, None),
            comp("C", 3, 3, 1, 1, 0, None),
            comp("D", 4, 3, 1, 1, 0, None),
        ]
    )
    rows = {row["code"]: row for row in found.order}
    assert found.strengths == ("B", "A")
    assert rows["B"]["decided_by"] == "plus"
    assert rows["A"]["decided_by"] == "slash"
    assert rows["C"]["decided_by"] == "order"  # C and D differ only in framework order


def test_a_competency_without_plus_or_slash_is_never_a_strength() -> None:
    found = ranking.rank([comp("A", 1, 2, 0, 0, 3, 1.5), comp("B", 2, 1, 0, 1, 2, 1.7)])
    assert found.strengths == ("B",)
    assert found.issues == ("strengths_short",)  # never padded
    assert found.developments == ("A",)  # B is a strength, so it can't be developed too


def test_no_rating_at_or_below_the_threshold_means_no_development() -> None:
    found = ranking.rank(
        [comp("A", 1, 4, 3, 1, 0, 4.5), comp("B", 2, 3, 1, 2, 1, 3.1), comp("C", 3, 3, 0, 3, 1, 3)]
    )
    assert found.strengths == ("A", "B") and found.developments == ()
    unrated = ranking.rank([comp("A", 1, None, 1, 0, 0, None), comp("B", 2, 2, 0, 1, 1, 2.0)])
    assert unrated.strengths == ("B",) and unrated.issues == ("unrated", "strengths_short")


# ── one participant's inputs and units ───────────────────────────────────────


def _lists(code: str, counts: tuple[int, int, int] = (2, 2, 1)) -> dict[str, tuple[str, ...]]:
    return {
        name: tuple(f"{code} {name[0].upper()}{n}" for n in range(1, count + 1))
        for name, count in zip(("strengths", "development", "advice"), counts, strict=True)
    }


LIB = Level(
    "Lead",
    (
        Competency("PLAN", "Planning", "Plans the work.", 1, _lists("PLAN")),
        Competency("TEAM", "Teamwork", None, 2, _lists("TEAM")),
        Competency("SOLVE", "Problem solving", "Solves problems.", 3, _lists("SOLVE")),
    ),
    (
        KeyAction("PLAN-1", "PLAN", "Sets priorities", "setting priorities", 1),
        KeyAction("PLAN-2", "PLAN", "Tracks progress", None, 2),
        KeyAction("PLAN-3", "PLAN", "Assigns people", "assigning people", 3),
        KeyAction("TEAM-1", "TEAM", "Shares information", "sharing news", 4),
        KeyAction("TEAM-2", "TEAM", "Builds agreement", "building agreement", 5),
        KeyAction("SOLVE-1", "SOLVE", "Finds causes", "finding causes", 6),
    ),
)
SCALE = (
    RatingLevel(1, "Low", "Rarely shows it.", 1.0, 1.5),
    RatingLevel(2, "Middle", "Shows it at times.", 1.5, 2.5),
    RatingLevel(3, "High", "", 2.5, 3.0),
)
PERSON = {"id": "p-1", "ref": "R-1", "name": "Ada One", "level": "Lead"}
RATINGS = {"PLAN": (2, "Missed the first deadline."), "TEAM": (3, None), "SOLVE": (3, None)}
MARKS = {
    "PLAN-1": ("-", 2.0),
    "PLAN-2": ("-", None),
    "PLAN-3": ("/", 3.0),
    "TEAM-1": ("+", 3.5),
    "SOLVE-1": ("/", 3.0),
}


def planned(language: str = "en", **changes):
    found = inputs.build(LIB, SCALE, PERSON, changes.get("ratings", RATINGS), MARKS)
    order = ranking.rank(found.competencies)
    return found, order, selection.plan(LIB, found, order, language)


def unit(plan: selection.Plan, section: str, slot: int = 1) -> selection.Unit:
    return next(u for u in plan.units if u.section == section and u.slot == slot)


def test_the_plan_picks_sections_and_flags_what_is_missing() -> None:
    found, order, plan = planned()
    assert order.strengths == ("TEAM", "SOLVE") and order.developments == ("PLAN",)
    rows = {row["code"]: row["decided_by"] for row in order.order}
    assert rows == {"TEAM": "mean_score", "SOLVE": "rating", "PLAN": None}
    assert [(u.section, u.slot, u.competency) for u in plan.units] == [
        ("strengths", 1, "TEAM"),
        ("strengths", 2, "SOLVE"),
        ("development", 1, "PLAN"),
        ("advice", 1, "PLAN"),
        ("competency_summary", 1, "PLAN"),
        ("competency_summary", 2, "TEAM"),
        ("competency_summary", 3, "SOLVE"),
        ("executive_summary", 1, None),
    ]
    assert plan.skipped == ()
    assert plan.issues == ("unmarked:TEAM-2", "activity_fallback:PLAN-2")
    assert found.mean == 2.666667 and found.category == SCALE[2]
    # Development writes the - key actions (lowest score first, none last), then the / ones.
    assert [a.code for a in unit(plan, "development").actions] == ["PLAN-1", "PLAN-2", "PLAN-3"]
    assert [a.code for a in unit(plan, "advice").actions] == ["PLAN-1", "PLAN-2"]
    assert [a.code for a in unit(plan, "competency_summary").actions] == [
        "PLAN-3",
        "PLAN-1",
        "PLAN-2",
    ]


def test_the_development_payload_is_exactly_this_and_names_no_participant() -> None:
    _, _, plan = planned()
    assert unit(plan, "development").payload == {
        "section": "development",
        "title": "Development areas",
        "language": "English",
        "level": "Lead",
        "competency": {
            "name": "Planning",
            "definition": "Plans the work.",
            "rating": "Middle",
            "interpretation": "Shows it at times.",
        },
        "key_actions": [
            {
                "code": "PLAN-1",
                "name": "Sets priorities",
                "activity": "setting priorities",
                "mark": "-",
            },
            {
                "code": "PLAN-2",
                "name": "Tracks progress",
                "activity": "Tracks progress",
                "mark": "-",
            },
            {
                "code": "PLAN-3",
                "name": "Assigns people",
                "activity": "assigning people",
                "mark": "/",
            },
        ],
        "library": {
            "development": [{"item": 1, "text": "PLAN D1"}, {"item": 2, "text": "PLAN D2"}],
            "strengths": [{"item": 1, "text": "PLAN S1"}, {"item": 2, "text": "PLAN S2"}],
        },
    }
    text = repr([u.payload for u in plan.units])
    assert "Ada One" not in text and "R-1" not in text and "p-1" not in text
    assert "2.0" not in text and "3.5" not in text  # labels, never scores


def test_the_summary_payloads_carry_the_note_the_roles_and_the_category() -> None:
    found, _, plan = planned(ratings={**RATINGS, "SOLVE": (None, None)})
    summary = unit(plan, "competency_summary").payload
    assert summary["note"] == "Missed the first deadline."
    assert summary["library"].keys() == {"strengths", "development"}
    team = unit(plan, "competency_summary", 2).payload
    assert team["note"] == "none" and team["competency"]["definition"] == "none"
    assert unit(plan, "executive_summary").payload == {
        "section": "executive_summary",
        "title": "Executive summary",
        "language": "English",
        "level": "Lead",
        "overall": {"category": "High", "interpretation": "none"},
        "competencies": [
            {
                "name": "Planning",
                "definition": "Plans the work.",
                "rating": "Middle",
                "interpretation": "Shows it at times.",
                "role": "strength",
            },
            {
                "name": "Teamwork",
                "definition": "none",
                "rating": "High",
                "interpretation": "none",
                "role": "strength",
            },
            {
                "name": "Problem solving",
                "definition": "Solves problems.",
                "rating": "not rated",
                "interpretation": "none",
                "role": "none",
            },
        ],
    }
    assert found.mean == 2.5  # where two bands meet, the one starting there: High
    assert plan.issues[:2] == ("unrated", "unmarked:TEAM-2")


def test_a_rated_competency_without_marks_offers_no_library() -> None:
    marks = {code: value for code, value in MARKS.items() if not code.startswith("SOLVE")}
    found = inputs.build(LIB, SCALE, PERSON, RATINGS, marks)
    plan = selection.plan(LIB, found, ranking.rank(found.competencies), "en")
    solve = unit(plan, "competency_summary", 3).payload
    assert solve["key_actions"] == "none" and solve["library"] == "none"


def test_sections_without_candidates_are_left_out_with_the_reason() -> None:
    _, order, plan = planned(ratings={code: (3, None) for code in RATINGS})
    assert order.developments == ()
    assert [s["section"] for s in plan.skipped] == ["development", "advice"]
    assert "rated 2 or lower" in plan.skipped[0]["reason"]
    assert {u.section for u in plan.units} == {
        "strengths",
        "competency_summary",
        "executive_summary",
    }


def test_a_participant_without_ratings_or_scale_is_skipped() -> None:
    assert (
        inputs.build(LIB, SCALE, PERSON, {}, MARKS).skip
        == "None of their competencies is rated yet."
    )
    assert "no rating levels" in inputs.build(LIB, (), PERSON, RATINGS, MARKS).skip.lower()
    assert "no library" in inputs.build(None, SCALE, PERSON, RATINGS, MARKS).skip
    odd = inputs.build(LIB, SCALE, PERSON, {**RATINGS, "TEAM": (4, None)}, MARKS)
    assert odd.skip == "TEAM is rated 4, which no rating level has."


def test_a_note_that_names_the_participant_is_caught() -> None:
    person = {**PERSON, "email": "ada.one@example.com"}
    for note in (
        "Ada  ONE planned well.",
        "Wrote to ada.one@Example.com first.",
        "See (r-1) in the file.",
    ):
        found = inputs.build(LIB, SCALE, person, {**RATINGS, "TEAM": (3, note)}, MARKS)
        assert found.skip == (
            "The TEAM note names the participant: rewrite it without their name, email or ref,"
            " and import the ratings again."
        )
        assert not found.ratings  # nothing is planned, so nothing is sent
    for note in ("Ada planned well.", "Adaone was there.", "R-12 and R-1x were not."):
        assert inputs.naming(person, [("TEAM", note)]) is None
    notes = [("PLAN", "Asked Ada One."), ("TEAM", "Ada One again.")]
    assert inputs.naming(person, notes) == "PLAN"  # the first in framework order


def test_digests_are_stable_and_follow_what_the_model_reads() -> None:
    found, order, plan = planned()
    again, order_again, plan_again = planned()
    assert [u.digest for u in plan.units] == [u.digest for u in plan_again.units]
    assert selection.source_digest(found, order) == selection.source_digest(again, order_again)
    _, _, indonesian = planned("id")
    assert unit(indonesian, "strengths").payload["language"] == "Indonesian"
    assert all(a.digest != b.digest for a, b in zip(plan.units, indonesian.units, strict=True))
    changed = inputs.build(LIB, SCALE, PERSON, RATINGS, {**MARKS, "TEAM-1": ("+", 3.4)})
    assert selection.source_digest(changed, ranking.rank(changed.competencies)) != (
        selection.source_digest(found, order)
    )


def test_the_overall_category_is_the_band_holding_the_mean() -> None:
    assert levels.category(SCALE, 1.5) == SCALE[1]  # where two bands meet: the upper one
    assert levels.category(SCALE, 1.2) == SCALE[0]
    assert levels.category(SCALE, 3.0) == SCALE[2]
    assert levels.category(SCALE, 3.1) is None


# ── checks on generated text ─────────────────────────────────────────────────

ID_CONTRAST = checks.FORBIDDEN["id"]["strengths"][0]
TEXT = "They keep work moving and help colleagues settle on a shared plan in good time."
GOOD = [
    {"list": "development", "item": 1, "key_actions": ["PLAN-1", "PLAN-2"]},
    {"list": "strengths", "item": 2, "key_actions": ["PLAN-3"]},
]


def check(section: str, data: dict, language: str = "en", slot: int = 1) -> dict:
    _, _, plan = planned(language)
    checks.paragraph(unit(plan, section, slot), language)(data)
    return data


def test_a_good_answer_passes_and_is_trimmed() -> None:
    data = check("development", {"used_items": GOOD, "paragraph": f"  {TEXT}  "})
    assert data["paragraph"] == TEXT


@pytest.mark.parametrize(
    ("used", "problem"),
    [
        (
            [*GOOD, {"list": "advice", "item": 1, "key_actions": ["PLAN-1"]}],
            "advice item 1 was not offered",
        ),
        (
            [GOOD[0], {"list": "strengths", "item": 3, "key_actions": ["PLAN-3"]}],
            "strengths item 3 was not offered",
        ),
        ([*GOOD, GOOD[1]], "Use strengths item 2 once"),
        (
            [*GOOD, {"list": "strengths", "item": 1, "key_actions": ["TEAM-1"]}],
            "TEAM-1 is not one of the supplied key actions",
        ),
        (
            [{"list": "development", "item": 1, "key_actions": ["PLAN-1", "PLAN-2", "PLAN-3"]}],
            "development item 1 can't describe PLAN-3, whose mark is /",
        ),
        ([GOOD[0]], "Cover every key action; missing: PLAN-3"),
    ],
)
def test_used_items_must_be_offered_fit_their_marks_once_and_cover_all(used, problem) -> None:
    with pytest.raises(OutputInvalid, match=problem):
        check("development", {"used_items": used, "paragraph": TEXT})


@pytest.mark.parametrize(
    ("section", "language", "text", "problem"),
    [
        ("development", "en", f"{TEXT}\n{TEXT}", "without line breaks"),
        ("development", "en", f"On PLAN-1, {TEXT}", "framework codes PLAN-1"),
        ("development", "en", f"In TEAM work {TEXT}", "framework codes TEAM"),
        ("development", "en", f"{TEXT} Twice in 3 weeks.", "no digits"),
        ("development", "en", f"Their rating shows it. {TEXT}", "these words: rating"),
        ("strengths", "en", f"However, {TEXT}", "these words: however"),
        # The first contrast word of the Indonesian list, taken from it.
        ("strengths", "id", f"{ID_CONTRAST.title()} {TEXT}", f"these words: {ID_CONTRAST}"),
    ],
)
def test_text_checks(section: str, language: str, text: str, problem: str) -> None:
    _, _, plan = planned(language)
    target = unit(plan, section)
    used = [
        {"list": next(iter(target.offered)), "item": 1, "key_actions": [a.code]}
        for a in target.actions[:1]
    ]
    with pytest.raises(OutputInvalid, match=problem):
        checks.paragraph(target, language)({"used_items": used, "paragraph": text})


def test_words_and_codes_match_whole_words_only() -> None:
    _, _, plan = planned()
    target = unit(plan, "development")
    fine = f"Teamwork and planning matter; the scoreboard is irrelevant. {TEXT}"
    assert checks.text_problems(fine, target, "en") == []
    assert checks.text_problems(f"However, {TEXT}", target, "en") == []  # only strengths


def test_the_executive_summary_is_three_paragraphs_each_checked() -> None:
    data = check("executive_summary", {"paragraphs": [f" {TEXT} ", TEXT, TEXT]})
    assert data["paragraphs"] == [TEXT, TEXT, TEXT]
    with pytest.raises(OutputInvalid, match="without line breaks.*no digits"):
        check("executive_summary", {"paragraphs": [f"{TEXT}\n{TEXT}", f"{TEXT} 4", TEXT]})


def test_the_prompts_answer_typed_json() -> None:
    found = output.registered()
    keys = {section.prompt for section in selection.SECTIONS.values()}
    assert keys == {
        "narrative_strengths",
        "narrative_development",
        "narrative_advice",
        "narrative_competency_summary",
        "narrative_executive_summary",
    }
    assert keys <= found.keys()
    schema = found["narrative_executive_summary"].model_json_schema()
    assert schema["properties"]["paragraphs"]["minItems"] == 3
    assert schema["properties"]["paragraphs"]["maxItems"] == 3
    assert set(checks.FORBIDDEN) == set(selection.LANGUAGES)


# ── the spec ─────────────────────────────────────────────────────────────────

PROJECT = Path(__file__).resolve().parents[2]
SPEC = PROJECT / "docs" / "narratives.md"
CITE = re.compile(r"§(\d+)(?:\.(\d+))?")


def test_the_code_cites_sections_the_spec_has() -> None:
    """Every §n or §n.m that the code (on a line naming docs/narratives.md) or the spec
    itself cites is a section, or a numbered rule of one, of docs/narratives.md."""
    spec = SPEC.read_text(encoding="utf-8")
    rules: dict[str, set[str]] = {}
    for part in re.split(r"^(?=## \d+\. )", spec, flags=re.MULTILINE)[1:]:
        number = part.split(".", 1)[0].removeprefix("## ")
        rules[number] = set(re.findall(r"^(\d+)\. ", part, re.MULTILINE))
    assert list(rules) == [str(n) for n in range(1, len(rules) + 1)]
    cited = [(SPEC.name, CITE.findall(spec))]
    for path in sorted((PROJECT / "backend" / "app").rglob("*.py")):
        lines = path.read_text(encoding="utf-8").splitlines()
        found = [c for line in lines if "docs/narratives.md" in line for c in CITE.findall(line)]
        cited.append((path.name, found))
    assert sum(len(found) for _, found in cited[1:]) >= 15  # the services cite it
    wrong = [
        f"{name}: §{section}{'.' + rule if rule else ''}"
        for name, found in cited
        for section, rule in found
        if section not in rules or (rule and rule not in rules[section])
    ]
    assert wrong == []
