"""
Build Corromics.html: one file with the app, the example data and the images.

    python build.py

It copies every <script src="..."> of src/index.html into the page, and adds
the example data (gzip + base64) and the images (data: URLs) at the end.
The Corromics Streamlit app itself is only read, never changed.
"""

import base64
import gzip
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
SRC = HERE / "src"
CORROMICS = HERE.parent  # the Streamlit app
OUTPUT = HERE / "Corromics.html"

# The files the Streamlit app reads from disk
EXAMPLE_FILES = [
    "example-data/metadata_example.csv",
    "example-data/Normalised_Quant_table.csv",
    "example-data/asv_16s_table_with_taxonomic_levels.csv",
    "example-data/20260304_Corromics_metadata.csv",
    "example-data/20260304_Corromics_webapp_ft_input.csv",
    "example-data/20260304_Corromics_webapp_otu_input.csv",
]
ASSET_FILES = [
    "assets/corromics_icon.png",
    "assets/corromics_full_logo.png",
]


def inline_script(match):
    attributes, src = match.group(1), match.group(2)
    code = (SRC / src).read_text(encoding="utf-8")
    if "</script" in code.lower():
        raise ValueError(f"{src} contains '</script', which would end the inline script early")
    attributes = attributes.replace(f'src="{src}"', "").strip()
    attributes = (" " + attributes) if attributes else ""
    return f"<script{attributes}>\n// ---- src/{src} ----\n{code}</script>"


def main():
    html = (SRC / "index.html").read_text(encoding="utf-8")

    # Every local script, including Plotly and SheetJS from src/vendor/
    html = re.sub(r'<script((?:\s+data-module)?\s+src="((?!https?:)[^"]+)")></script>', inline_script, html)

    data = []
    for path in EXAMPLE_FILES:
        packed = base64.b64encode(gzip.compress((CORROMICS / path).read_bytes(), compresslevel=9)).decode("ascii")
        data.append(f'<script type="text/plain" data-file="{path}">{packed}</script>')
    for path in ASSET_FILES:
        packed = base64.b64encode((CORROMICS / path).read_bytes()).decode("ascii")
        data.append(f'<script type="text/plain" data-asset="{path}">data:image/png;base64,{packed}</script>')

    html = html.rstrip() + "\n" + "\n".join(data) + "\n"
    OUTPUT.write_text(html, encoding="utf-8", newline="\n")
    print(f"Wrote {OUTPUT} ({OUTPUT.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
