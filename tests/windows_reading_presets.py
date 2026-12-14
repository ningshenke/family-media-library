"""Two independent readers, an offline edit and a database round trip."""
import argparse
from contextlib import closing
import json
from pathlib import Path
import secrets
import shutil
import sqlite3
import tempfile

from windows_text_reading import Client, browser_session, prepare, windows_host
from rollback_to_0_167 import rollback

ENDPOINT = "/me/reading-presets"


def check_api(guest, admin, other):
    guest.call(ENDPOINT, status=401)
    owner = admin.call(ENDPOINT)["owner"]
    theirs = other.call(ENDPOINT)["owner"]
    assert owner != theirs
    layout = dict(paper="green", size=24, face="serif", leading=1.85,
                  tracking=0, gap=0.8, indent=0, inset=7)
    change = dict(owner=theirs, slot="day", revision="", layout=layout)
    admin.call(ENDPOINT, "PUT", change, 409)
    for bad in (dict(size=35), dict(gap=-1), dict(face="url(example)"), dict(paper="other")):
        other.call(ENDPOINT, "PUT", dict(change, layout=dict(layout, **bad)), 400)
    other.call(ENDPOINT, "PUT", dict(change, slot="extra"), 400)
    other.call(ENDPOINT, "PUT", dict(change, layout=dict(layout, script="")), 422)
    other.call(ENDPOINT, "PUT", dict(change, owner="x" * 3000), 413)
    assert other.call(ENDPOINT)["items"] == []
    saved = other.call(ENDPOINT, "PUT", change)
    assert other.call(ENDPOINT, "PUT", change) == saved
    other.call(ENDPOINT, "PUT", dict(change, layout=dict(layout, size=25)), 409)
    assert other.call(ENDPOINT) == saved and admin.call(ENDPOINT)["items"] == []
    print("PASS personal slots, body limits, allowed values, stale writes and retry", flush=True)


def test(root, args):
    login = dict(name="馆员", password=secrets.token_hex(15))
    second = dict(login, name="读者")
    with windows_host(root, args.old_host, setup=True) as (guest, code):
        client, path = prepare(guest, code, login)
        client.call("/users", "POST", second)
        other = Client(guest.base, guest.call("/auth/login", "POST", second)["token"])
        other.call(path + "/shelf", "PUT", dict(on=True), 204)
    with windows_host(root, args.host) as (guest, _):
        other.base = client.base = guest.base
        check_api(guest, client, other)
        driver = Path(__file__).with_name("reading_presets_browser.cjs").read_text("utf8")

        def step(run, phase):
            scenario = root / "step.cjs"
            scenario.write_text(driver.replace("FIXTURE_PHASE", json.dumps(phase)), "utf8")
            result = run(scenario).split("### Ran Playwright code")[0]
            assert "presetOK" in result
            print("PASS", phase, flush=True)

        def layout():
            night, = client.call(ENDPOINT)["items"]
            assert night["slot"] == "night"
            return night["layout"]

        tablet = root / "tablet"
        tablet.mkdir()
        with browser_session(guest.base, root, login["password"]) as a, \
                browser_session(guest.base, tablet, login["password"]) as b:
            step(a, "save")
            assert layout()["size"] == 21 and layout()["indent"] == 2
            step(b, "receive")
            step(a, "offline")
            assert layout()["size"] == 21
            step(b, "edit")
            assert layout()["size"] == 20
            step(a, "chooseLocal")
            assert layout()["size"] == 22
            step(a, "again")
            step(b, "editAgain")
            assert layout()["size"] == 23
            step(a, "chooseServer")
            assert layout()["size"] == 23
            step(b, "switch")
        before = client.call(ENDPOINT)
        assert other.call(ENDPOINT)["items"][0]["layout"]["size"] == 24
    copy = root / "restored"
    copy.mkdir()
    db_path = rollback(root / "data" / "reader.sqlite3", copy / "data")
    shutil.copytree(root / "books", copy / "books")
    with windows_host(copy, args.old_host) as (guest, _):
        client.base = guest.base
        assert "灯影" in client.call(path + "/pages/0")["text"]
    with windows_host(copy, args.host) as (guest, _):
        client.base = guest.base
        assert client.call(ENDPOINT) == before
    with closing(sqlite3.connect(db_path)) as con:
        assert con.execute("PRAGMA user_version").fetchone() == (66,)
        assert con.execute("PRAGMA integrity_check").fetchall() == [("ok",)]
        assert con.execute("PRAGMA foreign_key_check").fetchone() is None
    print("PASS 64 -> 66, copy to 64, read and restore to 66 with layouts intact")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, type=Path)
    parser.add_argument("--old-host", required=True, type=Path)
    with tempfile.TemporaryDirectory() as tmp:
        test(Path(tmp), parser.parse_args())
