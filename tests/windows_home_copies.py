"""Exercise home page lookup, real device-local availability and batch handoff."""
import argparse
from pathlib import Path
import secrets
import tempfile

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host
from windows_offline_series import prepare


def exercise(root, host):
    prepare(root, count=136, with_directory=True)
    login = dict(name="馆员", password=secrets.token_hex(14))
    with windows_host(root, host, setup=True) as (guest, code):
        client = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        client.call("/users", "POST", dict(login, name="新成员"))
        assert not client.call("/books/scan", "POST", timeout=80)["failed"]
        group, = client.call("/comic-series")
        issues = {c["number"]: "/books/"+c["book"] for c in group["chapters"]}
        second = Client(guest.base, guest.call("/auth/login", "POST", dict(login, name="新成员"))["token"])
        for person in (client, second):
            person.call(issues[46]+"/progress", "PUT", dict(page=1, revision=0, imageY=3250))
        with browser_session(guest.base, root, login["password"]) as run:
            result = run(Path(__file__).with_name("home_copies_browser.cjs"))
            summary = result.split("### Ran Playwright code")[0]
            print(summary, flush=True)
            assert "copiesOK" in summary
        for person in (client, second):
            current = person.call(issues[46])
            assert current["revision"] == 1 and current["page"] == 1 and current["imageY"] == 3250
            assert all(person.call(issues[n])["revision"] == 0 for n in range(47, 56))
        assert client.call(issues[136])["revision"] == 0
        assert second.call(issues[136])["revision"] > 0
        print("PASS jump, cross-range selection, holes, stale link, original positions and account isolation")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args().host)
