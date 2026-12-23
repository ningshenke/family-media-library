"""Offline group lifecycle using a real mixed library with a second household member."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from group_reading import prepare
from notebook import Client
from offline_groups import docker_host
from offline_reading_run import seed
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    prepare(root)
    with serve(root, target, setup=True) as (guest, code):
        client, files = seed(guest, code, login)
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        state = client.call(ROUTE)
        comics = [dict(kind="books", id=f["id"]) for f in state["files"] if f["title"] in ("第1话", "第2话")]
        state = change(client, ROUTE, state, op="create", name="手工合集", category="folder", files=comics)
        groups = {g["name"]: g["id"] for g in state["groups"]}
        tag, folder, manual = (groups[n] for n in ("小品", "周末", "手工合集"))
        state = change(client, ROUTE, state, op="comicFolder", group=manual, enabled=True)
        state = change(client, ROUTE, state, op="create", category="tag", name="额外隐藏", files=files[1:2])
        state = change(client, ROUTE, state, op="create", category="folder", name="空分组")
        path = ROUTE + "/copies"
        owner = state["owner"]
        directory = path + "?visibility=1&directory=1&manage=1"
        query = dict(owner=owner, items=files)
        prior = client.call(directory, "POST", query)
        assert prior["groupManagement"] and prior["revision"] == state["revision"]
        client.call(path, "POST", dict(owner=owner, items=[]), 400)
        assert client.call(directory, "POST", dict(owner=owner, items=[]))["directory"] == prior["directory"]
        rename = dict(rename=folder, name="长途")
        remove = dict(remove=tag)
        edits = dict(revision=prior["revision"], owner=owner, changes=[rename, remove])
        guest.call(path, "PUT", edits, 401)
        member.call(path, "PUT", edits, 409)
        peer = member.call(ROUTE)
        member.call(path, "PUT", dict(edits, owner=peer["owner"], revision=peer["revision"]), 400)
        for changes, code in [
            ([rename, dict(remove=manual)], 400), ([dict(rename=manual, name="越界")], 400),
            ([rename, dict(remove=-1)], 400), ([rename, dict(rename=folder, name="重复")], 400),
            ([remove, dict(rename=folder, name="随身读")], 409), ([remove, dict(rename=folder, name=" ")], 400),
            ([remove, dict(tag=tag, hidden=True)], 400), ([rename, dict(remove=folder)], 400),
            ([dict(group=tag, file=files[1], member=False), remove], 400)
        ]:
            client.call(path, "PUT", dict(edits, changes=changes), code)
            assert client.call(directory, "POST", query) == prior
        print("PASS rollback, duplicate names, manual comics, member boundary and empty directory", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "managedGroupsPass" in report, report[:400]
        client.call(path, "PUT", edits, 409)
        after = client.call(directory, "POST", query)
        groups = {g["name"]: g["id"] for g in after["directory"]}
        assert tag not in groups.values() and groups["另选"] == folder and groups["手工合集"] == manual
        assert "空分组" not in groups and "临时标签" not in groups
        assert [i["hidden"] for i in after["items"]] == [True, True, False, False, False]
        assert [folder in i["groups"] for i in after["items"]] == [True, False, True, True, True]
        assert member.call(ROUTE) == peer
        print("PASS projected hiding, undo, no replay, stale removal and rename conflict", flush=True)
    with serve(root, target) as (guest, _):
        client.base = guest.base
        assert client.call(directory, "POST", query) == after
        assert client.call("/books/" + files[3]["id"])["offset"] == 100
        assert all(client.call("/books/" + b["id"])["pages"] for b in files)
        print("PASS group IDs, membership, original files and position after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--host", type=Path)
    choice.add_argument("--image")
    with tempfile.TemporaryDirectory() as tmp:
        exercise(Path(tmp), parser.parse_args())
