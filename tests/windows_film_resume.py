"""Exercise the per-work video shelf and paged per-file log on an isolated Windows host."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_film_search import prepare_catalog, seed_catalog


def set_position(client, video, ms):
    p = video["progress"]
    client.call("/videos/"+video["id"]+"/progress", "PUT",
                dict(positionMs=ms, durationMs=48000, revision=p["revision"]))


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    files = root / "videos"
    data = (files / "群山余晖.webm").read_bytes()
    for i in range(11):
        (files / f"旅行日记{i:02}.webm").write_bytes(data+bytes([i]))
    login = dict(name="馆员", password=secrets.token_hex(14))
    other = dict(name="家人", password=secrets.token_hex(14))
    with windows_host(root, args.host, setup=True) as (guest, code):
        admin, shows, versions, single = seed_catalog(guest, code, login)
        admin.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        catalog = {v["id"]: v for v in admin.call("/videos")}
        # Put the alternate cut behind the first history page. The same
        # series must still occupy only one slot, regardless of page size.
        set_position(admin, catalog[versions[0]], 22000)
        for item in catalog.values():
            if item["title"].startswith("旅行日记"):
                set_position(admin, item, 48000)
        set_position(admin, catalog[single], 9000)
        set_position(admin, catalog[shows[2]["id"]], 17000)
        set_position(admin, catalog[versions[1]], 12000)
        old = admin.call("/watch-history")
        assert "videoWorks" not in old and "versionGroup" not in old["items"][0]
        page = admin.call("/watch-history?works=true")
        assert len(page["items"]) == 12 and page["next"]
        assert [w["id"] for w in page["videoWorks"]] == [versions[1], shows[2]["id"], single]
        assert page["videoWorks"] == admin.call("/home?extended=true&works=true")["videoWorks"]
        assert page["items"][0]["versionGroup"]["label"] == "导演版"
        more = admin.call("/watch-history?works=true&before="+str(page["next"]))
        assert "videoWorks" not in more and more["next"] is None
        assert len({v["id"] for v in page["items"] + more["items"]}) == 16
        assert any(v["id"] == versions[0] and v["versionGroup"]["label"] == "院线版" for v in more["items"])
        assert member.call("/watch-history?works=true") == dict(items=[], videoWorks=[], next=None)
        print("PASS opt-in contract, independent paging, home ordering and account isolation", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("film_resume_browser.cjs"))
            assert "resumeLogOK" in result.split("### Ran Playwright code")[0]
        # A completed season should direct the other viewer to the next
        # season even if they have a partial record for an earlier episode.
        family = {v["id"]: v for v in member.call("/videos")}
        set_position(member, family[shows[0]["id"]], 5000)
        set_position(member, family[shows[1]["id"]], 48000)
        with browser_session(guest.base, root, other["password"]) as run:
            result = run(Path(__file__).with_name("film_resume_next.cjs"))
            assert "resumeSeasonOK" in result.split("### Ran Playwright code")[0]
    with windows_host(root, args.host) as (guest, _):
        admin.base = member.base = guest.base
        history = {v["id"]: v["progress"]["positionMs"] for v in admin.call("/videos")}
        for ident, start in [(versions[0], 22000), (versions[1], 12000), (shows[2]["id"], 17000)]:
            assert start < history[ident] < start+4500, (start, history[ident])
        assert history[shows[0]["id"]] == 3200 and history[single] == 9000
        other_history = {v["id"]: v["progress"]["positionMs"] for v in member.call("/videos")}
        assert other_history[shows[0]["id"]] == 5000 and other_history[shows[1]["id"]] == 48000
        assert 0 < other_history[shows[2]["id"]] < 4500 and not other_history[versions[1]]
        print("PASS editions, direct resume, history retry, season boundary and saved positions after restart")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--ffmpeg", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
