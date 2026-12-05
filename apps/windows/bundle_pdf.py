"""Package the locked Windows x64 PDF runtime, with the assets served to clients."""
import sys
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[2] / "components/pdf"
modules = root / "node_modules"
pdf = modules / "pdfjs-dist"
files = [root / "extract.mjs", pdf / "package.json", pdf / "LICENSE"]
for name in ("pdf.mjs", "pdf.worker.mjs", "pdf.min.mjs", "pdf.worker.min.mjs"):
    files.append(pdf / "legacy/build" / name)
for name in ("cmaps", "standard_fonts", "iccs", "wasm"):
    files.extend(p for p in (pdf / name).rglob("*") if p.is_file())
for name in ("canvas", "canvas-win32-x64-msvc"):
    package = modules / "@napi-rs" / name
    if not (package / "package.json").is_file():
        raise SystemExit("Run npm ci in components/pdf on Windows x64 before packaging")
    files.extend(p for p in package.rglob("*") if p.is_file())
with ZipFile(sys.argv[1], "w", ZIP_DEFLATED, compresslevel=6) as out:
    for p in sorted(files):
        out.write(p, p.relative_to(root).as_posix())
