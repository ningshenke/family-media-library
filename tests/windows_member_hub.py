"""Check one browser shared by two members against the packaged Windows host."""
import argparse
from pathlib import Path
import secrets
import tempfile

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, host):
    password = secrets.token_hex(16)
    (root / "曲目.wav").write_bytes(sample(3))
    (root / "章节.wav").write_bytes(sample(4))
    with windows_host(root, host, setup=True) as (guest, code):
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(
            name="馆员", password=password, code=code))["token"])
        admin.call("/users", "POST", dict(name="家人", password=password))
        with browser_session(guest.base, root, password) as run:
            result = run(Path(__file__).with_name("member_hub_browser.cjs"))
            assert "memberHubOK" in result.split("### Ran Playwright code")[0]
        for kind, folder, name in [("music", "测试专辑", "曲目.wav"), ("audiobooks", "测试书", "章节.wav")]:
            path = root / kind / ".family-inbox" / folder / name
            assert list((root / kind).rglob("*.wav")) == [path]
            assert path.read_bytes() == (root / name).read_bytes()
    print("PASS navigation, profile, search return, per-user listening preference and separate audio uploads")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
