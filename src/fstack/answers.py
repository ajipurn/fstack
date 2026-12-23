"""A project's answers (names, ports, accent, package manager, parts, features) and `.fstack.json`,
where they are kept."""

from __future__ import annotations

import hashlib
import json
import re
import subprocess
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING

from fstack import __version__, merge
from fstack.output import FstackError, is_control, shown
from fstack.tools import find

if TYPE_CHECKING:
    from fstack.template import Template


META = ".fstack.json"

STARTER = {
    "slug": "fstack-starter",
    "snake": "fstack_starter",
    "title": "Fstack Starter",
    "api_port": "8710",
    "web_port": "5710",
    "accent": "#2f3037",
}


def check_title(title: str) -> None:
    """A title is printed and written into every project file that names it: plain text only."""
    if any(is_control(c) for c in title):
        raise ValueError(f"title “{shown(title)}” has control characters: use plain text")


@dataclass(frozen=True)
class Names:
    slug: str
    snake: str
    title: str

    @classmethod
    def from_raw(cls, raw: str, title: str | None) -> Names:
        words = re.findall(r"[a-zA-Z0-9]+", raw)
        if not words:
            raise SystemExit(f"invalid project name: {raw!r}")
        slug = "-".join(w.lower() for w in words)
        if not slug[0].isalpha():
            raise SystemExit("project name must start with a letter")
        try:
            check_title(title or "")
        except ValueError as exc:
            raise SystemExit(str(exc)) from None
        return cls(
            slug=slug,
            snake=slug.replace("-", "_"),
            title=title or " ".join(w[:1].upper() + w[1:] for w in words),
        )


def ink_for(hex_color: str) -> str:
    """Readable text color on top of the accent (WCAG relative luminance)."""
    channels = [int(hex_color[i : i + 2], 16) / 255 for i in (1, 3, 5)]
    linear = [c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4 for c in channels]
    luminance = 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
    return "#131316" if luminance > 0.4 else "#ffffff"


def default_ports(slug: str) -> tuple[int, int]:
    """Stable, collision-resistant ports per project so several can run at once."""
    n = int(hashlib.sha1(slug.encode()).hexdigest(), 16) % 90
    return 8100 + n * 10, 5200 + n * 10


SLUG = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*")
HEX = re.compile(r"#[0-9a-fA-F]{6}")
PMS = ("bun", "pnpm")
# The answers a template may use (besides name and title), with their `fstack new` flags.
ANSWER_FLAGS = {"api_port": "--api-port", "web_port": "--web-port", "accent": "--accent", "pm": "--pm"}


def _port(value: object, key: str) -> int:
    if isinstance(value, str) and value.isdigit():
        value = int(value)
    if not isinstance(value, int) or isinstance(value, bool) or not 0 < value < 65536:
        raise ValueError(f"{key} {value!r} isn't a port number")
    return value


@dataclass(frozen=True)
class Answers:
    """Everything that turns the starter into one project; kept in .fstack.json.
    None = the template doesn't use it (its starter token, if any, stays as it is)."""

    names: Names
    api_port: int | None = None
    web_port: int | None = None
    accent: str | None = None
    pm: str | None = None
    # The pm version written into package.json, frozen per project so renders are reproducible.
    pm_version: str | None = None
    features: frozenset[str] = frozenset()  # the template's features the project has
    parts: frozenset[str] | None = None  # the template's parts the project has; None = every one

    def replacements(self) -> list[tuple[re.Pattern[str], Callable[[re.Match[str]], str]]]:
        def literal(value: str) -> Callable[[re.Match[str]], str]:
            return lambda _: value  # a function, so a `\` in a title is never read as an escape

        rules = [
            (re.compile(re.escape(STARTER["slug"])), literal(self.names.slug)),
            (re.compile(re.escape(STARTER["snake"])), literal(self.names.snake)),
            (re.compile(re.escape(STARTER["title"])), literal(self.names.title)),
        ]
        if self.api_port is not None:
            rules.append((re.compile(rf"\b{STARTER['api_port']}\b"), literal(str(self.api_port))))
        if self.web_port is not None:
            rules.append((re.compile(rf"\b{STARTER['web_port']}\b"), literal(str(self.web_port))))
        if self.accent is not None:
            ink = ink_for(self.accent)
            rules.append((re.compile(re.escape(STARTER["accent"]), re.I), literal(self.accent)))
            rules.append((re.compile(r"#ffffff(; /\* fstack:accent-ink \*/)"), lambda m: ink + m.group(1)))
        return rules

    def with_defaults(self, asks: tuple[str, ...]) -> Answers:
        """Fill what `asks` needs but these answers lack, the way `fstack new` would."""
        api_port, web_port = default_ports(self.names.slug)
        defaults: dict[str, object] = {
            "api_port": api_port,
            "web_port": web_port,
            "accent": STARTER["accent"],
            "pm": PMS[0],
        }
        filled = replace(self, **{k: v for k, v in defaults.items() if k in asks and getattr(self, k) is None})
        if filled.pm is not None and filled.pm_version is None:
            filled = replace(filled, pm_version=tool_version(filled.pm) or "latest")
        return filled

    def fields(self) -> dict[str, object]:
        """For `{api_port}`-style placeholders in a template's manifest."""
        values = {k: getattr(self, k) for k in ANSWER_FLAGS if getattr(self, k) is not None}
        return {"name": self.names.slug, "title": self.names.title, **values}

    def to_meta(self, template: Template, commit: str | None, dirty: bool = False) -> dict[str, object]:
        meta: dict[str, object] = {
            "fstack": __version__,
            "commit": commit,
            "template": template.name,
            "name": self.names.slug,
            "title": self.names.title,
        }
        meta.update({key: getattr(self, key) for key in template.asks})
        if "pm" in template.asks:
            meta["pm_version"] = self.pm_version
        if template.parts:
            meta["parts"] = sorted(template.parts if self.parts is None else self.parts)
        if template.features:
            meta["features"] = sorted(self.features)
        if dirty:
            meta["dirty"] = True  # rendered from uncommitted template changes
        return meta

    @classmethod
    def from_meta(cls, meta: dict[str, object]) -> Answers:
        """Raises KeyError / ValueError for anything `fstack new` wouldn't have written."""
        slug, title = meta["name"], meta["title"]
        accent, pm, version = meta.get("accent"), meta.get("pm"), meta.get("pm_version")
        features, parts = meta.get("features", []), meta.get("parts")
        if not isinstance(slug, str) or not SLUG.fullmatch(slug):
            raise ValueError(f"name {slug!r} isn't a slug like talent-review")
        if not isinstance(title, str) or not title.strip():
            raise ValueError("title must be a non-empty string")
        check_title(title)
        if accent is not None and (not isinstance(accent, str) or not HEX.fullmatch(accent)):
            raise ValueError(f"accent {accent!r} isn't a hex color like #2f3037")
        if pm is not None and pm not in PMS:
            raise ValueError(f"pm {pm!r} must be one of {', '.join(PMS)}")
        if version is not None and (not isinstance(version, str) or not re.fullmatch(r"[\w.+-]+", version)):
            raise ValueError(f"pm_version {version!r} isn't a version")
        if not isinstance(features, list) or not all(isinstance(name, str) for name in features):
            raise ValueError(f"features {features!r} isn't a list of feature names")
        if parts is not None and not (isinstance(parts, list) and parts and all(isinstance(name, str) for name in parts)):
            raise ValueError(f"parts {parts!r} isn't a list of part names")
        names = Names(slug=slug, snake=slug.replace("-", "_"), title=title)
        ports = {k: _port(meta[k], k) if meta.get(k) is not None else None for k in ("api_port", "web_port")}
        return cls(names, ports["api_port"], ports["web_port"], accent, pm and str(pm), version, frozenset(features), parts and frozenset(parts))


def tool_version(tool: str) -> str | None:
    exe = find(tool)
    if not exe:
        return None
    try:
        out = subprocess.run([exe, "--version"], capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=10)
    except (OSError, subprocess.TimeoutExpired):
        return None
    match = re.search(r"\d+\.\d+(?:\.\d+)?", out.stdout + out.stderr)  # make says 3.81
    return match.group(0) if match else None


def write_meta(dest: Path, answers: Answers, template: Template, commit: str | None, dirty: bool = False) -> None:
    text = json.dumps(answers.to_meta(template, commit, dirty), indent=2) + "\n"
    try:
        merge.write(dest, META, text.encode("utf-8"))
    except RuntimeError as exc:
        raise FstackError(shown(exc)) from exc


def json_object(text: str, where: str) -> dict[str, object]:
    try:
        data = json.loads(text)
    except ValueError as exc:
        raise FstackError(f"{where} isn't valid JSON ({exc})") from exc
    if not isinstance(data, dict):
        raise FstackError(f"{where} must hold a JSON object")
    return data


def parse_answers(meta: dict[str, object], where: str) -> Answers:
    try:
        return Answers.from_meta(meta)
    except KeyError as exc:
        raise FstackError(f"{where} is missing {exc}") from exc
    except (TypeError, ValueError) as exc:
        raise FstackError(f"{where}: {exc}") from exc


def infer_answers(project: Path) -> Answers:
    """Read the answers back out of a rendered project (one made before .fstack.json)."""

    def find(rel: str, pattern: str) -> str | None:
        path = project / rel
        text = path.read_text(encoding="utf-8") if path.is_file() else ""
        match = re.search(pattern, text, re.M)
        return match.group(1) if match else None

    found: dict[str, object] = {
        "name": find("frontend/package.json", r'"name":\s*"(.+?)-web"'),
        "title": find("frontend/src/app/brand.ts", r'^export const APP_NAME = "(.+?)";')
        or find("frontend/src/app/AppShell.tsx", r'^const APP_NAME = "(.+?)";'),
        "api_port": find("Makefile", r"^API_PORT \?= (\d+)"),
        "web_port": find("Makefile", r"^WEB_PORT \?= (\d+)"),
        "accent": find("frontend/src/styles/tokens.css", r"--accent-base: (#[0-9a-fA-F]{6}); /\* fstack:accent \*/"),
        "pm": find("Makefile", r"^PM \?= (\w+)"),
    }
    if missing := [key for key, value in found.items() if value is None]:
        raise FstackError(f"couldn't read {', '.join(missing)} from the project: write {META} by hand (see README)")
    found["pm_version"] = find("frontend/package.json", r'"packageManager":\s*"\w+@([^"]+)"')
    return parse_answers(found, "the project's files")


def read_meta(root: Path) -> dict[str, object] | None:
    try:
        path = merge.resolve(root, META)
    except RuntimeError as exc:
        raise FstackError(shown(exc)) from exc
    return json_object(path.read_text(encoding="utf-8"), META) if path.exists() else None
