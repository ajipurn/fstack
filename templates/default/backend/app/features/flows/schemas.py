"""Flows' request bodies. A run's `input` is checked against its flow's own model
(`Flow.input`) by the service, which knows the flow."""

from typing import Any

from pydantic import Field

from app.schemas.models import Model


class FlowRunCreate(Model):
    input: dict[str, Any] = Field(default_factory=dict)
    provider_id: str = Field(min_length=1, max_length=80)
    model: str = Field(min_length=1, max_length=200)
