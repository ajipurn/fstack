"""What a role may do with Audio. They join the registry after the core's
(app/core/permissions.py), in the Audio area of the roles checklist."""

from enum import StrEnum

from app.core.permissions import Spec


class AudioPermission(StrEnum):
    VIEW = "audio.view"
    EDIT = "audio.edit"


PERMISSIONS = (
    Spec(AudioPermission.VIEW, "Audio", "View recordings and transcripts"),
    Spec(AudioPermission.EDIT, "Audio", "Upload, transcribe, speak and delete recordings"),
)
