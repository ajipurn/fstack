"""Settings. Every env var is a field here, or in the settings.py of the feature it belongs to
(`FeatureSettings`) — never read os.environ elsewhere."""

from functools import lru_cache
from pathlib import Path
from typing import Annotated, Any, Literal

from pydantic import Field, PrivateAttr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from app.core.discover import collect, parts

BACKEND_ROOT = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="APP_", env_file=BACKEND_ROOT / ".env", extra="ignore"
    )

    app_name: str = "Fstack Starter"
    environment: Literal["development", "production", "test"] = "development"
    database_url: str = "mysql+pymysql://root@127.0.0.1:3306/fstack_starter"
    allowed_origins: Annotated[list[str], NoDecode] = [
        "http://127.0.0.1:5710",
        "http://localhost:5710",
    ]
    cookie_secure: bool = False
    encryption_key: str = ""
    session_hours: int = Field(default=12, ge=1, le=24 * 30)

    # One key opens the dashboard and the API (Authorization: Bearer). 32+ random chars.
    access_key: str = ""

    bootstrap_provider_kind: str = ""
    bootstrap_provider_base_url: str = ""
    bootstrap_provider_api_key: str = ""
    bootstrap_model: str = ""

    log_llm_payloads: bool = False
    models_dev_url: str = "https://models.dev/api.json"
    # models.dev's per-provider catalog with audio, image and per-unit prices (minutes,
    # characters), which api.json leaves out. `{catalog}` is the provider id; blank = skip.
    models_dev_v2_url: str = "https://models.dev/experimental/v2.0/providers/{catalog}.json"
    llm_timeout_seconds: float = Field(default=120, gt=0)
    # Requests in flight to one provider model from this process, at most. Below it, each
    # model's allowance halves on a rate limit and grows back on success (app/llm/throttle.py).
    llm_max_in_flight: int = Field(default=32, ge=1, le=1024)
    # A job mostly waits for a model, so one process runs many at once.
    worker_concurrency: int = Field(default=16, ge=1, le=16)

    # Uploaded and generated files (images sent to models, audio). On disk under data_dir
    # unless s3_bucket is set; then in that bucket, under s3_prefix. Blank S3 keys use the
    # AWS default credential chain (an instance role, AWS_PROFILE…).
    data_dir: Path = BACKEND_ROOT / ".data" / "files"
    s3_bucket: str = ""
    s3_prefix: str = "files/"
    s3_region: str = ""
    s3_endpoint_url: str = ""  # an S3-compatible service (MinIO, R2); blank = AWS
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    image_max_mb: int = Field(default=20, ge=1, le=100)
    audio_max_mb: int = Field(default=500, ge=1, le=2048)
    # The longest a recording may last (an upload, or speech a model made), in minutes.
    audio_max_minutes: int = Field(default=240, ge=1, le=1440)

    @field_validator("allowed_origins", mode="before")
    @classmethod
    def split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [item.strip() for item in value.split(",") if item.strip()]
        return value

    def require_safe_runtime(self) -> None:
        """Fail at startup instead of silently running production on dev fallbacks."""
        if self.environment != "production":
            return
        problems = []
        if len(self.access_key.strip()) < 32:
            problems.append("APP_ACCESS_KEY must be set (32+ random characters).")
        if not self.encryption_key.strip():
            problems.append("APP_ENCRYPTION_KEY must be set (32-byte key).")
        if not self.cookie_secure:
            problems.append("APP_COOKIE_SECURE must be true behind HTTPS.")
        if problems:
            raise RuntimeError(" ".join(problems))

    _features: dict[type, Any] = PrivateAttr(default_factory=dict)

    def feature[S: FeatureSettings](self, kind: type[S]) -> S:
        """A feature's own settings, `kind` being the class in its settings.py. Read once and
        kept with these, so `get_settings.cache_clear()` rereads both."""
        if kind not in self._features:
            self._features[kind] = kind()
        return self._features[kind]


class FeatureSettings(BaseSettings):
    """What the `Settings` of a feature's settings.py extends. Its fields are read as the
    core's are: `widgets_url` is APP_WIDGETS_URL, from the environment or backend/.env."""

    model_config = Settings.model_config


@lru_cache
def get_settings() -> Settings:
    return Settings()


def feature_settings() -> tuple[FeatureSettings, ...]:
    """Every feature's settings, in feature order. A name that two of them define, or one of
    them and the core, is an error naming both: they would read one variable. The API and the
    worker call it as they start, so a value that doesn't fit stops them there, as the
    core's do, and so does a settings module without a `Settings` of this kind."""
    found = parts("settings")
    for module in found:
        kind = getattr(module, "Settings", None)
        if not (isinstance(kind, type) and issubclass(kind, FeatureSettings)):
            raise RuntimeError(
                f"{module.__name__} has no Settings(FeatureSettings): a feature's settings"
                " module holds its env vars."
            )
    collect(
        Settings.model_fields,
        "settings",
        "Settings",
        items=lambda kind: kind.model_fields.items(),
    )
    return tuple(get_settings().feature(module.Settings) for module in found)
