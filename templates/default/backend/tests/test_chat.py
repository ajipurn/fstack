"""A conversation in each provider's wire format: images, tool calls and their results."""

import pytest

from app.llm import backends as b
from app.llm.backends import CalledTool, ToolDefinition, Turn

PNG = b"\x89PNG\r\n\x1a\n\x01\x01\x01\x01"
B64 = "iVBORw0KGgoBAQEB"
TURNS = [
    Turn("user", "hi", images=((PNG, "image/png"),)),
    Turn("assistant", "", calls=(CalledTool("c1", "t", {"a": 1}), CalledTool("c2", "t", {}))),
    Turn("tool", call_id="c1", name="t", result="r1"),
    Turn("tool", call_id="c2", name="t", result="r2"),
    Turn("user", "next"),
]
TOOL = ToolDefinition(
    "t",
    "d",
    {
        "type": "object",
        "title": "X",
        "properties": {"a": {"type": "integer", "title": "A"}},
        "required": ["a"],
    },
)
PLAIN = {"type": "object", "properties": {"a": {"type": "integer"}}, "required": ["a"]}


def model(kind: str, protocol: str = "chat"):
    secret = {"api_key": "k", "aws_access_key_id": "a", "aws_secret_access_key": "s"}
    return b.build_model(b.ModelSpec(kind, protocol, "m", "", "us-east-1", secret, None, 100, 5))


def test_anthropic_groups_tool_results_into_one_user_turn() -> None:
    m = model("anthropic")
    sent = b.chat_messages(m, "sys", TURNS)
    assert sent[1]["content"][1] == {
        "type": "image",
        "source": {"type": "base64", "media_type": "image/png", "data": B64},
    }
    assert [c["id"] for c in sent[2]["content"]] == ["c1", "c2"]
    assert sent[3] == {
        "role": "user",
        "content": [
            {"type": "tool_result", "tool_use_id": "c1", "content": "r1"},
            {"type": "tool_result", "tool_use_id": "c2", "content": "r2"},
        ],
    }
    assert b.tool_definitions(m, [TOOL]) == [
        {"name": "t", "description": "d", "input_schema": PLAIN}
    ]


def test_bedrock_sends_image_bytes_and_tool_results_together() -> None:
    m = model("bedrock")
    sent = b.chat_messages(m, "sys", TURNS)
    assert sent[1]["content"][1] == {"image": {"format": "png", "source": {"bytes": PNG}}}
    assert [r["toolResult"]["toolUseId"] for r in sent[3]["content"]] == ["c1", "c2"]
    assert b.tool_definitions(m, [TOOL]) == [
        {"name": "t", "description": "d", "inputSchema": {"json": PLAIN}}
    ]


def test_gemini_keeps_the_image_type_and_answers_each_call() -> None:
    m = model("google")
    sent = b.chat_messages(m, "sys", TURNS)
    assert sent[1]["parts"][1] == {"inline_data": {"mime_type": "image/png", "data": B64}}
    assert sent[2]["role"] == "model"
    responses = [p["function_response"]["id"] for s in sent[3:5] for p in s["parts"]]
    assert responses == ["c1", "c2"]
    assert b.tool_definitions(m, [TOOL]) == [{"name": "t", "description": "d", "parameters": PLAIN}]


@pytest.mark.parametrize("protocol", ["chat", "responses"])
def test_openai_takes_a_data_uri_and_a_closed_schema(protocol: str) -> None:
    m = model("openai", protocol)
    sent = b.chat_messages(m, "", TURNS)
    assert f"data:image/png;base64,{B64}" in str(sent[0])
    assert [d["parameters"]["additionalProperties"] for d in b.tool_definitions(m, [TOOL])] == [
        False
    ]


def test_optional_arguments_keep_their_type() -> None:
    schema = {
        "type": "object",
        "properties": {"days": {"anyOf": [{"type": "integer"}, {"type": "null"}], "default": None}},
    }
    defined = b.tool_definitions(model("google"), [ToolDefinition("u", "", schema)])
    assert defined[0]["parameters"]["properties"] == {"days": {"type": "integer"}}


def test_an_image_type_the_providers_dont_take_is_refused() -> None:
    with pytest.raises(ValueError):
        b.image_content(model("openai"), b"x", "image/svg+xml")
