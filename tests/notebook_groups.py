"""Personal file scopes must cover notebook searches, book lists and scoped exports."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from comic_series import docker_host
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


NOTEBOOK = "/me/notebook"
TITLES = ["秋日", "冬雪", "夜渡", "山间", "旧城"]


def prepare(root):
    books = root / "books"
    books.mkdir()
    for title in TITLES:
        (books / (title + ".txt")).write_text(
            "第一章 晨光\n" + "".join(f"{title}第{i}行，云散日出。\n" for i in range(48)), "utf8")


def setup(guest, code, login):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert client.call("/books/scan", "POST")["failed"] == 0
    shelf = client.call(ROUTE)
    refs = {f["title"]: dict(kind="books", id=f["id"]) for f in shelf["files"]}
    ids = [refs[title]["id"] for title in TITLES]
    for title, book in zip(TITLES, ids):
        path = "/books/" + book
        client.call(path+"/review", "PUT", dict(body=title+"书评", revision=0))
        if title == "旧城":
            continue  # A review without annotations must also respect the scope.
        text = client.call(path+"/pages/0")["text"]
        start = text.index(title+"第0行")
        client.call(path+"/annotations", "POST", dict(page=0, offset=start, endOffset=start+5,
                    quote=text[start:start+5], note=title+"批注", tags=["人物"], color="blue"))
        for i in range(42 if title == "秋日" else 1):
            client.call(path+"/bookmarks", "POST", dict(page=0, offset=text.index(f"{title}第{i}行")))
    for category, name, books in [("folder", "山水", [0, 2, 4]), ("tag", "山水", [1]),
                                  ("folder", "旅途", [0, 1]), ("tag", "封存", [2, 4])]:
        shelf = change(client, ROUTE, shelf, op="create", category=category, name=name,
                       files=[refs[TITLES[n]] for n in books])
    groups = {(g["category"], g["name"]): g["id"] for g in shelf["groups"]}
    return client, ids, groups


def hide(client, ids, groups, hidden):
    data = change(client, ROUTE, client.call(ROUTE), op="hideTag", group=groups["tag", "封存"], hidden=hidden)
    return change(client, ROUTE, data, op="hide", files=[dict(id=ids[3], kind="books")], hidden=hidden)


def exercise(root, serve, host):
    prepare(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, host, setup=True) as (guest, code):
        client, ids, groups = setup(guest, code, login)
        peer = dict(login, name="peer")
        client.call("/users", "POST", peer)
        member = Client(guest.base, guest.call("/auth/login", "POST", peer)["token"])
        member.call("/books/"+ids[2]+"/bookmarks", "POST", dict(page=0, offset=1))
        guest.call(NOTEBOOK+"/books?space=hidden", status=401)
        catalog = client.call(NOTEBOOK+"/books?space=visible")
        hidden = hide(client, ids, groups, True)
        folder = str(groups["folder", "山水"])
        for endpoint in ["", "/export", "/books"]:
            client.call(NOTEBOOK+endpoint+"?space=-2", status=400)
            client.call(NOTEBOOK+endpoint+"?space=visible&revision="+catalog["revision"], status=409)
        assert len(client.call(NOTEBOOK+"/books")) == 2
        picked = client.call(NOTEBOOK+"/books?space="+folder)
        assert [row["id"] for row in picked["books"]] == ids[:1]
        assert len(picked["groups"]) == 3 and picked["hidden"] and picked["revision"] == hidden["revision"]
        assert not client.call(NOTEBOOK+"?"+urlencode({"q": "夜渡"}))["items"]
        assert not member.call(NOTEBOOK+"/books?space=visible")["hidden"]
        assert not member.call(NOTEBOOK+"?space="+folder)["items"]
        assert member.call(NOTEBOOK)["items"][0]["book"] == ids[2]
        page = client.call(NOTEBOOK+"?space="+folder)
        more = client.call(NOTEBOOK+"?space="+folder+"&before="+page["next"])
        assert len(page["items"]) == 40 and len(more["items"]) == 3 and not more["next"]
        assert {i["book"] for i in page["items"]+more["items"]} == {ids[0]}
        for scope, expected in [("visible", ids[:2]), ("hidden", ids[2:]), (folder, ids[:1])]:
            archive = client.call(NOTEBOOK+"/export?space="+scope)
            assert {b["id"] for b in archive["books"]} == set(expected)
            assert all(b["review"] for b in archive["books"])
            assert {n["book"] for n in archive["items"]} == set(expected)-{ids[4]}
        export = NOTEBOOK+"/export?book="+ids[2]
        assert not client.call(export+"&space=")["items"]
        assert client.call(export)["items"][0]["note"] == "夜渡批注"
        print("PASS isolation, overlapping scopes, reviews, pagination, stale selection and old sync")
        hide(client, ids, groups, False)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("notebook_groups_browser.cjs"))
            assert "notebookGroupsOK" in result
        assert client.call(export)["items"][0]["note"] == "夜渡批注"
        assert len(client.call(NOTEBOOK+"/export?space=hidden")["books"]) == 2
        print("PASS online, offline, hidden notes after resync, scoped export and return from reading")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--host", type=Path)
    source.add_argument("--image")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), windows_host if args.host else docker_host, args.host or args.image)
