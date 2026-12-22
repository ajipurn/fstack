"""Copy pui into the default template from one of its releases.

pui is a shadcn registry in a GitHub repository: `shadcn add` copies a component's source into an
app. The template holds the entries its own code imports, as that CLI writes them, so a project's
`shadcn add ajipurn/pui/<name> --diff` compares like with like. This replaces them all with a
release's, says which npm packages they need, and names the release in the template's docs.

    uv run python scripts/pui.py v0.5.6      # a tag of ajipurn/pui, or a commit

The entries come from a clone, not from addresses like ajipurn/pui/button#v0.5.6: this many at
once asks GitHub for more raw files than it allows in one go.
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

REPOSITORY = "https://github.com/ajipurn/pui.git"
SHADCN = "shadcn@4.24.1"
TEMPLATE = Path(__file__).resolve().parents[1] / "templates/default"
FRONTEND = TEMPLATE / "frontend"
COPIES = "src/components/pui"
# import … from "@/components/pui/blocks/model-picker/model-picker": the entry model-picker.
IMPORT = re.compile(r'"@/components/pui/(?:[a-z0-9-]+/)*([a-z0-9-]+)/\1"')
ADDRESS = re.compile(r"(ajipurn/pui/<name>#)[\w.-]+")


def run(*command: str, cwd: Path) -> None:
    done = subprocess.run(command, cwd=cwd, capture_output=True, text=True, check=False)
    if done.returncode:
        sys.exit(f"{' '.join(command[:4])} failed\n{done.stdout}{done.stderr}")


def used() -> list[str]:
    """The entries the template's own code imports."""
    sources = [f for f in (FRONTEND / "src").rglob("*.ts*") if FRONTEND / COPIES not in f.parents]
    return sorted({name for f in sources for name in IMPORT.findall(f.read_text(encoding="utf-8"))})


def main(ref: str) -> None:
    names = used()
    with tempfile.TemporaryDirectory() as folder:
        pui, items, app = (Path(folder) / name for name in ("pui", "items", "app"))
        pui.mkdir()
        run("git", "init", "--quiet", cwd=pui)
        run("git", "fetch", "--quiet", "--depth", "1", REPOSITORY, ref, cwd=pui)
        run("git", "checkout", "--quiet", "FETCH_HEAD", cwd=pui)
        run("bunx", "--bun", SHADCN, "build", "registry.json", "--output", str(items), cwd=pui)
        needs: dict[str, str] = {}
        for name in names:
            path = items / f"{name}.json"
            if not path.is_file():
                sys.exit(f"pui {ref} has no {name}, which the template imports")
            item = json.loads(path.read_text(encoding="utf-8"))
            needs |= dict(spec.rsplit("@", 1) for spec in item.pop("dependencies", []))
            path.write_text(json.dumps(item), encoding="utf-8")  # the CLI installs nothing then
        app.mkdir()
        for name in ("components.json", "package.json", "tsconfig.json", "tsconfig.app.json"):
            shutil.copy(FRONTEND / name, app)
        (app / "src/styles").mkdir(parents=True)
        (app / "src/styles/index.css").touch()
        run("bunx", "--bun", SHADCN, "add", "--yes", *(str(items / f"{n}.json") for n in names), cwd=app)
        if not (app / COPIES).is_dir():
            sys.exit(f"shadcn wrote nothing to {COPIES}")
        shutil.rmtree(FRONTEND / COPIES, ignore_errors=True)
        shutil.copytree(app / COPIES, FRONTEND / COPIES)
    for doc in TEMPLATE.rglob("*.md"):
        if "node_modules" not in doc.parts and ADDRESS.search(text := doc.read_text(encoding="utf-8")):
            doc.write_text(ADDRESS.sub(rf"\g<1>{ref}", text), encoding="utf-8")
    print(f"{len(names)} entries of pui {ref} in {COPIES}")
    listed = json.loads((FRONTEND / "package.json").read_text(encoding="utf-8"))["dependencies"]
    for name, wanted in sorted(needs.items()):
        if listed.get(name) != wanted:
            print(f"  package.json has {name} {listed.get(name, '(not listed)')}, pui asks for {wanted}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
