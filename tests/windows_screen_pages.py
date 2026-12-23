"""Check phone-sized screens over short and long TXT storage pages."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from offline_groups import docker_host
from windows_comic_upgrade import windows_host


def sample(guest, code, login):
    token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
    client = Client(guest.base, token)
    # Alternate full pages and four-scalar tails. Include supplementary characters.
    paragraph = "".join(f"{i:03}春风渡口🌙" for i in range(63))
    assert len(paragraph) == 504
    # Finish the chapter on a full storage page with no following preview.
    text = "第一章 归途\n" + (paragraph + "\n") * 8 + paragraph[:500] + "\n第二章 渡口\n船来了。"
    name = urlencode({"name": "山水长卷.txt"})
    path = "/books/" + client.call("/books?" + name, "POST", text.encode())["id"]
    client.call(path + "/shelf", "PUT", dict(on=True), 204)
    assert client.call(path)["pageUnits"][1:5] == [500, 4, 500, 4]
    client.call(path + "/progress", "PUT", dict(page=0, offset=0, revision=0))
    return client, path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument("--host", type=Path)
    target.add_argument("--image")
    args = parser.parse_args()
    serve = windows_host if args.host else docker_host
    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        login = dict(name="馆员", password=secrets.token_hex(14))
        with serve(root, args.host or args.image, setup=True) as (guest, code):
            sample(guest, code, login)
            with browser_session(guest.base, root, login["password"]) as run:
                result = run(Path(__file__).with_name("screen_pages_browser.cjs"))
                assert "pagesOK" in result.split("### Ran Playwright code")[0]
        print("PASS screen coverage, reverse, focus toolbar, long phone, landscape, focus, chapter jump and offline restart")

    with tempfile.TemporaryDirectory() as temp:
        root = Path(temp)
        with serve(root, args.host or args.image, setup=True) as (guest, code):
            client, path = sample(guest, code, login)
            for phase in ("firstDevice", "secondDevice"):
                with tempfile.TemporaryDirectory(dir=root) as profile:
                    with browser_session(guest.base, Path(profile), login["password"]) as run:
                        result = run(Path(__file__).with_name("resume_screens_browser.cjs"))
                        assert phase in result.split("### Ran Playwright code")[0]
                state = client.call(path)
                if phase == "firstDevice":
                    first = state
                else:
                    # One top-inset round trip, three height changes, a cancelled
                    # rotation and a reverse turn after reopening at the new width.
                    assert state["revision"] == first["revision"] + 9
                    assert (state["page"], state["offset"]) < (first["page"], first["offset"])
        print("PASS reverse while loading text and notes, cached return, rotation cancellation and exact progress writes")
