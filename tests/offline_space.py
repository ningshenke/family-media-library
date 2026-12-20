"""Exercise IndexedDB quota failures using a disposable library, without filling a disk."""
import argparse
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_organizer_all import ROUTE, change


def exercise(root, host):
    (root / "books").mkdir()
    for title in ("枫桥", "星野"):
        (root / "books" / (title+".txt")).write_text("第一章 "+title+"\n"+("晚风经过"+title+"。\n")*160, encoding="utf8")
    songs = root / "music/傍晚"
    songs.mkdir(parents=True)
    (songs / "溪水.wav").write_bytes(sample(431))
    (songs / "风铃.wav").write_bytes(sample(14))
    (songs / "松林.wav").write_bytes(sample(29))
    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        user = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        for kind in ("books", "music"):
            user.call("/"+kind+"/scan", "POST")
        data = user.call(ROUTE)
        files = [dict(kind=f["kind"], id=f["id"]) for f in data["files"] if f["title"] == "枫桥"]
        assert len(files) == 1
        change(user, ROUTE, data, op="create", category="tag", name="整理中", files=files)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "spaceOK" in result.split("### Ran Playwright code")[0], result[:300]
        assert (root / "books/星野.txt").is_file() and (songs / "溪水.wav").read_bytes() == sample(431)
        print("PASS quota, write rollback, halted queue, space manager, offline restart and scoped resume")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args().host)
