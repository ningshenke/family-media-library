"""Personal listening positions and direct track selection in family search."""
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
from windows_home import position
from windows_offline_strip import landscape
from windows_sound import prepare, seed


def samples(root):
    prepare(root)
    for i, name in enumerate(("山居笔记", "山海之间的旅行与遥远的回声 · 城市音乐记录 第三辑")):
        album = root / "music" / name
        album.mkdir()
        for j, song in enumerate(("夜雨", "薄雾", "山径")):
            (album / (song + ".wav")).write_bytes(sample(101 + i * 3 + j))
        if not i:
            (album / "cover.png").write_bytes(landscape(1))


def find(client, text, kind):
    query = urlencode(dict(q=text, kind=kind))
    return client.call("/library-search?" + query)["groups"][0]["items"]


def exercise(root, host):
    samples(root)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        user, books, albums, _ = seed(guest, code, login)
        family = dict(name="家人", password=secrets.token_hex(14))
        user.call("/users", "POST", family)
        other = Client(guest.base, guest.call("/auth/login", "POST", family)["token"])
        grant = user.call("/music/albums/" + albums["山居笔记"] + "/play", "POST")
        position(Client(guest.base, grant["control"]), "/listen", 0, 17000, 101000)
        old = detail(user)
        for kind, work, ms in [("music", albums["山居笔记"], 17000), ("audiobooks", books["山居笔记"], 9000)]:
            hits = find(user, "山居笔记", kind)
            assert hits[0]["id"] == work and hits[0]["parent"] is None
            info = hits[0]["listen"]
            assert all(h["listen"] == info for h in hits)
            assert info["positionMs"] == ms and info["id"] == work
            assert info["count"] == (3 if kind == "music" else 55)
            assert all(h["listen"]["lastId"] is None and h["listen"]["positionMs"] is None
                       for h in find(other, "山居笔记", kind))
        assert find(user, "古城记", "audiobooks")[0]["listen"]["nextId"] is None
        assert find(user, "天边的云", "audiobooks")[0]["listen"]["nextTitle"] == "第002章 归途"
        assert len({t["listen"]["id"] for t in find(user, "夜雨", "music")}) == 2
        assert old == detail(user)
        with browser_session(guest.base, root, login["password"]) as run:
            assert "audioSearch" in run(Path(__file__).with_name("sound_search_browser.cjs"))
        assert not detail(other)["tracks"]
        assert find(other, "山居笔记", "audiobooks")[0]["listen"]["lastId"] is None
        missing = root / "audiobooks/山居笔记/第055章 归途.wav"
        missing.rename(root / missing.name)
        user.call("/audiobooks/scan", "POST")
        stale = find(user, "山居笔记", "audiobooks")[0]["listen"]
        assert stale["missing"] and stale["lastId"] is None and stale["lastTitle"] is None
        print("PASS search covers, queue preservation, exact selection, live positions, missing chapter and isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
