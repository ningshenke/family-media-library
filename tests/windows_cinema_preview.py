"""Check seek frame pixels and committed progress on the packaged Windows host."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from windows_cinema import prepare, seed
from windows_comic_upgrade import windows_host


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        prepare(root, args.ffmpeg)
        login = dict(name="馆员", password=secrets.token_hex(14))
        with windows_host(root, args.host, setup=True) as (guest, code):
            client, paths = seed(guest, code, login)
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("cinema_preview.cjs"))
                assert "previewOK" in result.split("### Ran Playwright code")[0]
            watched = {v["id"]: v["progress"] for v in client.call("/videos")}
            assert watched[paths[0].split("/")[-1]]["positionMs"] == 21600
            assert all(watched[p.split("/")[-1]]["revision"] == 0 for p in paths[1:])
            print("PASS preview pixels, fine seek, cancel, Back, exact progress and unavailable preview fallback")
