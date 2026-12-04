"""Run a scenario in a disposable Playwright CLI session using the local browser cache."""
from contextlib import contextmanager
import json
import os
import secrets
import shutil
import subprocess


@contextmanager
def browser_session(base, directory, password):
    npx = shutil.which("npx.cmd" if os.name == "nt" else "npx")
    if not npx:
        raise RuntimeError("npx is required for the browser regression")
    name = "reader-test-" + secrets.token_hex(4)

    def cli(*arguments):
        command = [npx, "--offline", "--package", "@playwright/cli", "playwright-cli",
                   "-s=" + name, *arguments]
        result = subprocess.run(command, cwd=directory, capture_output=True, timeout=120)
        output = result.stdout.decode("utf-8", errors="replace")
        if result.returncode or "### Error" in output:
            detail = (output + result.stderr.decode("utf-8", errors="replace")).split("### Ran Playwright code")[0]
            raise RuntimeError(detail.replace(password, "[fixture password]")[:1500])
        return output

    def run(path):
        script = directory / "scenario.cjs"
        script.write_text(path.read_text(encoding="utf-8").replace(
            "FIXTURE_PASSWORD", json.dumps(password)).replace(
            "FIXTURE_DIRECTORY", json.dumps(str(directory))), encoding="utf-8")
        return cli("run-code", "--filename", str(script))

    browser = os.environ.get("READER_RS_TEST_BROWSER", "msedge" if os.name == "nt" else "chromium")
    try:
        cli("open", base, "--browser=" + browser)
        yield run
    finally:
        cli("close")
