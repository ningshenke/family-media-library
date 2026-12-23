"""Download task browsing on the offline shelf and optional large local inventories."""
import argparse
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample
from browser_session import browser_session
from offline_groups import docker_host
from windows_comic_upgrade import windows_host
from windows_novel_navigation import prepare
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    login = dict(name="sample", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    if not args.measure:
        album = root / "music/港湾"
        album.mkdir(parents=True)
        for i, title in enumerate(["潮声", "夜航", "轻风"]):
            (album / (title + ".wav")).write_bytes(sample(184+i))
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        if args.measure:
            guest.call("/auth/setup", "POST", dict(login, code=code))
        else:
            client, path = prepare(guest, code, login)
            before = client.call(path)
            client.call("/music/scan", "POST")
            state = client.call(ROUTE)
            pair = [dict(kind="music", id=f["id"]) for f in state["files"] if f["title"] in ("潮声", "夜航")]
            assert len(pair) == 2
            change(client, ROUTE, state, op="create", category="tag", name="出门", files=pair)
        with browser_session(guest.base, root, login["password"]) as run:
            script = "offline_task_scale.cjs" if args.measure else "offline_task_list.cjs"
            report = run(Path(__file__).with_name(script)).split("### Ran Playwright code")[0]
            print(report[:280])
            if args.measure:
                assert "tasksMeasured" in report
            else:
                assert "tasksOK" in report
        if not args.measure:
            after = client.call(path)
            assert before["revision"] == after["revision"] and before["toc"] == after["toc"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    parser.add_argument("--measure", action="store_true", help="measure local task rendering on either build")
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
