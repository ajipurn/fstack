"""Audio's routes need its own permissions (app/features/audio/permissions.py) and answer by
them."""

from fastapi.testclient import TestClient

from app.core.permissions import Spec, registry
from app.features.audio.permissions import AudioPermission
from tests.keys import key_for
from tests.test_permissions import Table, answers_by, needs

A = AudioPermission
TABLE: Table = {
    ("GET", "/api/audio/recordings"): (A.VIEW,),
    ("GET", "/api/audio/recordings/{recording_id}"): (A.VIEW,),
    ("GET", "/api/audio/recordings/{recording_id}/waveform"): (A.VIEW,),
    ("DELETE", "/api/audio/recordings/{recording_id}"): (A.EDIT,),
    ("POST", "/api/audio/recordings/{recording_id}/transcriptions"): (A.EDIT,),
    ("GET", "/api/audio/recordings/{recording_id}/transcriptions"): (A.VIEW,),
    ("GET", "/api/audio/transcriptions/{transcript_id}"): (A.VIEW,),
    ("POST", "/api/audio/transcriptions/{transcript_id}/resume"): (A.EDIT,),
    ("POST", "/api/audio/speech"): (A.EDIT,),
    ("POST", "/api/uploads/recordings"): (A.EDIT,),
}


def test_audios_routes_need_what_the_table_says(database: str) -> None:
    declared, wanted = needs(database, TABLE)
    assert declared == wanted


def test_a_role_without_audios_permission_gets_403_and_one_with_it_gets_through(
    database: str, keyring: None
) -> None:
    from app.main import create_app

    with TestClient(create_app(database), raise_server_exceptions=False) as api:
        answers_by(api, TABLE)
        key = key_for([A.EDIT])
        refused = api.get("/api/audio/recordings", headers={"Authorization": f"Bearer {key}"})
        assert refused.json() == {"detail": "Your role can't view recordings and transcripts."}


def test_audios_permissions_join_the_registry_in_the_audio_area() -> None:
    """With the titles a role's checklist and a 403 show."""
    assert [spec for spec in registry() if spec.area == "Audio"] == [
        Spec("audio.view", "Audio", "View recordings and transcripts"),
        Spec("audio.edit", "Audio", "Upload, transcribe, speak and delete recordings"),
    ]
