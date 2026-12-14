"""Live queue membership, optimistic editing and saved position on the packaged server."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from music_lists import detail, edit
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_sound import prepare, seed


def names(user, which="queue"):
    return [t["title"] for t in detail(user, which)["tracks"]]


def exercise(root, host):
    prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(14))
    route = "/music/player/queue"
    with windows_host(root, host, setup=True) as (guest, code):
        user, _, _, songs = seed(guest, code, login)
        a, b, c = (songs[k] for k in ["潮声", "林间", "纸船"])
        edit(user, "queue", "add", track=c)
        other = dict(name="家人", password=secrets.token_hex(14))
        user.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        edit(member, "queue", "add", track=a)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("queue_editor_browser.cjs"))
            assert "queueEditingOK" in result.split("### Ran Playwright code")[0]
        assert names(user) == [] and names(user, "favorites") == ["林间", "潮声"]
        assert names(member) == ["潮声"] and not names(member, "favorites")
        print("PASS web queue edits, paused and playing successor, last item stop, user isolation", flush=True)
        for track in [a, b, c]:
            edit(user, "queue", "add", track=track)
        grant = user.call("/music/queue/play", "POST", dict(track=b))
        controller = Client(guest.base, grant["control"])
        editor = Client(guest.base, grant["queueEditor"])
        editor.call("/music/lists", status=401)
        plan = controller.call("/music/player")
        picker = Client(guest.base,grant["playlistPicker"])
        target = "/music/player/playlists"
        choose = dict(revision=plan["listRevision"],track=b,op="choices")
        for forbidden in [guest, user, member, editor, controller, Client(guest.base,grant["stream"])]:
            forbidden.call(target,"PUT",choose,status=401)
        picker.call("/music/lists",status=401)
        private = member.call("/music/lists","POST",dict(name="个人"))
        assert picker.call(target,"PUT",choose)["lists"] == []
        picker.call(target,"PUT",dict(choose,op="add",list=private["id"],version=private["revision"]),status=404)
        picker.call(target,"PUT",dict(choose,op="add",list="favorites",version=1),status=400)
        picker.call(target,"PUT",dict(choose,op="create",name=" "),status=400)
        picker.call(target,"PUT",dict(choose,op="create",name="失败",track=songs["山雀"]),status=409)
        assert picker.call(target,"PUT",choose)["lists"] == []
        picker.call(target,"PUT",dict(choose,op="create",name="清晨"))
        stored, = picker.call(target,"PUT",choose)["lists"]
        assert stored["included"] and stored["count"] == 1 and stored["name"] == "清晨"
        put = dict(choose,op="add",list=stored["id"],version=stored["version"])
        picker.call(target,"PUT",put)
        assert names(user,stored["id"]) == ["林间"]
        picker.call(target,"PUT",dict(put,track=a))
        picker.call(target,"PUT",dict(put,track=c),status=409)
        assert names(user,stored["id"]) == ["林间","潮声"] and names(member,private["id"]) == []
        assert names(user) == ["潮声","林间","纸船"]
        print("PASS scoped playlist picker, isolation, invalid selection, duplicate and stale playlist")
        request = dict(revision=plan["listRevision"], current=b, track=b, op="remove")
        for client in [guest, member, user, controller, Client(guest.base, grant["stream"])]:
            client.call(route, "PUT", request, status=401)
        editor.call(route, "PUT", dict(request, track=songs["山雀"]), status=409)
        edit(user, "queue", "mode", mode="all")
        picker.call(target,"PUT",choose,status=409)
        editor.call(route, "PUT", request, status=409)
        assert names(user) == ["潮声", "林间", "纸船"]
        request["revision"] = detail(user)["revision"]
        result = editor.call(route, "PUT", request)
        assert result["replacement"]["chapter"] == c and result["replacement"]["positionMs"] == 0
        assert names(user) == ["潮声", "纸船"]
        print("PASS scoped editor, stale list, non-member track and atomic successor", flush=True)
    with windows_host(root, host) as (guest, _):
        user.base = editor.base = guest.base
        second = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        resume = second.call("/music/queue/play", "POST", {})
        live = Client(guest.base, resume["control"])
        assert live.call("/music/player")["playFrom"]["chapter"] == c
        editor.call(route, "PUT", dict(request, current=c, track=c, revision=detail(user)["revision"]), status=409)
        active = Client(guest.base, resume["queueEditor"])
        removal = dict(request, current=c, track=c, revision=detail(user)["revision"])
        assert active.call(route, "PUT", removal)["replacement"]["chapter"] == a
        assert live.call("/music/player")["progress"]["chapter"] == a
        assert names(user) == ["潮声"]
        edit(user, "queue", "add", track=b)
        edit(user, "queue", "add", track=c)
        edit(user, "queue", "mode", mode="shuffle")
        move = dict(revision=detail(user)["revision"], current=a, track=c, op="next")
        active.call(route, "PUT", move)
        assert names(user) == ["潮声", "纸船", "林间"]
        active.call(route, "PUT", dict(move, op="unfavorite", track=a, revision=detail(user)["revision"]))
        assert names(user, "favorites") == ["林间"]
        assert (root/"music/港湾/潮声.wav").is_file() and (root/"music/清晨/林间.wav").is_file()
        print("PASS restart and second client, superseded grant, wrap, shuffle, unfavorite, preserved files")
        edit(user, "queue", "mode", mode="order")
        last = detail(user)["tracks"][-1]["id"]
        previous = detail(user)["tracks"][-2]["id"]
        at_end = second.call("/music/queue/play", "POST", dict(track=last))
        recovered = second.call("/listen/recover", "POST", dict(id=at_end["recovery"]))
        renewed = Client(guest.base, recovered["queueEditor"])
        recovered_picker = Client(guest.base,recovered["playlistPicker"])
        request = dict(revision=detail(user)["revision"], current=last, track=last, op="remove")
        assert renewed.call(route, "PUT", request)["replacement"]["chapter"] == previous
        second.call("/auth/logout", "POST", status=204)
        recovered_picker.call(target,"PUT",choose,status=401)
        renewed.call(route, "PUT", dict(request, revision=detail(user)["revision"],
                                       track=previous, current=previous), status=401)
        assert detail(user)["tracks"][-1]["id"] == previous
        print("PASS grant recovery, last-track fallback and editor revocation on logout")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
