"""Test album-independent music selection, indexing and audiobook navigation."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from audio_uploads import sample
from browser_session import browser_session
from music_lists import detail
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_music_artists import paging_fixture, prepare, seed


def query(client, **values):
    return client.call("/music/songs?" + urlencode(values))


def exercise(root, args):
    prepare(root, args.ffmpeg)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin = seed(guest, code, login)
        other = dict(login, name="家人")
        admin.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        guest.call("/music/songs", status=401)
        member.call("/music/songs?offset=1", status=400)
        member.call("/music/songs?sort=unknown", status=400)
        songs = query(member)
        assert songs["total"] == 10
        assert [t["title"] for t in songs["tracks"]][:2] == ["City", "Hill"]
        assert query(member, q="eChO")["total"] == 2
        assert query(member, q="林川")["total"] == 5
        assert query(member, sort="artist")["tracks"][-1]["artist"] == ""
        assert query(member, q="河 & 山 / 2026")["total"] == 1
        match = query(member, q="四季来信", sort="album")
        assert [t["title"] for t in match["tracks"]] == ["晚风","雨声","向海"]
        selection = dict(q="四季来信", sort="album", snapshot=match["snapshot"])
        target = match["tracks"][1]["id"]
        path = "/music/queue/play"
        member.call(path, "POST", dict(songs=selection, track=target))
        saved = detail(member)
        assert [t["id"] for t in saved["tracks"]] == [t["id"] for t in match["tracks"]]
        member.call(path, "POST", dict(songs=selection, list="queue"), status=400)
        member.call(path, "POST", dict(songs=selection, track=songs["tracks"][0]["id"]), status=404)
        assert detail(member) == saved
        meta = "/music/tracks/" + target + "/metadata"
        original = admin.call(meta)
        admin.call(meta, "PUT", dict(original, fields=dict(title="新曲名")))
        member.call(path, "POST", dict(songs=selection, track=target), status=409)
        assert query(member, q="新曲名")["tracks"][0]["id"] == target
        assert detail(member)["revision"] == saved["revision"]
        admin.call(meta, "PUT", dict(original, revision=admin.call(meta)["revision"]))
        assert not detail(admin)["tracks"]
        print("PASS credits, ordering, query scope, metadata conflicts and independent queues", flush=True)

        folder = root / "music" / "小调"
        folder.mkdir()
        for i in range(54):
            (folder / f"晨曲{i:02}.wav").write_bytes(sample(15) + bytes([i]))
        admin.call("/music/scan", "POST", timeout=45)
        folder = root / "audiobooks" / "山居"
        folder.mkdir()
        for i in range(1, 109):
            (folder / f"第{i:03}章.wav").write_bytes(sample(28) + bytes([i]))
        admin.call("/audiobooks/scan", "POST", timeout=45)
        assert query(admin)["total"] == 64
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("songs_browser.cjs"))
            assert "songsReady" in result.split("### Ran Playwright code")[0]
        assert [t["id"] for t in detail(member)["tracks"]] == [t["id"] for t in match["tracks"]]
        assert [t["title"] for t in detail(admin)["tracks"]] == ["晚风","雨声","向海"]
    with windows_host(root, args.host) as (guest, _):
        admin.base = guest.base
        book, = admin.call("/audiobooks")["books"]
        assert book["lastChapter"] == "第107章" and book["positionMs"] > 0
        assert len(detail(admin, "favorites")["tracks"]) == 1
        paging_fixture(root, match["tracks"][0]["book"])
        first = query(admin, q="fixture")
        last = query(admin, q="fixture", offset=2000)
        assert first["total"] == last["total"] == 2051
        assert [t["id"] for t in first["tracks"] + last["tracks"]] == [f"fixture-{i:04}" for i in range(2051)]
        assert query(admin, q="fixture-2050")["total"] == 1
        admin.call(path, "POST", dict(songs=dict(q="fixture",offset=2000,snapshot=last["snapshot"])))
        assert [t["id"] for t in detail(admin)["tracks"]] == [t["id"] for t in last["tracks"]]
        print("PASS protected playback, chapter 107 after restart, and 2,000 + 51 index entries")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
