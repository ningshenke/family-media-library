"""Offline group cover drafts and transactional reconciliation with an independent client."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_downloads import contents
from windows_home import prepare
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    prepare(root, args.ffmpeg, illustrated=True)
    with ZipFile(root / "books/远行.cbz", "w") as pages:
        pages.write(root / "music/清晨/cover.png", "01.png")
    originals = contents(root)
    serve = windows_host if args.host else docker_host
    target = args.host or args.image
    login = dict(name="sample", password=secrets.token_hex(12))
    with serve(root, target, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        second = dict(login, name="second")
        client.call("/users", "POST", second)
        peer = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        for kind in ("books", "music", "audiobooks"):
            client.call("/"+kind+"/scan", "POST")
        scan_video(client)
        state = client.call(ROUTE)
        rows = {f["title"]: dict(kind=f["kind"], id=f["id"]) for f in state["files"]}
        files = [rows[n] for n in ("林间手记", "远行", "山河纪行", "潮声", "第一章")]
        text, comic, film, song, audio = files
        ids = {}
        for kind, name, members in [
            ("folder", "随身", files), ("folder", "书房", [text, comic]), ("tag", "旅途", [film, song]),
            ("folder", "收藏", [text, audio]), ("folder", "静读", [rows["青鸟"], text]),
        ]:
            state = change(client, ROUTE, state, op="create", category=kind, name=name, files=members)
            ids[name] = next(g["id"] for g in state["groups"] if g["name"] == name)
        group = ids["随身"]
        state = change(client, ROUTE, state, op="groupCover", group=ids["静读"], mode="pick", file=rows["青鸟"])
        state = change(client, ROUTE, state, op="groupCover", group=group, mode="pick", file=song)
        path = ROUTE + "/copies"
        query = dict(owner=state["owner"], items=files)
        legacy = path + "?visibility=1&covers=1&directory=1"
        api = legacy + "&coverEdits=1"
        before = client.call(legacy, "POST", query)
        assert "coverEdits" not in before and not any("coverMode" in g for g in before["directory"])
        current = client.call(api, "POST", query)
        assert current["coverEdits"] and rows["青鸟"]["id"] not in str(current)
        assert next(g for g in current["directory"] if g["id"] == ids["静读"])["coverMode"] == "pick"

        def send(changes, status=200):
            return client.call(path, "PUT", dict(owner=state["owner"], revision=state["revision"],
                                                 changes=changes), status)

        pick = dict(cover=group, mode="pick", selected=film)
        icon = dict(cover=group, mode="icon")
        toggle = dict(file=film, hidden=True)
        body = dict(owner=state["owner"], revision=state["revision"], changes=[pick])
        guest.call(path, "PUT", body, 401)
        peer.call(path, "PUT", body, 409)
        theirs = peer.call(ROUTE)
        peer.call(path, "PUT", dict(body, owner=theirs["owner"], revision=theirs["revision"]), 400)
        for changes, code in [
            ([pick, icon], 400), ([icon, dict(remove=group)], 400), ([dict(remove=group), icon], 400),
            ([dict(pick, selected=None)], 400), ([dict(icon, selected=song)], 400),
            ([toggle, pick], 409), ([pick, toggle], 409),
            ([pick, dict(tag=ids["旅途"], hidden=True)], 409),
            ([pick, dict(group=group, member=False, file=film)], 409),
            ([icon, dict(cover=ids["书房"], mode="pick", selected=song)], 409),
        ]:
            send(changes, code)
            assert client.call(api, "POST", query) == current
        draft = -9007199254740888
        result = send([dict(pick, cover=draft), dict(create=draft, category="folder", name="周末"),
                       dict(group=draft, file=film, member=True)])
        send([icon], 409)
        state["revision"] = result["revision"]
        assert draft in client.call(api, "POST", query)["items"][2]["coverFor"]
        send([dict(remove=draft)])
        print("PASS cover capability, invisible choice, user boundaries, final membership, atomicity and stale writes",
              flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "editCoversOK" in report, report[:420]
        assert not peer.call(ROUTE)["groups"]
        assert contents(root) == originals
    with serve(root, target) as (guest, _):
        client.base = guest.base
        final = client.call(api, "POST", query)
        assert group in final["items"][2]["coverFor"]
        modes = {g["name"]: g["coverMode"] for g in final["directory"]}
        assert modes["旅途"] == "icon" and modes["书房"] == "auto" and modes["静读"] == "auto"
        print("PASS offline editing, undo, conflicts, lost response and final server choices", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
