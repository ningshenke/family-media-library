"""Comic map navigation, shelf membership and exact resume on a packaged service."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_issue_overview import prepare, seed


def exercise(root, host):
    prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(16))
    with windows_host(root, host, setup=True) as (guest, code):
        client, paths = seed(guest, code, login)
        # Two collections refer to the same files, with different ranges.
        extra = root / "books" / "下卷"
        extra.mkdir()
        for n in (37, 38):
            src = extra.with_name("江上行") / f"第{n:03}话.cbz"
            (extra / src.name).write_bytes(src.read_bytes())
        assert not client.call("/books/scan", "POST")["failed"]
        assert len(client.call("/comic-series")) == 2
        other = dict(login, name="家人")
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])

        def shelf():
            return {b["id"] for b in client.call("/books") if b["onShelf"]}

        before = shelf()
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("series_map_browser.cjs"))
            assert "seriesMapOK" in result.split("### Ran Playwright code")[0]
        assert shelf() == before | {paths[39].split("/")[-1]}
        assert not any(b["onShelf"] or b["page"] is not None for b in member.call("/books"))
        assert client.call(paths[38])["imageY"] == 3250
        assert client.call(paths[71])["shelf"]["mark"] == "finished"
        assert all(client.call(paths[i])["revision"] == 0 for i in (0, 3, 37, 39, 72, 145))
        print("PASS partial shelf, full resume, shared issues, map, gaps, copy order, selected addition and account isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
