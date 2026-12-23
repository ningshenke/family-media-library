"""Page and search the offline preview without narrowing the folder conversion."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from notebook import Client
from offline_groups import docker_host
from offline_issue_moves import PATH
from windows_comic_upgrade import windows_host
from browser_session import browser_session
from comic_groups import picture
from windows_organizer_all import change, route

COUNT = 47


def prepare(root):
    for n in range(1, COUNT+1):
        path = root / "books" / f"卷{n}" / f"散篇{n}.cbz"
        path.parent.mkdir(parents=True)
        with ZipFile(path, "w") as z:
            z.writestr("1.png", picture(100+n))
            z.writestr("2.png", picture(150+n))


def seed(login, guest, code):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert not client.call("/books/scan", "POST", timeout=80)["failed"]
    data = client.call(route())
    ids = {f["title"]: f["id"] for f in data["files"]}
    files = [dict(kind="books", id=ids[f"散篇{n}"]) for n in range(1, COUNT+1)]
    state = change(client, route(), data, op="create", category="folder", name="山行", files=files)
    group = state["groups"][0]["id"]
    state = change(client, route(), state, op="comicFolder", group=group, enabled=True)
    state = change(client, route(), state, op="hide", hidden=True, files=files[2:3])
    return client, files, state


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    prepare(root)
    with serve(root, target, setup=True) as (guest, code):
        client, files, state = seed(login, guest, code)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "reviewOK" in result.split("### Ran Playwright code")[0], result[:200]
    with serve(root, target) as (guest, _):
        client.base = guest.base
        payload = dict(owner=state["owner"], items=files)
        rows = client.call(PATH+"?sequence=1", "POST", payload)["items"]
        assert rows[2]["hidden"]
        assert [r["sequence"]["number"] for r in rows] == list(range(1, COUNT+1))
        assert all(r["sequence"]["group"] == state["groups"][0]["id"] for r in rows)
        print("PASS 46 downloaded issues, preview paging, hidden gap, filtered conversion, server restart")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    target = p.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args())
