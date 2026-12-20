"""Check offline playback and removal in two real browser tabs."""
import argparse
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, host):
    songs = root / "music/傍晚"
    songs.mkdir(parents=True)
    (songs / "溪水.wav").write_bytes(sample(431))
    (songs / "风铃.wav").write_bytes(sample(14))
    (songs / "松林.wav").write_bytes(sample(29))
    login = dict(name="sample", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        user = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        user.call("/music/scan", "POST")
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_suffix(".cjs"))
            assert "guardOK" in result.split("### Ran Playwright code")[0], result[:300]
        assert (songs / "松林.wav").read_bytes() == sample(29)
        print("PASS paused playback, stale dialog, cross-tab album protection and release")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), p.parse_args().host)
