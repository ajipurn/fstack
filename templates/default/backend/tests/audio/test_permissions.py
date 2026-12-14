"""Audio's routes need its own permissions (app/features/audio/permissions.py) and answer by
them, and the roles every database starts with hold them as revision 0014 wrote them."""

from fastapi.testclient import TestClient

from app.features.audio.permissions import AudioPermission
from tests.test_permissions import Table, answers_by, member_key, needs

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
    database: str,
) -> None:
    from app.main import create_app

    with TestClient(create_app(database), raise_server_exceptions=False) as api:
        answers_by(api, TABLE)
        key = member_key(api, [A.EDIT])
        refused = api.get("/api/audio/recordings", headers={"Authorization": f"Bearer {key}"})
        assert refused.json() == {"detail": "Your role can't view recordings and transcripts."}


def test_the_roles_checklist_shows_audios_permissions(client: TestClient) -> None:
    catalog = client.get("/api/roles/permissions").json()
    assert [entry for entry in catalog if entry["area"] == "Audio"] == [
        {"permission": "audio.view", "area": "Audio", "title": "View recordings and transcripts"},
        {
            "permission": "audio.edit",
            "area": "Audio",
            "title": "Upload, transcribe, speak and delete recordings",
        },
    ]


def test_the_roles_every_database_starts_with_hold_audios_permissions(
    client: TestClient,
) -> None:
    roles = {role["id"]: set(role["permissions"]) for role in client.get("/api/roles").json()}
    audio = {A.VIEW, A.EDIT}
    assert roles["admin"] & audio == audio
    assert roles["editor"] & audio == audio
    assert roles["viewer"] & audio == {A.VIEW}
