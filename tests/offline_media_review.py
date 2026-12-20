"""Compare the media picker, an interrupted local queue and account-scoped groups."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_downloads import contents
from windows_home import prepare
from windows_organizer_all import ROUTE, change


def pages(root, owner, peer):
    folder = root / "music/顺序"
    folder.mkdir()
    for i in range(45):
        (folder / f"分页曲目{i:02}.wav").write_bytes(sample(1, rate=8000+i))
    owner.call("/music/scan", "POST", timeout=60)
    path = "/offline/media?" + urlencode(dict(kind="music", q="分页曲目"))

    def ids(client):
        one = client.call(path)
        assert len(one["items"]) == 40 and one["next"] == 40
        two = client.call(path+"&offset=40")
        assert two["next"] is None
        return [i["id"] for i in one["items"] + two["items"]]

    before = ids(peer)
    assert len(set(before)) == 45
    omit = {before[i] for i in (0, 10, 39, 40)}
    change(owner, ROUTE, owner.call(ROUTE), op="hide", hidden=True,
           files=[dict(kind="music", id=i) for i in omit])
    assert ids(owner) == [i for i in before if i not in omit] and ids(peer) == before
    print("PASS hide before paging, 40 plus 1 visible without a gap or repeat", flush=True)


def exercise(root, host, ffmpeg):
    prepare(root, ffmpeg)
    (root / "music/港湾/潮声.wav").write_bytes(sample(210))
    originals = contents(root)
    login = dict(name="sample", password=secrets.token_hex(12))
    other = dict(name="other", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        owner = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        owner.call("/users", "POST", other)
        peer = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        for kind in ("music", "audiobooks"):
            owner.call("/"+kind+"/scan", "POST")
        scan_video(owner)
        data = owner.call(ROUTE)
        row = {f["title"]: dict(kind=f["kind"], id=f["id"]) for f in data["files"]}
        data = change(owner, ROUTE, data, op="create", name="暂存", category="tag",
                      files=[row["潮声"], row["第一章"], row["山河纪行"]])
        tag = data["groups"][0]["id"]
        data = change(owner, ROUTE, data, op="hideTag", group=tag, hidden=True)
        data = change(owner, ROUTE, data, op="hide", hidden=True, files=[row["第二章"]])
        for kind, title in [("music", "潮声"), ("audiobook", "第一章"), ("audiobook", "第二章"), ("video", "山河纪行")]:
            path = "/offline/media?" + urlencode(dict(kind=kind))
            key = row[title]["id"]
            for account, visible in [(peer, True), (owner, False)]:
                for query in ("", "&" + urlencode(dict(q=title))):
                    result = account.call(path+query)
                    assert (key in [i["id"] for i in result["items"]]) == visible, (kind, title, visible)
            # Existing downloads still need to reconcile progress by exact ID.
            assert owner.call(path+"&id="+key)["items"][0]["id"] == key
        data = change(owner, ROUTE, data, op="hideTag", group=tag, hidden=False)
        data = change(owner, ROUTE, data, op="hide", hidden=False, files=[row["第二章"]])
        change(owner, ROUTE, data, op="create", name="路上", category="folder", files=[row["潮声"], row["第二章"]])
        print("PASS scoped picker, title search and explicit progress lookup", flush=True)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "mediaReviewOK" in result.split("### Ran Playwright code")[0], result[:330]
        assert contents(root) == originals and not peer.call(ROUTE)["groups"]
        print("PASS held queue, partial bytes, cold start, grouping, retries and original files", flush=True)
        pages(root, owner, peer)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    p.add_argument("--ffmpeg", type=Path, required=True)
    args = p.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), args.host, args.ffmpeg)
