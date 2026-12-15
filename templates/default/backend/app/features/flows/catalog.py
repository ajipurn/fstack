"""The flows there are: list a flow of your own here (a `Flow`, see flow.py and digest.py),
and its page, its runs and its job come with it."""

from app.features.flows import digest
from app.features.flows.flow import Flow

FLOWS: tuple[Flow, ...] = (digest.FLOW,)
