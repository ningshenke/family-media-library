"""Verify a single, account-private transaction over several kinds of groups."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_home_history import seed
from windows_organizer_all import route, change, all_files


def group(data, name):
    return next(g for g in data["groups"] if g["name"] == name)


def existing(data, name, add=True):
    return dict(group=group(data, name)["id"], add=add)


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    books, comics = seed(root, 110, 12)
    home = route()
    directory = route(space="folder")

    def ref(i):
        return dict(kind="books", id=i[0])

    with serve(root, args.host or args.image) as (guest, _):
        client.base = peer.base = guest.base
        personal = change(peer, home, peer.call(home), op="create", category="tag", name="个人")
        before = client.call(home)
        assert before["groupEditLimit"] == 32
        novels = route(kind="books")
        start = client.call(novels)
        assert start["total"] == 110
        change(client, novels, start, op="organize", files=all_files(start), groups=[
            dict(name="旧书架", category="folder"), dict(name="长篇", category="tag")])
        assert group(client.call(directory), "旧书架")["count"] == 110
        for name, rows in [("连载甲", comics[:3]), ("连载乙", comics[3:6])]:
            state = change(client, home, client.call(home), op="create", name=name,
                           category="folder", files=list(map(ref, rows)))
            change(client, home, state, op="comicFolder", group=group(state, name)["id"], enabled=True)

        start = client.call(home)
        new = dict(name="未提交", category="tag")
        old = existing(start, "旧书架", False)
        target = existing(start, "连载乙")
        novel, comic = ref(books[0]), ref(comics[0])
        for groups, files, status in [
                ([new, target, old], [novel], 400),
                ([new, target], [comic], 409),
                ([new, old, existing(personal, "个人")], [novel], 400),
                ([new, old, existing(start, "旧书架")], [novel], 400),
                ([new, old], [novel, dict(kind="books", id="private-only")], 400),
                ([old, new, new], [novel], 409),
                ([old, dict(name="长篇", category="tag")], [novel], 409),
                ([], [novel], 400), ([new]*33, [novel], 400)]:
            change(client, home, start, status, op="organize", files=files, groups=groups)
            assert client.call(home) == start and peer.call(home) == personal
        print("PASS rollback of removals, new groups, account boundaries, duplicate and bad targets")

        change(client, home, start, op="organize", files=[comic],
               groups=[target, existing(start, "连载甲", False)])
        moved = client.call(directory)
        assert group(moved, "连载乙")["count"] == 4 and group(moved, "连载甲")["count"] == 2
        change(client, home, start, 409, op="organize", files=[novel], groups=[new])
        view = route(space="folder", group=old["group"])
        all_rows = client.call(view)
        first = all_rows["files"][0]
        choices = [old, dict(name="周末", category="folder"), dict(name="旅行", category="tag")]
        change(client, view, all_rows, 409, op="organize", files=all_files(start), groups=choices)
        left = change(client, view, all_rows, op="organize", files=all_files(all_rows, first), groups=choices)
        assert left["total"] == 1 and left["files"][0]["id"] == first["id"]
        listed = client.call(directory)
        assert all(group(listed, name)["count"] == 109 for name in ("旅行", "周末"))
        state = change(client, home, client.call(home), op="create", category="tag", name="私藏")
        change(client, home, state, op="hideTag", group=group(state, "私藏")["id"], hidden=True)
        assert group(listed, "长篇")["count"] == 110
        print("PASS manual comic transfer, stale edit and snapshot, original 109-file selection resolved once")
        with browser_session(guest.base, root, login["password"]) as run:
            out = run(Path(__file__).with_suffix(".cjs"))
            assert "batchMembershipOK" in out.split("### Ran Playwright code")[0], out[:230]
        final = client.call(home)
        assert peer.call(home) == personal
    with serve(root, args.host or args.image) as (guest, _):
        client.base = guest.base
        assert client.call(home) == final
        visible = client.call(directory)
        for name, size in [("周末", 107), ("旅行", 107), ("私藏", 0), ("清单", 0), ("行囊", 0)]:
            assert group(visible, name)["count"] == size, name
        hidden = client.call(route(space="hidden"))
        assert hidden["total"] == 2
        groups = {group(final, name)["id"] for name in ("旅行", "私藏", "清单", "行囊", "长篇")}
        assert all(set(item["groups"]) == groups for item in hidden["files"])
        print("PASS phone and desktop, multi-group changes, hidden tag, cancellation, one save, stale dialog, peer and restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    with tempfile.TemporaryDirectory() as folder:
        exercise(Path(folder), parser.parse_args())
