"""Exercise user-visible screen holds, including late and denied browser grants."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_text_reading import prepare


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    login = dict(name="馆员", password=secrets.token_hex(15))
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        client.call(path+"/progress", "PUT", dict(page=0, offset=0, revision=0))
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "lightOK" in report, report
            print(report)
        saved = client.call(path)
        assert (saved["page"], saved["offset"], saved["revision"]) == (0, 0, 1)
        print("PASS independent deadlines, release, denial, late grant, offline and no progress change")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--host", type=Path)
    group.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
