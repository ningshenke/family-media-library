"""Manage downloaded comic issues in an isolated library and measure long series."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from offline_comic_review import prepare, seed
from windows_organizer_all import change, route
from offline_groups import docker_host
from windows_comic_upgrade import windows_host


def measure(root, args):
    """Compare builds on the same machine, without a timing-based pass threshold."""
    login = dict(name="sample", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        guest.call("/auth/setup", "POST", dict(login, code=code))
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("offline_issue_scale.cjs"))
            print("Mounted issues, elapsed time from expanding management to layout (ms)")
            assert "issuesMeasured" in report, report[:180]
            print(report.split("### Ran Playwright code")[0][:250])


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    prepare(root)
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client, files, state = seed(login, guest, code)
        change(client, route(), state, op="create", category="tag", name="通勤", files=files[4:20])
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "issueManagerOK" in result, result[:450]
            print(result[:175])
        assert len(list((root/"books").rglob("*.cbz"))) == len(files)
        assert len(client.call("/comic-series")[0]["chapters"]) == len(files)-1


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    parser.add_argument("--measure", action="store_true", help="time 2000 issue records instead of downloading samples")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        if args.measure:
            measure(Path(temp), args)
        else:
            exercise(Path(temp), args)
