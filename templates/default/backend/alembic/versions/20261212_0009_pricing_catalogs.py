"""Pricing catalogs: prices come only from the models.dev catalogs of the providers the
dashboard connects (OpenAI, Anthropic, Google, Amazon Bedrock, Microsoft Foundry's
"azure", Cloudflare Workers AI). A provider priced from any other catalog goes back to its
kind's own (catalog_id blank), and the models.dev prices of other catalogs go. Manual
prices stay. Running it again changes nothing.

Revision ID: 0009
Revises: 0008
Create Date: 2026-12-12
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0009"
down_revision: str | Sequence[str] | None = "0008"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CATALOGS = ("openai", "anthropic", "google", "amazon-bedrock", "azure", "cloudflare-workers-ai")
QUOTED = ", ".join(f"'{catalog}'" for catalog in CATALOGS)
OTHER = f"catalog_id NOT IN ({QUOTED})"


def upgrade() -> None:
    op.execute(f"UPDATE master_providers SET catalog_id='' WHERE catalog_id<>'' AND {OTHER}")
    op.execute(f"DELETE FROM master_model_prices WHERE source='models.dev' AND {OTHER}")


def downgrade() -> None:
    """Nothing to undo: the catalog ids it cleared aren't kept."""
