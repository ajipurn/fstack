"""Integration's rule `integration@1` (app/services/integration/rules.py), pure: weights and
where they come from, required and optional instruments, the neutral band, instruments of
competency scope, the rating lookup, statuses, and the digests."""

import pytest

from app.services.integration.rules import (
    MISSING,
    RULES,
    Framework,
    Instrument,
    Params,
    Result,
    colour_of,
    combinations,
    digest,
    integration_v1,
    suggested,
)

SIM = Instrument("SIM", "Simulation", "key_action", "score", True, 1)
INT = Instrument("INT", "Interview", "key_action", "level", True, 2, 1, 5, 2, 4)
PQ = Instrument("PQ", "Personality questionnaire", "competency", "colour", False, 3)
FRAME = Framework("Lead", (("PLAN", ("PLAN-1", "PLAN-2")), ("TEAM", ("TEAM-1",))))


def lookup() -> dict[tuple[int, int, int, int], int]:
    return {
        (count, red, yellow, green): suggested(count, red, green, (1, 2, 3, 4, 5))
        for count in (1, 2)
        for red, yellow, green in combinations(count)
    }


def params(**weights: dict[str, int]) -> Params:
    sets = {("default", ""): {"SIM": 400, "INT": 350, "PQ": 250}}
    for key, found in weights.items():
        scope, _, code = key.partition("__")
        sets[(scope, code.replace("_", "-"))] = found
    return Params("integration@1", 0.75, 0.20, (SIM, INT, PQ), sets, lookup())


def everything(**overrides: Result) -> dict[tuple[str, str], Result]:
    """Every result there, all green-ish, unless overridden by `<INSTRUMENT>__<target>`."""
    found = {
        ("SIM", "PLAN-1"): Result(value=0.6),
        ("SIM", "PLAN-2"): Result(value=0.6),
        ("SIM", "TEAM-1"): Result(value=0.6),
        ("INT", "PLAN-1"): Result(value=5),
        ("INT", "PLAN-2"): Result(value=5),
        ("INT", "TEAM-1"): Result(value=5),
        ("PQ", "PLAN"): Result(colour="green"),
        ("PQ", "TEAM"): Result(colour="green"),
    }
    for key, result in overrides.items():
        instrument, _, target = key.partition("__")
        found[(instrument, target.replace("_", "-"))] = result
    return found


def ka(outcome, code: str):
    return next(found for found in outcome.key_actions if found.code == code)


def competency(outcome, code: str):
    return next(found for found in outcome.competencies if found.code == code)


def test_the_score_is_the_weighted_mean_of_the_points() -> None:
    outcome = integration_v1(FRAME, params(), everything(INT__PLAN_1=Result(value=3)))
    found = ka(outcome, "PLAN-1")
    # SIM 0.6 × 0.40 + INT level 3 (yellow, 0) × 0.35 + PQ green (0.75) × 0.25
    assert found.score == pytest.approx(0.4275)
    assert (found.status, found.colour, found.mark, found.weights_from) == (
        "final", "green", "+", "default",
    )  # fmt: skip
    shares = {c.instrument: (c.points, c.used) for c in found.contributions}
    assert shares == {"SIM": (0.6, 0.4), "INT": (0.0, 0.35), "PQ": (0.75, 0.25)}
    assert outcome.status == "final"


def test_a_level_takes_its_instruments_colour_bands() -> None:
    colours = {
        level: next(
            c.colour
            for c in ka(
                integration_v1(FRAME, params(), everything(INT__TEAM_1=Result(value=level))),
                "TEAM-1",
            ).contributions
            if c.instrument == "INT"
        )
        for level in range(1, 6)
    }
    assert colours == {1: "red", 2: "red", 3: "yellow", 4: "green", 5: "green"}


def test_the_neutral_band_holds_its_edges() -> None:
    assert colour_of(0.2, 0.2) == "yellow"
    assert colour_of(-0.2, 0.2) == "yellow"
    assert colour_of(0.1 + 0.1, 0.2) == "yellow"  # 0.2 as floats add up to it
    assert colour_of(0.2000001, 0.2) == "green"
    assert colour_of(-0.2000001, 0.2) == "red"
    assert colour_of(0.0, 0.0) == "yellow"


def test_custom_sets_win_key_action_over_competency_over_default() -> None:
    found = params(
        competency__PLAN={"SIM": 500, "INT": 500},
        key_action__PLAN_2={"INT": 600, "PQ": 400, "SIM": 0},
    )
    outcome = integration_v1(FRAME, found, everything())
    assert ka(outcome, "PLAN-1").weights_from == "competency"
    assert ka(outcome, "PLAN-2").weights_from == "key_action"
    assert ka(outcome, "TEAM-1").weights_from == "default"
    # An instrument at 0 doesn't assess the key action: no contribution, never waited for.
    assert [c.instrument for c in ka(outcome, "PLAN-2").contributions] == ["INT", "PQ"]
    assert [c.instrument for c in ka(outcome, "PLAN-1").contributions] == ["SIM", "INT"]
    outcome = integration_v1(FRAME, found, everything(SIM__PLAN_2=Result(reason="not_rated")))
    assert ka(outcome, "PLAN-2").status == "final"


def test_a_missing_required_result_keeps_the_key_action_pending() -> None:
    results = everything(INT__PLAN_2=Result(reason="not_rated"))
    del results[("SIM", "TEAM-1")]
    outcome = integration_v1(FRAME, params(), results)
    plan_2, team_1 = ka(outcome, "PLAN-2"), ka(outcome, "TEAM-1")
    assert (plan_2.status, plan_2.score, plan_2.colour, plan_2.mark) == (
        "pending", None, None, None,
    )  # fmt: skip
    assert plan_2.waiting == ("INT",) and team_1.waiting == ("SIM",)
    reasons = {c.instrument: c.reason for c in team_1.contributions}
    assert reasons["SIM"] == MISSING
    # What is there still shows, without a share of a score there isn't.
    assert {c.instrument: c.used for c in plan_2.contributions} == {
        "SIM": None, "INT": None, "PQ": None,
    }  # fmt: skip
    assert competency(outcome, "PLAN").status == "pending"
    assert competency(outcome, "PLAN").reason == "Waiting for PLAN-2."
    assert outcome.status == "pending"
    assert outcome.reasons == ("Waiting for INT on PLAN-2 (not rated); SIM on TEAM-1.",)


def test_a_missing_optional_result_is_left_out_and_its_weight_spread() -> None:
    results = everything(PQ__PLAN=Result(reason="flagged", note="Too short to rate."))
    outcome = integration_v1(FRAME, params(), results)
    found = ka(outcome, "PLAN-1")
    assert found.status == "provisional" and found.left_out == ("PQ",)
    shares = {c.instrument: c.used for c in found.contributions}
    assert shares["SIM"] == pytest.approx(400 / 750)
    assert shares["INT"] == pytest.approx(350 / 750)
    assert shares["PQ"] is None
    pq = next(c for c in found.contributions if c.instrument == "PQ")
    assert (pq.reason, pq.note) == ("flagged", "Too short to rate.")
    assert found.score == pytest.approx(0.6 * 400 / 750 + 0.75 * 350 / 750)
    assert competency(outcome, "PLAN").status == "provisional"
    assert competency(outcome, "TEAM").status == "final"
    assert outcome.status == "provisional"


def test_nothing_left_is_pending_even_when_every_instrument_is_optional() -> None:
    optional = Params(
        "integration@1",
        0.75,
        0.2,
        (Instrument("PQ", "PQ", "competency", "colour", False, 1),),
        {("default", ""): {"PQ": 1000}},
        lookup(),
    )
    outcome = integration_v1(FRAME, optional, {("PQ", "PLAN"): Result(colour="red")})
    assert ka(outcome, "PLAN-1").colour == "red" and ka(outcome, "PLAN-1").status == "final"
    assert ka(outcome, "TEAM-1").status == "pending"
    assert ka(outcome, "TEAM-1").left_out == ("PQ",)


def test_a_competency_instrument_gives_every_key_action_its_result() -> None:
    outcome = integration_v1(
        FRAME, params(), everything(PQ__PLAN=Result(colour="red"), PQ__TEAM=Result(colour="yellow"))
    )
    points = {
        found.code: next(c.points for c in found.contributions if c.instrument == "PQ")
        for found in outcome.key_actions
    }
    assert points == {"PLAN-1": -0.75, "PLAN-2": -0.75, "TEAM-1": 0.0}


def test_no_default_set_keeps_every_key_action_pending() -> None:
    bare = Params("integration@1", 0.75, 0.2, (SIM, INT, PQ), {}, lookup())
    outcome = integration_v1(FRAME, bare, everything())
    assert {found.status for found in outcome.key_actions} == {"pending"}
    assert outcome.reasons == ("The level has no default weights.",)


def test_the_competency_rating_comes_from_the_lookup() -> None:
    results = everything(
        SIM__PLAN_2=Result(value=-1), INT__PLAN_2=Result(value=1), PQ__PLAN=Result(colour="red")
    )
    outcome = integration_v1(FRAME, params(), results)
    assert ka(outcome, "PLAN-2").colour == "red"
    assert ka(outcome, "PLAN-1").colour == "green"  # 0.6·.4 + 0.75·.35 − 0.75·.25
    plan = competency(outcome, "PLAN")
    assert (plan.red, plan.yellow, plan.green, plan.rating) == (1, 0, 1, 3)
    assert competency(outcome, "TEAM").rating == 5


def test_a_combination_the_lookup_lacks_has_no_rating() -> None:
    found = params()
    table = {key: rating for key, rating in found.lookup.items() if key[0] != 1}
    found = Params(found.rule, 0.75, 0.2, found.instruments, found.weights, table)
    outcome = integration_v1(FRAME, found, everything())
    team = competency(outcome, "TEAM")
    assert (team.status, team.rating) == ("no_lookup", None)
    assert team.reason == (
        "The rating lookup has no rating for 1 key actions with 0 red, 0 yellow and 1 green."
    )
    assert outcome.status == "pending"
    assert outcome.reasons == (team.reason,)


def test_the_fill_rule_spreads_the_colours_over_the_rating_levels() -> None:
    scores = (1, 2, 3, 4, 5)
    # (red, yellow, green) from all red to all green
    assert [suggested(4, r, g, scores) for r, _, g in combinations(4)] == [
        1, 2, 2, 2, 3, 3, 3, 3, 4, 4, 3, 4, 4, 5, 5,
    ]  # fmt: skip
    assert combinations(2) == [(2, 0, 0), (1, 1, 0), (1, 0, 1), (0, 2, 0), (0, 1, 1), (0, 0, 2)]
    assert suggested(1, 1, 0, scores) == 1 and suggested(1, 0, 1, scores) == 5
    assert suggested(1, 0, 0, scores) == 3
    assert suggested(2, 0, 1, (10, 20, 30)) == 30  # 0.75 of the way: 1.5, half up
    assert suggested(3, 0, 0, (7,)) == 7


def test_the_snapshot_covers_what_the_results_depend_on() -> None:
    base = digest(params().snapshot(FRAME))
    assert digest(params().snapshot(FRAME)) == base
    renamed = Params(
        "integration@1",
        0.75,
        0.20,
        (Instrument("SIM", "Renamed", "key_action", "score", True, 1, description="x"), INT, PQ),
        params().weights,
        lookup(),
    )
    assert digest(renamed.snapshot(FRAME)) == base  # a name or description computes nothing
    banded = Params("integration@1", 0.75, 0.25, (SIM, INT, PQ), params().weights, lookup())
    assert digest(banded.snapshot(FRAME)) != base
    assert digest(params(key_action__TEAM_1={"SIM": 1000}).snapshot(FRAME)) != base
    unused = Params(
        "integration@1", 0.75, 0.2, (SIM, INT, PQ), params().weights, {**lookup(), (7, 7, 0, 0): 1}
    )
    assert digest(unused.snapshot(FRAME)) == base  # no competency has 7 key actions


def test_every_rule_is_registered() -> None:
    assert {"integration@1": integration_v1} == RULES
