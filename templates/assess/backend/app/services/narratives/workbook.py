"""Workbooks people upload, read within limits, and the ones the app writes.

An upload is the request body as it is (api/routes/narratives.py: at most MAX_FILE_BYTES,
more is a 413 before it is read). Reading one:

- MAX_FILE_BYTES again, for the CLI (a 413 too);
- the archive's unpacked size, at most MAX_UNPACKED_BYTES: a zip bomb is refused before
  openpyxl inflates anything;
- openpyxl read-only, values only (data_only: a formula reads as its cached result, never
  as a formula), without external links;
- only the sheets the import reads (the first when none of them is there);
- rows as the file holds them: the dimension the file declares is ignored, so a stray
  formatted cell far down or right costs nothing; a row number past Excel's last row
  (MAX_ROW_NUMBER) is refused, and so is a sheet whose rows span more than MAX_CELLS
  cells, empty ones included (rows formatted far to the right: openpyxl builds each one
  out to its last cell);
- at most MAX_ROWS rows that hold something, and MAX_COLUMNS columns (the rest of a row is
  not read), a sheet;
- a header row in the first HEADER_ROWS rows, with the required columns, each once.

Problems are 422s naming the sheet and row, at most MAX_ISSUES of them in the message.
Written workbooks (samples, exports) keep every string a string: never a formula or a link.

Spec: docs/narratives.md §2.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from io import BytesIO
from typing import Any
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, LargeZipFile, ZipFile

import xlsxwriter
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException

from app.core.exceptions import AppError, Unprocessable

MAX_FILE_BYTES = 5 * 1024 * 1024
MAX_UNPACKED_BYTES = 50 * 1024 * 1024
MAX_ROWS = 10_000
MAX_COLUMNS = 1_000
MAX_ROW_NUMBER = 1_048_576  # Excel's last row
MAX_CELLS = 20_000_000  # a sheet's rows, each as wide as its last cell
HEADER_ROWS = 10
MAX_ISSUES = 20
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
# What openpyxl and zipfile raise for a file that isn't a workbook they can read.
_BROKEN = (
    BadZipFile,
    LargeZipFile,
    InvalidFileException,
    OSError,
    EOFError,
    KeyError,
    ValueError,
    TypeError,
    ParseError,
)


class TooLarge(AppError):
    status_code = 413


@dataclass
class Issues:
    """Problems found in an upload, collected so one 422 names them all."""

    found: list[str] = field(default_factory=list)

    def add(self, message: str) -> None:
        self.found.append(message)

    def __bool__(self) -> bool:
        return bool(self.found)

    def raise_any(self) -> None:
        if self.found:
            raise Unprocessable(summary(self.found))


def summary(issues: Sequence[str]) -> str:
    shown = list(issues[:MAX_ISSUES])
    more = len(issues) - len(shown)
    return "; ".join(shown) + (f"; and {more} more" if more else "") + "."


@dataclass(frozen=True)
class Sheet:
    title: str
    rows: tuple[tuple[int, tuple[Any, ...]], ...]  # (row number, values): rows that hold something


def read(content: bytes, what: str, titles: Sequence[str]) -> dict[str, Sheet]:
    """The worksheets of an uploaded .xlsx titled one of `titles` (in any case and spacing),
    or its first when none is, by title. `what` names the file in messages."""
    if len(content) > MAX_FILE_BYTES:
        raise TooLarge(f"The {what} must be {MAX_FILE_BYTES // (1024 * 1024)} MB or smaller.")
    try:
        with ZipFile(BytesIO(content)) as archive:
            unpacked = sum(entry.file_size for entry in archive.infolist())
        if unpacked > MAX_UNPACKED_BYTES:
            raise Unprocessable(f"The {what} is too large once unpacked.")
        workbook = load_workbook(BytesIO(content), read_only=True, data_only=True, keep_links=False)
    except _BROKEN as exc:
        raise Unprocessable(f"Upload the {what} as an .xlsx workbook.") from exc
    wanted = {label(title) for title in titles}
    chosen = [sheet for sheet in workbook.worksheets if label(sheet.title) in wanted]
    try:
        return {sheet.title: _sheet(sheet, what) for sheet in chosen or workbook.worksheets[:1]}
    except _BROKEN as exc:
        raise Unprocessable(f"The {what} can't be read: save it again as .xlsx.") from exc
    finally:
        workbook.close()


def _sheet(sheet: Any, label: str) -> Sheet:
    """The rows that hold something. Without the declared dimension, openpyxl gives a row
    missing from the file as an empty one and a row only as wide as its last cell, instead
    of padding every row to the dimension."""
    sheet.reset_dimensions()
    rows = []
    cells = 0
    for number, found in enumerate(sheet.iter_rows(values_only=True), 1):
        if number > MAX_ROW_NUMBER:
            raise Unprocessable(
                f"Sheet {sheet.title} of the {label} has a row past row {MAX_ROW_NUMBER:,}."
            )
        cells += len(found)
        if cells > MAX_CELLS:
            raise Unprocessable(
                f"Sheet {sheet.title} of the {label} is too large to read: delete its empty"
                " rows and columns."
            )
        values = list(found[:MAX_COLUMNS])
        while values and values[-1] is None:
            values.pop()
        if any(text(value) for value in values):
            if len(rows) == MAX_ROWS:
                raise Unprocessable(
                    f"Sheet {sheet.title} of the {label} has more than {MAX_ROWS:,} rows."
                )
            rows.append((number, tuple(values)))
    return Sheet(sheet.title, tuple(rows))


def find(sheets: Mapping[str, Sheet], title: str) -> Sheet | None:
    """The sheet titled `title`, in any case and spacing."""
    return next((s for name, s in sheets.items() if label(name) == label(title)), None)


def text(value: Any) -> str:
    """A cell as trimmed text: a whole number without its `.0`, a date as ISO."""
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, datetime | date):
        return value.isoformat()
    return str(value).strip()


def label(value: Any) -> str:
    """A header as compared: case, spacing and underscores don't matter."""
    return " ".join(text(value).replace("_", " ").split()).casefold()


def number(value: Any) -> float | None:
    """A finite number, or None for an empty cell. Raises ValueError for anything else."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    if isinstance(value, bool) or not isinstance(value, int | float | str):
        raise ValueError(value)
    found = float(value)
    if not math.isfinite(found):
        raise ValueError(value)
    return found


def integer(value: Any) -> int | None:
    """A whole number, or None for an empty cell. Raises ValueError for anything else."""
    found = number(value)
    if found is not None and not found.is_integer():
        raise ValueError(value)
    return None if found is None else int(found)


def cell(values: Sequence[Any], index: int | None) -> Any:
    return values[index] if index is not None and index < len(values) else None


def column(index: int) -> str:
    """0 → A, 26 → AA."""
    name = ""
    index += 1
    while index:
        index, rest = divmod(index - 1, 26)
        name = chr(65 + rest) + name
    return name


def header(
    sheet: Sheet, names: Sequence[str], required: Sequence[str]
) -> tuple[int, dict[str, int]]:
    """The header row among the first HEADER_ROWS rows: the first that has every `required`
    column. Returns its row number and {name: column index} of the `names` it has. A column
    named twice is a 422."""
    wanted = {label(name): name for name in names}
    needed = {label(name) for name in required}
    for number, values in sheet.rows:
        if number > HEADER_ROWS:
            break
        labels = [label(value) for value in values]
        if not needed <= set(labels):
            continue
        found: dict[str, int] = {}
        for index, found_label in enumerate(labels):
            if found_label not in wanted:
                continue
            name = wanted[found_label]
            if name in found:
                raise Unprocessable(
                    f"{sheet.title} has two {name} columns ({column(found[name])} and"
                    f" {column(index)}): keep one."
                )
            found[name] = index
        return number, found
    missing = ", ".join(sorted(required, key=names.index))
    raise Unprocessable(
        f"{sheet.title} needs a header row (in its first {HEADER_ROWS} rows) with {missing}."
    )


def write(
    sheets: Mapping[str, Sequence[Sequence[Any]]], headers: Mapping[str, int] | None = None
) -> bytes:
    """An .xlsx of `sheets` ({title: rows}); `headers` gives a sheet's header row (0-based,
    default 0), which is bold, frozen and filtered. Strings stay strings: never a formula,
    a link or a number."""
    out = BytesIO()
    options = {
        "in_memory": True,
        "strings_to_formulas": False,
        "strings_to_urls": False,
        "strings_to_numbers": False,
    }
    workbook = xlsxwriter.Workbook(out, options)
    bold = workbook.add_format({"bold": True})
    wrap = workbook.add_format({"text_wrap": True, "valign": "top"})
    for title, rows in sheets.items():
        sheet = workbook.add_worksheet(title)
        at = (headers or {}).get(title, 0)
        widths: dict[int, int] = {}
        for r, values in enumerate(rows):
            for c, value in enumerate(values):
                if value is None:
                    continue
                if isinstance(value, str):
                    sheet.write_string(r, c, value, bold if r == at else None)
                else:
                    sheet.write_number(r, c, value, bold if r == at else None)
                if r >= at:
                    widths[c] = max(widths.get(c, 0), len(text(value)))
        for c, width in widths.items():
            sheet.set_column(c, c, min(max(width + 2, 8), 60), wrap if width > 60 else None)
        if rows:
            sheet.freeze_panes(at + 1, 0)
            sheet.autofilter(at, 0, max(len(rows) - 1, at), max(len(r) for r in rows) - 1)
    workbook.close()
    return out.getvalue()
