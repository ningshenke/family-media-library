"""Keep actual downloaded comics and pending positions through personal regrouping."""
import argparse
from hashlib import sha256
from pathlib import Path
from shutil import copyfile
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from personal_comics import setup
from windows_comic_upgrade import windows_host
from windows_organizer_all import route, change


def seed(login, guest, code):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert not client.call("/books/scan", "POST", timeout=80)["failed"]
    data = client.call(route())
    ids = {f["title"]: f["id"] for f in data["files"]}
    files = [dict(kind="books", id=ids[title]) for title in ("散篇10", "散篇2")]
    state = change(client, route(), data, op="create", category="folder", name="远山", files=files)
    group = state["groups"][0]["id"]
    active = change(client, route(), state, op="comicFolder", group=group, enabled=True)
    return client, files, active


def protocol(guest, client, files, state):
    path = "/me/organizer/copies"
    owner = state["owner"]
    payload = dict(owner=owner, items=files)
    assert all("series" not in row for row in client.call(path, "POST", payload)["items"])
    directory = client.call(path+"?directory=1", "POST", payload)
    group, = directory["directory"]
    assert group["manual"] and group["category"] == "folder" and group["name"] == "远山"
    attempt = dict(owner=owner, revision=directory["revision"],
                   changes=[dict(group=group["id"], file=files[0], member=False)])
    client.call(path, "PUT", attempt, 400)
    assert client.call(path+"?directory=1", "POST", payload) == directory
    path += "?comics=1"
    guest.call(path, "POST", payload, 401)
    client.call(path, "POST", dict(payload, owner="switched"), 409)
    client.call(path, "POST", dict(payload, revision="old"), 409)
    alias = dict(kind="books", id="not-on-server")
    extra = client.call(path, "POST", dict(payload, items=[alias]))["items"]
    assert "series" not in extra[0]
    rows = client.call(path, "POST", payload)["items"]
    a, b = [r["series"] for r in rows]
    assert a["number"] == 2 and a["prev"] == files[1]["id"]
    assert b["number"] == 1 and b["next"] == files[0]["id"]
    assert a["key"] == b["key"] and len(b["key"]) == 64
    assert b["title"] == "远山" and b["pages"] == 3 and "folder" not in a
    hidden = change(client, route(), state, op="hide", hidden=True, files=files[1:])
    a, b = client.call(path, "POST", payload)["items"]
    assert b["hidden"] and "series" not in b
    assert a["series"]["number"] == 2 and "prev" not in a["series"]
    change(client, route(), hidden, op="hide", hidden=False, files=files[1:])
    print("PASS opt-in bindings, legacy response, hidden and unavailable originals, revision and owner", flush=True)


def automatic(root, client, state):
    path = "/me/organizer/copies?comics=1"
    group, = [g for g in client.call("/comic-series") if g["folder"] == "云海行舟"]
    keys = [dict(kind="books", id=c["book"]) for c in group["chapters"]]
    query = dict(owner=state["owner"], items=keys)
    rows = client.call(path, "POST", query)["items"]
    for n, (row, chapter) in enumerate(zip(rows, group["chapters"], strict=True)):
        item = row["series"]
        assert item["key"] == sha256(group["folder"].encode()).hexdigest()
        assert item["order"] == n and item["number"] == chapter["number"]
        assert item["label"] == chapter["label"]
        if n:
            assert item["prev"] == rows[n-1]["id"]
    # Two physical placements for each ID. The service must not choose a
    # different local order for someone who downloaded a particular edition.
    original = root / "books/云海行舟"
    second = root / "books/重印"
    second.mkdir()
    for n in [1, 4]:
        copyfile(original / f"第{n:03d}话.cbz", second / f"第{n:03d}话.cbz")
    assert not client.call("/books/scan", "POST", timeout=60)["failed"]
    rows = client.call(path, "POST", query)["items"]
    assert [n for n, r in enumerate(rows) if "series" not in r] == [1, 4]
    print("PASS automatic group key, cover, PDF, directory and ambiguous aliases", flush=True)


def exercise(root, host):
    setup(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        client, files, state = seed(login, guest, code)
        protocol(guest, client, files, state)
        automatic(root, client, state)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "offlineOrderOK" in result.split("### Ran Playwright code")[0], result[:260]
        assert client.call("/books/"+files[0]["id"])["imageY"] == 4200
        print("PASS offline personal comics, original downloads and position", flush=True)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args().host)
