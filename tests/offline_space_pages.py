"""Use actual downloaded issues for removal and extra task metadata for scale."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from offline_comic_review import prepare, seed
from offline_groups import docker_host
from windows_comic_upgrade import windows_host


def measure(root, args):
    """Compare builds on the same machine, without a timing-based pass threshold."""
    login = dict(name="sample", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        guest.call("/auth/setup", "POST", dict(login, code=code))
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("offline_space_scale.cjs"))
            print("Rows in DOM, open to layout (ms), search to layout (ms)")
            print(report.split("### Ran Playwright code")[0][:250])


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    prepare(root)
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client, files, _ = seed(login, guest, code)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "pagesOK" in result, result[:280]
            print(result[:175])
        assert len(list((root / "books").rglob("*.cbz"))) == len(files)
        assert len(client.call("/books")) == len(files) - 1
        print("PASS paged selection, stop between real copies, relaunch, protected file and large task list")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    parser.add_argument("--measure", action="store_true", help="time 5000 local tasks instead of running removal checks")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        if args.measure:
            measure(Path(temp), args)
        else:
            exercise(Path(temp), args)
