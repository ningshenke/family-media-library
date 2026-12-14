"""Check long chapter lists on a local server, online and without connectivity."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from publication_navigation import sample
from windows_comic_upgrade import windows_host


def prepare(guest, code, account):
    total = 245
    token = guest.call("/auth/setup", "POST", dict(account, code=code))["token"]
    client = Client(guest.base, token)
    titles = ["云海初晴", "松林来信", "月下归舟", "渡口的灯", "长风过岭", "入山", "旧友重逢", "雪落青崖"]
    text = "\n".join(
        f"第{i}章　{titles[(i-1) % len(titles)]}\n" +
        ("　　暮色沿着石阶漫了上来。远处的渡船收起了帆，只剩一盏灯，隔着薄雾在水面上轻轻摇晃。🌙\n"
         "　　“还要等多久？”林舟把信折好，藏进袖中。\n"
         "　　老人抬起头，望向北面的群山。\n"
         "　　“等风停。山路远，趁着月色还能多走几里。”\n") * 5
        for i in range(1, total+1)
    )
    name = urlencode({"name": "青山渡.txt"})
    book = client.call("/books?" + name, "POST", text.encode())["id"]
    path = "/books/" + book
    client.call(path + "/shelf", "PUT", dict(on=True), 204)
    toc = client.call(path)["toc"]
    assert len(toc) == total
    chapter = toc[162]
    client.call(path+"/progress", "PUT", dict(page=chapter["page"], offset=chapter.get("offset", 0), revision=0))
    return client, path



def exercise_epub(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        token = guest.call("/auth/setup", "POST", dict(login, code=code))["token"]
        client = Client(guest.base, token)
        title, content = sample(dock_repeats=4300)
        query = urlencode({"name": title + ".epub"})
        path = "/books/" + client.call("/books?" + query, "POST", content)["id"]
        client.call(path + "/shelf", "PUT", dict(on=True), 204)
        _, start, end, following, _ = client.call(path)["publicationToc"]
        assert end["page"] > start["page"] + 3 and end["page"] == following["page"]
        client.call(path + "/progress", "PUT", dict(page=start["page"], offset=start["offset"], revision=0))
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("novel_epub_browser.cjs"))
            assert "epubOK" in result.split("### Ran Playwright code")[0]
        for chapter in (end, following):
            revision = client.call(path)["revision"]
            client.call(path + "/progress", "PUT", dict(page=chapter["page"], offset=chapter["offset"],
                                                         revision=revision))
            labels = client.call("/home?extended=true&chapters=true")["chapters"]
            assert labels[path.rsplit("/", 1)[1]] == dict(title=chapter["title"], revision=revision + 1)
        print("PASS EPUB chapters across pages, same-page resume labels and partial downloads")


def exercise_jump(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        prepare(guest, code, login)
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("novel_jump_browser.cjs"))
            assert "jumpOK" in result.split("### Ran Playwright code")[0]
        print("PASS novel jump controls, viewport fit, cancellation and competing online and offline updates")


def exercise(directory, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(directory, host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        with browser_session(guest.base, directory, login["password"]) as run:
            result = run(Path(__file__).with_name("novel_navigation_browser.cjs"))
            assert "novelOK" in result.split("### Ran Playwright code")[0]
        saved = client.call(path)
        assert saved["page"] == 162
        assert saved["offset"] == int((len(client.call(path + "/pages/162")["text"]) - 1) * .75 + .5)
        print("PASS 245 chapters, range selection, reverse order, original numbers, previews, offline resume and sync")
        endpoint = "/home?extended=true&chapters=true"
        assert "chapters" not in client.call("/home?extended=true")
        book = path.split("/")[-1]
        original = client.call(endpoint)["chapters"][book]
        assert original["title"].startswith("第163章")
        client.call(path + "/txt-layout", "PUT", dict(prefix="老人", revision=0))
        label = client.call(endpoint)["chapters"][book]
        assert label["title"].startswith("老人") and label["revision"] == saved["revision"]
        other = dict(name="访客", password=secrets.token_hex(14))
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
        assert member.call(endpoint)["chapters"] == {}
        member.call(path + "/progress", "PUT", dict(page=162, offset=saved["offset"], revision=0))
        assert member.call(endpoint)["chapters"][book]["title"] == original["title"]
        client.call(path + "/txt-layout/undo", "POST", dict(revision=1))
        assert client.call(endpoint)["chapters"][book] == original
        print("PASS personal TXT labels, undo, legacy response and account isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    args = parser.parse_args()
    for scenario in (exercise, exercise_epub, exercise_jump):
        with tempfile.TemporaryDirectory() as temp:
            scenario(Path(temp), args.host)
