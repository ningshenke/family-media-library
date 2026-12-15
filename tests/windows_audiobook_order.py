"""Check chapter order and resume identity after upgrading a local audiobook collection."""
import argparse
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_home import position


def player(admin, book):
    grant = admin.call("/audiobooks/" + book + "/play", "POST")
    return Client(admin.base, grant["control"])


def exercise(root, args):
    names = ["第一章", "第二章", "第三章", "第４章", "第十章", "第十一章", "第一百零一章", "第一百零二章"]
    directory = root / "audiobooks" / "山中"
    directory.mkdir(parents=True)
    for i, name in enumerate(reversed(names)):
        (directory / (name + ".wav")).write_bytes(sample(42 + i))
    login = dict(name="馆员", password=secrets.token_urlsafe(24))
    with windows_host(root, args.previous_host, setup=True) as (guest, code):
        token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
        admin = Client(guest.base, token)
        admin.call("/audiobooks/scan", "POST")
        book, = admin.call("/audiobooks")["books"]
        audio = player(admin, book["id"])
        old = audio.call("/listen")["chapters"]
        i = [c["title"] for c in old].index("第三章")
        position(audio, "/listen", i, 11000, 47000)
        saved = audio.call("/listen")["progress"]
    with windows_host(root, args.host) as (guest, _):
        admin = Client(guest.base, token)
        admin.call("/audiobooks/scan", "POST")
        audio = player(admin, book["id"])
        current = audio.call("/listen")
        chapters = current["chapters"]
        assert [c["title"] for c in chapters] == names
        assert {c["title"]: c["id"] for c in old} == {c["title"]: c["id"] for c in chapters}
        if i != 2:
            assert chapters[i]["id"] != saved["chapter"]
        assert current["progress"] == saved and saved["chapter"] == chapters[2]["id"]
        assert saved["positionMs"] == 11000
        position(audio, "/listen", 0, 49000, 49000)
        resume, = admin.call("/home")["audio"]
        assert resume["title"] == "第二章" and resume["positionMs"] == 0
        print("PASS ordered 8 chapters, stable IDs and progress, next chapter after upgrade",
              "previous index", i + 1, "current index", 3)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--previous-host", type=Path, required=True)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args())
