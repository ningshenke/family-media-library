"""Check per-account reading states and range selection using a disposable comic."""
import argparse
from pathlib import Path
import secrets
import tempfile
from zipfile import ZipFile

from browser_session import browser_session
from comic_groups import picture
from comic_series import pdf
from notebook import Client
from windows_comic_upgrade import windows_host


def prepare(root):
    folder = root / "books" / "江上行"
    folder.mkdir(parents=True)
    (folder / "封面.pdf").write_bytes(pdf(.12))
    for number in range(1, 157):
        if number == 71:
            continue
        with ZipFile(folder / f"第{number:03}话.cbz", "w") as archive:
            for page in range(3):
                archive.writestr(f"{page}.png", picture(number + page))
    (folder / "第072话 下篇.pdf").write_bytes(pdf(.4))


def seed(guest, code, login):
    client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
    assert not client.call("/books/scan", "POST", timeout=90)["failed"]
    series, = client.call("/comic-series")
    chapters = series["chapters"]
    assert len(chapters) == 157 and [c["number"] for c in chapters[70:74]] == [70, 72, 72, 73]
    paths = ["/books/" + c["book"] for c in chapters]
    for i in (1, 4, 71):
        client.call(paths[i]+"/shelf", "PUT", dict(on=True), 204)
        client.call(paths[i]+"/reading-status", "PUT", dict(mark="finished", revision=0))
    client.call(paths[2]+"/progress", "PUT", dict(page=1, revision=0))
    client.call(paths[38]+"/progress", "PUT", dict(page=1, imageY=3250, revision=0))
    return client, paths


def exercise(root, host):
    prepare(root)
    login = dict(name="馆员", password=secrets.token_hex(12))
    with windows_host(root, host, setup=True) as (guest, code):
        client, paths = seed(guest, code, login)
        client.call("/users", "POST", dict(login, name="家人"))
        with browser_session(guest.base, root, login["password"]) as run:
            report = run(Path(__file__).with_name("issue_overview_browser.cjs"))
            assert "overviewOK" in report.split("### Ran Playwright code")[0]
        assert client.call(paths[38])["imageY"] == 3250
        assert client.call(paths[3])["revision"] == 1
        assert client.call(paths[71])["shelf"]["mark"] == "finished"
        for i in (0, 5, 37, 72, 145):
            assert client.call(paths[i])["revision"] == 0
        print("PASS reading state overview, ranges, missing number, copies, selection, progress and sign-out")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
