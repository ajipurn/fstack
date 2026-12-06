"""The Playground: a conversation with any provider's model, to try a system prompt, a
model or its settings before code runs them.

Stateless: the dashboard sends the whole conversation each turn and keeps it itself.
Images go by stored-file id (the request stays small); the bytes are read here and sent
to the provider. Read-only tools may be offered: the model's calls run here, up to
MAX_TOOL_ROUNDS answers in a turn, and come back with the reply. Every request is a row
in trans_llm_calls, under the prompt version the system message came from or under
":playground"; the logged payload names attachments by id, never their bytes.
"""

from typing import Any

from app.core.exceptions import Cancelled, Conflict, NotFound, ProviderError, Unprocessable
from app.core.utils import dumps
from app.db.session import transaction
from app.llm.backends import FILTERED, CalledTool, Turn, default_catalog
from app.llm.client import Reply, chat
from app.llm.templates import missing, placeholders, render
from app.schemas.models import PlaygroundChat
from app.services import files, pricing, providers, runs, tools

PROMPT_KEY = ":playground"
MAX_TOOL_ROUNDS = 5


def chat_turn(
    body: PlaygroundChat,
    *,
    database_url: str | None = None,
    source: str = "dashboard",
    user_id: str | None = None,
    stop: runs.Stop = runs.never,
) -> dict[str, Any]:
    offered = _tools(body.tools)
    with transaction(database_url, write=False) as db:
        provider = providers.find_row(db, body.provider_id)
        if not provider["enabled"]:
            raise Conflict(f"Provider '{provider['name']}' is disabled.")
        catalog = provider["catalog_id"] or default_catalog(provider["kind"], provider["base_url"])
        rates = pricing.find_rates(db, catalog, body.model)
        version = _version(db, body.prompt_version_id)
        attached = {
            file_id: files.get(db, file_id, purpose="attachment")
            for message in body.messages
            for file_id in message.attachments
        }
    if any(row["content_type"] not in files.IMAGES for row in attached.values()):
        raise Unprocessable("Only images can be attached to a message.")

    texts = [body.system, *(m.content for m in body.messages if m.role == "user")]
    absent = missing(placeholders(*texts), body.variables)
    if absent:
        raise Unprocessable(f"Missing variables: {', '.join(absent)}.")
    system = render(body.system, body.variables)
    images = {file_id: files.read(row) for file_id, row in attached.items()}
    turns: list[Turn] = [
        Turn(
            role=m.role,
            text=render(m.content, body.variables) if m.role == "user" else m.content,
            images=tuple((images[i], attached[i]["content_type"]) for i in m.attachments),
        )
        for m in body.messages
    ]

    max_tokens = body.max_tokens
    if max_tokens is None and provider["kind"] == "anthropic":
        max_tokens = (rates.output_limit if rates else None) or runs.ANTHROPIC_MAX_TOKENS
    spec = providers.spec_for(
        provider, body.model, temperature=body.temperature, max_tokens=max_tokens
    )
    record = runs.Recorder(
        provider=provider,
        model=body.model,
        prompt_key=version["prompt_key"] if version else PROMPT_KEY,
        version=version,
        rates=rates,
        database_url=database_url,
        source=source,
        user_id=user_id,
        job_id=None,
    )
    patience = runs.Patience(runs.MAX_WAIT_SECONDS)
    logged: list[dict[str, Any]] = [
        {
            "role": m.role,
            "content": m.content,
            **({"attachments": m.attachments} if m.attachments else {}),
        }
        for m in body.messages
    ]
    definitions = [tool.definition() for tool in offered.values()]
    ran: list[dict[str, Any]] = []
    cost: float | None = 0.0
    latency = 0
    usage = None
    for round_ in range(MAX_TOOL_ROUNDS + 1):
        request = {"system": system, "messages": logged, "tools": list(offered)}
        reply, spec = runs.call_with_retries(
            provider["id"],
            spec,
            lambda current: chat(current, system, turns, definitions),
            request=request,
            record=record,
            retries=body.retries,
            stop=stop,
            patience=patience,
        )
        usage = reply.usage if usage is None else usage + reply.usage
        latency += reply.latency_ms
        call_cost = pricing.cost_usd(rates, reply.usage)
        cost = None if cost is None or call_cost is None else cost + call_cost
        answer = reply.text or dumps([vars(call) for call in reply.calls])
        if problem := _unusable(reply, offered):
            record(reply.usage, reply.latency_ms, "error", problem, request, answer)
            raise (Unprocessable if reply.truncated else ProviderError)(problem)
        record(reply.usage, reply.latency_ms, "ok", None, request, answer)
        if not reply.calls:
            break
        if round_ == MAX_TOOL_ROUNDS:
            raise Unprocessable(
                f"The model kept calling tools ({MAX_TOOL_ROUNDS} rounds): ask it to answer."
            )
        turns.append(Turn(role="assistant", text=reply.text, calls=reply.calls))
        logged.append(
            {"role": "assistant", "content": reply.text, "calls": [vars(c) for c in reply.calls]}
        )
        for call in reply.calls:
            if stop():
                raise Cancelled("Run stopped.")
            output, ok = _call(offered, call, database_url)
            ran.append({"name": call.name, "arguments": call.arguments, "output": output, "ok": ok})
            turns.append(Turn(role="tool", call_id=call.id, name=call.name, result=output))
            logged.append({"role": "tool", "name": call.name, "content": output[:2000]})

    assert usage is not None
    return {
        "message": {"role": "assistant", "content": reply.text},
        "tool_calls": ran,
        "finish_reason": reply.finish_reason,
        "usage": usage.tokens(),
        "cost_usd": cost,
        "latency_ms": latency,
        "model": spec.model,
        "provider": provider["name"],
        "prompt": {"key": version["prompt_key"], "version": version["version"]}
        if version
        else None,
        "call_ids": record.call_ids,
    }


def _tools(names: list[str]) -> dict[str, tools.AppTool]:
    offered = {}
    for name in dict.fromkeys(names):
        tool = tools.find(name)
        if tool is None:
            raise Unprocessable(f"There's no tool named '{name}'.")
        if not tool.read_only:
            raise Unprocessable(
                f"{name} changes something: the Playground offers read-only tools only."
            )
        offered[name] = tool
    return offered


def _version(db: Any, version_id: str | None) -> dict[str, Any] | None:
    if not version_id:
        return None
    row = db.execute(
        "SELECT id, prompt_key, version, digest FROM master_prompt_versions WHERE id=?",
        (version_id,),
    ).fetchone()
    if not row:
        raise NotFound("That prompt version doesn't exist.")
    return dict(row)


def _unusable(reply: Reply, offered: dict[str, tools.AppTool]) -> str | None:
    if reply.truncated:
        return "The answer was cut off at max_tokens. Raise it, or ask for less."
    if reply.finish_reason == FILTERED:
        return "The provider withheld the answer (content filter)."
    if not reply.text and not reply.calls:
        return "The model returned an empty answer."
    unknown = [call.name for call in reply.calls if call.name not in offered]
    if unknown:
        return f"The model called a tool it wasn't offered: {', '.join(unknown)}."
    return None


def _call(
    offered: dict[str, tools.AppTool], call: CalledTool, database_url: str | None
) -> tuple[str, bool]:
    return tools.run(offered[call.name], call.arguments, tools.ToolContext(database_url))


def available() -> list[dict[str, Any]]:
    """Every registered tool, read-only ones first (the Playground offers only those)."""
    listed = sorted(tools.registered().values(), key=lambda t: (not t.read_only, t.name))
    return [tool.public() for tool in listed]
