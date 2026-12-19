"""Check tiny chapters, batched marks and offline note sync on a disposable host."""
import argparse
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlencode

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


def exercise(root, host):
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        text = "\n".join(f"第{i}章 夏\n小荷。" for i in range(1, 75))
        path = "/books/" + client.call("/books?" + urlencode({"name": "莲塘.txt"}), "POST", text.encode())["id"]
        client.call(path + "/shelf", "PUT", dict(on=True), 204)
        client.call(path + "/progress", "PUT", dict(page=0, offset=0, revision=0))
        assert client.call(path)["pages"] == 74
        assert client.call("/offline/identity")["notePages"] == 64
        with browser_session(guest.base, root, login["password"]) as run:
            output = run(Path(__file__).with_name("joined_chapters_browser.cjs"))
            assert "shortOK" in output.split("### Ran Playwright code")[0]
        print("PASS short screens, reverse after reload, notes and offline turns", flush=True)
        other = dict(name="访客", password=secrets.token_hex(14))
        client.call("/users", "POST", other)
        member = Client(guest.base, guest.call("/auth/login", "POST", other)["token"])
    with windows_host(root, host) as (guest, _):
        member.base = client.base = guest.base
        route = path + "/offline/pages"
        batch = dict(pages=list(range(9, 17)), previewNotes=True)
        guest.call(route, "POST", batch, 401)
        for invalid in [[1, 3], [1, 1], [3, 2], list(range(9))]:
            client.call(route, "POST", dict(batch, pages=invalid), 400)
        assert "notes" not in client.call(route, "POST", dict(pages=batch["pages"]))
        assert member.call(route, "POST", batch)["notes"] == []
        notes = client.call(route, "POST", batch)["notes"]
        assert {n["note"]:len(n["parts"]) for n in notes} == {"十五章":15, "离线十六章":16}
        for n in notes:
            assert n["anchor"] == "matched" and n["quote"] == "".join(p["quote"] for p in n["parts"])
        assert not client.call(route, "POST", dict(batch, pages=[16]))["notes"]
        # Test the maximum permitted span, and verify that exceeding it
        # does not write a partial note or change reading progress.
        state = client.call(path)
        runs = client.call(route, "POST", dict(pages=list(range(64))))["pages"]
        runs.extend(client.call(route, "POST", dict(pages=[64]))["pages"])
        for count, status in [(65, 409), (64, 200)]:
            parts = [dict(page=p["page"], offset=0, endOffset=len(p["text"]), quote=p["text"]) for p in runs[:count]]
            quote = "".join(p["quote"] for p in parts)
            client.call(path + "/annotations", "POST", dict(page=0, offset=0, quote=quote, parts=parts,
                        endOffset=len(quote), note="远处", color="amber", tags=[]), status)
        assert len(client.call(route, "POST", dict(batch, pages=[63]))["notes"]) == 1
        assert not client.call(route, "POST", dict(batch, pages=[64]))["notes"]
        # Many marks must trigger the normal paginated path. A partial set
        # could silently make existing notes disappear from a preview.
        for i in range(41):
            page, offset = divmod(i, 8)
            letter = runs[page]["text"][offset]
            client.call(path + "/annotations", "POST", dict(page=page, offset=offset, endOffset=offset+1,
                        quote=letter, note="批注", color="amber", tags=[]))
        crowded = dict(pages=list(range(6)), previewNotes=True)
        assert "notes" not in client.call(route, "POST", crowded)
        assert len(client.call("/me/annotations?book=" + path.split("/")[-1] + "&page=0")["items"]) >= 8
        assert member.call(route, "POST", crowded)["notes"] == []
        assert client.call(path)["revision"] == state["revision"]
        print("PASS restart, joined note endpoints, isolation, old batches, span and progress limits")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as root:
        exercise(Path(root), parser.parse_args().host)
