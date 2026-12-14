"""The Playground: a conversation with any provider's model, to try a system prompt, a
model or its settings before code runs them.

Stateless: the dashboard sends the whole conversation each turn and keeps it itself.
Images go by stored-file id (the request stays small); the bytes are read here and sent
to the provider. Read-only tools may be offered: the model's calls run here, up to
MAX_TOOL_ROUNDS answers in a turn, and come back with the reply. Every request is a row
in trans_llm_calls, under the prompt version the system message came from or under
":playground"; the logged payload names attachments by id, never their bytes.
"""

from collections.abc import Callable, Sequence
from typing import Any

from app.core.exceptions import Cancelled, Conflict, NotFound, ProviderError, Unprocessable
from app.core.utils import dumps
from app.db.session import transaction
from app.llm.backends import (
    FILTERED,
    Delta,
    ModelSpec,
    ToolDefinition,
    Turn,
    Usage,
    default_catalog,
)
from app.llm.client import Reply, chat, chat_stream
from app.llm.templates import missing, placeholders, render
from app.schemas.models import PlaygroundChat
from app.services import files, pricing, providers, runs, tools

PROMPT_KEY = ":playground"
MAX_TOOL_ROUNDS = 5

# What a streamed turn reports as it goes: {"type": "reasoning" | "text", "delta": …} while
# the model answers, {"type": "tool", "tool": {…}} as its calls run.
Emit = Callable[[dict[str, Any]], None]


def chat_turn(
    body: PlaygroundChat,
    *,
    database_url: str | None = None,
    source: str = "dashboard",
    user_id: str | None = None,
    stop: runs.Stop = runs.never,
    emit: Emit | None = None,
) -> dict[str, Any]:
    """One turn, answered whole; with `emit`, streamed: each piece of the answer and each
    tool call is emitted as it happens, and the same reply comes back at the end."""
    offered = _tools(body.tools)
    with transaction(database_url, write=False) as db:
        provider = providers.find_row(db, body.provider_id)
        if not provider["enabled"]:
            raise Conflict(f"Provider '{provider['name']}' is disabled.")
        catalog = provider["catalog_id"] or default_catalog(provider["kind"], provider["base_url"])
        rates = pricing.find_rates(db, catalog, body.model)
        reasons = pricing.reasons(db, catalog, body.model)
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
        provider,
        body.model,
        temperature=body.temperature,
        max_tokens=max_tokens,
        effort=body.reasoning_effort,
        reasons=reasons,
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
    thought: list[str] = []
    cost: float | None = 0.0
    latency = 0
    usage = Usage()
    for round_ in range(MAX_TOOL_ROUNDS + 1):
        request = {"system": system, "messages": logged, "tools": list(offered)}
        reply, spec = runs.call_with_retries(
            provider["id"],
            spec,
            lambda current: _answer(current, system, turns, definitions, emit, stop),
            request=request,
            record=record,
            retries=body.retries,
            stop=stop,
            patience=patience,
        )
        usage += reply.usage
        latency += reply.latency_ms
        if reply.reasoning:
            thought.append(reply.reasoning)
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
            shown = {"id": call.id, "name": call.name, "arguments": call.arguments}
            if emit:
                emit({"type": "tool", "tool": {**shown, "status": "running"}})
            context = tools.ToolContext(database_url)
            output, ok = tools.run(offered[call.name], call.arguments, context)
            ran.append({"name": call.name, "arguments": call.arguments, "output": output, "ok": ok})
            if emit:
                status = "done" if ok else "error"
                emit({"type": "tool", "tool": {**shown, "status": status, "output": output}})
            turns.append(Turn(role="tool", call_id=call.id, name=call.name, result=output))
            logged.append({"role": "tool", "name": call.name, "content": output[:2000]})

    return {
        "message": {"role": "assistant", "content": reply.text},
        "reasoning": "\n\n".join(thought) or None,
        "tool_calls": ran,
        "finish_reason": reply.finish_reason,
        "usage": usage.tokens(),
        "cost_usd": cost,
        # What the answer's call was billed at per 1M tokens, for the stats' breakdown.
        "rates": pricing.billed_rates(rates, reply.usage.input_tokens),
        "latency_ms": latency,
        "model": spec.model,
        "provider": provider["name"],
        "prompt": {"key": version["prompt_key"], "version": version["version"]}
        if version
        else None,
        "call_ids": record.call_ids,
    }


def _answer(
    spec: ModelSpec,
    system: str,
    turns: Sequence[Turn],
    tools: Sequence[ToolDefinition],
    emit: Emit | None,
    stop: runs.Stop,
) -> Reply:
    """One answer of the turn: whole, or streamed through `emit` (Stop ends the stream)."""
    if emit is None:
        return chat(spec, system, turns, tools)
    for item in chat_stream(spec, system, turns, tools):
        if isinstance(item, Delta):
            if stop():
                raise Cancelled("Run stopped.")
            emit({"type": item.kind, "delta": item.text})
        else:
            return item
    raise ProviderError("The provider ended its answer without finishing it.")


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


def available() -> list[dict[str, Any]]:
    """Every registered tool, read-only ones first (the Playground offers only those)."""
    return tools.public_list()
