"""Check appearance across online, offline and reading surfaces on the packaged server."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from windows_comic_upgrade import windows_host
from windows_film_search import prepare_catalog, seed_catalog
from windows_sound import prepare as prepare_audio


def seed(client):
    for kind in ("music", "audiobooks"):
        result = client.call("/"+kind+"/scan", "POST", timeout=50)
        assert not result["failed"]
    for index, title in enumerate(["长安来信", "灯下客", "山海夜航"]):
        body = "\n".join("第1章　潮生\n" + ("晚风掠过水面，远山亮起了渔火。" + title + "。") * 22
                         for _ in range(30))
        book = client.call("/books?" + urlencode({"name": title+".txt"}), "POST", body.encode())
        path = "/books/" + book["id"]
        client.call(path + "/shelf", "PUT", dict(on=True), 204)
        client.call(path + "/progress", "PUT", dict(page=0, offset=4+index, revision=0))


def exercise(root, args):
    prepare_catalog(root, args.ffmpeg)
    prepare_audio(root)
    login = dict(name="馆员", password=secrets.token_hex(15))
    with windows_host(root, args.host, setup=True) as (guest, code):
        client, *_ = seed_catalog(guest, code, login)
        seed(client)
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("appearance_browser.cjs"))
            assert "appearanceOK" in result.split("### Ran Playwright code")[0]
        print("PASS online and offline appearance, system changes, explicit override, tabs and reading paper")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--ffmpeg", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
