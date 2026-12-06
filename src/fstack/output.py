"""What fstack prints, and the error that stops a command."""

from __future__ import annotations

import os
import sys
import unicodedata


def _ansi_ok() -> bool:
    """Whether stdout shows ANSI colors. A Windows console does once asked to."""
    if os.name != "nt":
        return True
    try:
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = kernel32.GetStdHandle(-11)  # STD_OUTPUT_HANDLE
        mode = ctypes.c_uint32()
        enable_vt = 0x0004  # ENABLE_VIRTUAL_TERMINAL_PROCESSING
        return bool(kernel32.GetConsoleMode(handle, ctypes.byref(mode))) and bool(
            kernel32.SetConsoleMode(handle, mode.value | enable_vt)
        )
    except (AttributeError, OSError):
        return False


_TTY = sys.stdout.isatty() and os.environ.get("NO_COLOR") is None and _ansi_ok()


def styled(code: str, text: str) -> str:
    return f"\033[{code}m{text}\033[0m" if _TTY else text


def step(text: str) -> None:
    print(f"{styled('2', '›')} {text}")


def ok(text: str) -> None:
    print(f"{styled('32', '✓')} {text}")


def warn(text: str) -> None:
    print(f"{styled('33', '!')} {text}")


def fail(text: str) -> None:
    print(f"{styled('31', '✗')} {text}", file=sys.stderr)


# Bidi embeddings, overrides and isolates (U+202A–U+202E, U+2066–U+2069) reorder what is
# shown; line and paragraph separators (U+2028, U+2029) break lines.
_REORDERING = frozenset("\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u2028\u2029")


def is_control(char: str) -> bool:
    """C0 controls, DEL, C1 controls (category Cc), lone surrogates, and the characters that
    reorder or break a line. A terminal acts on these instead of showing them. Other format
    characters stay: an emoji's zero-width joiner, or a right-to-left title's direction mark."""
    return unicodedata.category(char) in ("Cc", "Cs") or char in _REORDERING


def shown(text: object) -> str:
    """`text` safe to print: control characters as escapes like \\x1b. A title or path from
    a project or a source repo could otherwise move the cursor, rewrite or hide lines,
    or set the window title or clipboard."""
    return "".join(c.encode("unicode_escape").decode("ascii") if is_control(c) else c for c in str(text))


class FstackError(Exception):
    pass
