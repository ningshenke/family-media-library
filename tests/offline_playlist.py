"""Exercise offline personal queues with local audio and video files."""
import argparse
import io
from pathlib import Path
import secrets
import subprocess
import tempfile

from PIL import Image

from audio_uploads import sample
from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from originals import scan_video
from windows_comic_upgrade import windows_host
from windows_home import prepare
from windows_organizer_all import ROUTE, change


def exercise(root, args):
    prepare(root, args.ffmpeg)
    for i, path in enumerate(["music/专辑2/早起", "music/专辑3/细雨", "music/专辑10/归途",
                               "music/专辑1/散步", "audiobooks/长河/引子"]):
        target = root / (path + ".wav")
        target.parent.mkdir(exist_ok=True)
        target.write_bytes(sample(32+i))
    # Use different frames so file identity does not depend on container metadata.
    frames = io.BytesIO()
    for i in range(12):
        Image.new("RGB", (160, 90), (160, 20*i, 55)).save(frames, "JPEG")
    subprocess.run([args.ffmpeg, "-v", "error", "-f", "image2pipe", "-framerate", "1",
                    "-c:v", "mjpeg", "-i", "pipe:0", "-c:v", "libvpx", str(root / "videos/远山.webm")],
                   input=frames.getvalue(), check=True, timeout=30)
    login = dict(name="sample", password=secrets.token_hex(12))
    serve = windows_host if args.host else docker_host
    with serve(root, args.host or args.image, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        for kind in ("music", "audiobooks"):
            client.call("/"+kind+"/scan", "POST")
        scan_video(client)
        state = client.call(ROUTE)
        rows = {i["title"]:dict(kind=i["kind"], id=i["id"]) for i in state["files"]}
        for category, name, titles in [
            ("folder", "通勤", ["归途", "早起", "散步", "细雨", "潮声", "第一章", "引子", "山河纪行", "远山"]),
            ("tag", "放松", ["归途", "早起"]),
            ("tag", "归档", ["细雨"]),
        ]:
            state = change(client, ROUTE, state, op="create", category=category, name=name,
                           files=[rows[t] for t in titles])
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_suffix(".cjs")).split("### Ran Playwright code")[0]
            assert "playlistOK" in report, report[:450]
        # Look up the server-side positions through a separate login.
        other = Client(guest.base, guest.call("/auth/login", "POST", login)["token"])
        tracks = {i["title"]: i["progress"] for i in other.call("/offline/media?kind=music")["items"]}
        assert tracks["早起"]["positionMs"] == 21000
        assert "散步" not in tracks and "细雨" not in tracks
        change(other, ROUTE, other.call(ROUTE), op="hide", hidden=False, files=[rows["散步"]])
        tracks = {i["title"]: i["progress"] for i in other.call("/offline/media?kind=music")["items"]}
        assert tracks["散步"]["positionMs"] == tracks["散步"]["durationMs"] == 35000
        print("PASS scoped offline playback, manual and automatic changes, exclusions and second-client progress")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    option = parser.add_mutually_exclusive_group(required=True)
    option.add_argument("--host", type=Path)
    option.add_argument("--image")
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
