"""Use real image downloads, account-specific ordering and a persisted queue."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_groups import picture
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import route, change


def prepare(root, count=5):
    for i in range(1, count+1):
        path = root / "books" / f"卷{i}" / f"散篇{i}.cbz"
        path.parent.mkdir(parents=True)
        with ZipFile(path, "w") as z:
            for n in range(3):
                z.writestr(f"{n}.png", picture(40+i*4+n))


def seed(login, guest, code):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert not client.call("/books/scan", "POST", timeout=80)["failed"]
    data = client.call(route())
    files = [dict(kind="books", id=f["id"]) for f in data["files"]]
    state = change(client, route(), data, op="create", category="folder", name="远山", files=files)
    group = state["groups"][0]["id"]
    change(client, route(), state, op="comicFolder", group=group, enabled=True)
    return client, group


def exercise(root, host):
    prepare(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        seed(login, guest, code)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "queueReviewOK" in result.split("### Ran Playwright code")[0], result[:330]
        print("PASS pending item order, hidden hold, original selection, verified prefix and ungroup", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args().host)
