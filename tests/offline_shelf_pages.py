"""Browse real downloads and measure synthetic completed shelf metadata."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from audio_uploads import sample
from notebook import Client
from windows_organizer_all import ROUTE, change
from offline_groups import docker_host
from windows_comic_upgrade import windows_host


def measure(root, args):
    """Compare builds on the same machine, without a timing-based pass threshold."""
    login = dict(name="sample", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        guest.call("/auth/setup", "POST", dict(login, code=code))
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("offline_shelf_scale.cjs"))
            print("Rows in DOM, reload to layout (ms), grid (ms), search to layout (ms)")
            assert "shelfMeasured" in report, report[:180]
            print(report.split("### Ran Playwright code")[0][:250])


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    titles = [f"青山{i:02d}" for i in range(1, 51)]
    (root / "books").mkdir()
    for title in titles:
        (root / "books" / (title + ".txt")).write_text(
            f"第一章 {title}\n" + f"踏上山路，远望{title}。" * 70, "utf8")
    album = root / "music/远行"
    album.mkdir(parents=True)
    for i, track in enumerate(["小溪", "春雨"]):
        (album / (track + ".wav")).write_bytes(sample(7+i))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        for kind in ("books", "music"):
            client.call("/"+kind+"/scan", "POST")
        state = client.call(ROUTE)
        files = {r["title"]: dict(kind=r["kind"], id=r["id"]) for r in state["files"]}
        assert len(files) == 52
        for kind, name, picked in [
            ("folder", "旅行箱", list(files)),
            ("folder", "后半程", titles[24:]),
            ("tag", "珍藏", [titles[0], titles[-1], "春雨"]),
            ("tag", "暂存", [titles[1]]),
        ]:
            state = change(client, ROUTE, state, op="create", category=kind, name=name,
                           files=[files[k] for k in picked])
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "shelfPagesOK" in result, result[:290]
            print(result[:180])
        after = client.call(ROUTE)
        assert {r["id"] for r in after["files"]} == {r["id"] for r in files.values()}
        assert len(list(album.glob("*.wav"))) == 2 and len(list((root / "books").glob("*.txt"))) == 50
        print("PASS 52 originals, personal folders, hidden tag and matching track")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    parser.add_argument("--measure", action="store_true", help="time 3000 completed entries instead of downloading samples")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        if args.measure:
            measure(Path(temp), args)
        else:
            exercise(Path(temp), args)
