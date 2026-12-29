"""hatchling's hooks. PageHook puts the view's page in the archives, and makes none without it, nor with an old one.

What git leaves out, the bundled script, goes in the source archive where it is; in the wheel the page is part of the
package, where src/vitrall/page.py looks for it. `pip install -e .` copies no page and asks for none.

FrontPageHook gives the archives README.md as PyPI shows it, away from the repository, where a pyproject.toml asks for it
(`tool.hatch.metadata.hooks.custom`, and `readme` among what is dynamic)."""
import re
import sys
from pathlib import Path

from hatchling.builders.hooks.plugin.interface import BuildHookInterface
from hatchling.metadata.plugin.interface import MetadataHookInterface

sys.path.insert(0, str(Path(__file__).resolve().parent / "src"))
from vitrall import page  # noqa: E402  (this source's own, whatever is installed; it needs no numpy)


class PageHook(BuildHookInterface):
    def initialize(self, version: str, build_data: dict) -> None:
        if version == "editable":
            return
        web = Path(self.root) / "web"
        if (why := page.unfit(web)) is not None:
            raise SystemExit(why)
        script = str(web / "dist" / "app.js")
        if self.target_name == "sdist":
            build_data["force_include"][script] = "web/dist/app.js"
        else:
            build_data["force_include"].update({str(web / "static"): "vitrall/web/static", script: "vitrall/web/dist/app.js"})


class FrontPageHook(MetadataHookInterface):
    def update(self, metadata: dict) -> None:
        """README.md with its links and pictures taken from this version's tag in the repository (`Source`, of the
        project's urls), and with what is said in another way there: `instead`, pairs of texts, each once in the file."""
        text = (Path(self.root) / "README.md").read_text(encoding="utf-8")
        for here, there in self.config.get("instead", []):
            if text.count(here) != 1:
                raise SystemExit(f"README.md has {text.count(here)} times what pyproject.toml puts in another way for PyPI: {here!r}")
            text = text.replace(here, there)

        def whole(link: re.Match) -> str:
            kind = "raw" if link[2].endswith((".jpg", ".png", ".svg")) else "blob"
            return f"{link[1]}{metadata['urls']['Source']}/{kind}/v{metadata['version']}/{link[2]}"

        text = re.sub(r'(\]\(|src=")(?!https?:|#)([^)"]+)', whole, text)
        metadata["readme"] = {"content-type": "text/markdown", "text": text}
