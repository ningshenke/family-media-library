"""Run a pre-management download, then upgrade in place on an isolated origin."""
import argparse
from contextlib import ExitStack
from pathlib import Path
import secrets
import tempfile
from urllib.parse import urlsplit

from browser_session import browser_session
from notebook import Client
from windows_comic_upgrade import windows_host


BEFORE = """async page=>{
  await page.locator("#name").fill("sample");
  await page.locator("#password").fill(FIXTURE_PASSWORD);
  await page.locator("#enter").click();
  await page.locator("#collection").waitFor();
  if(await page.locator("#moreViews").isVisible())await page.locator("#moreViews").click();
  await page.locator("#openOrganizer").click();await page.locator(".orgPick").first().click();
  await page.locator("#orgBatch .orgDownload").click();
  await page.locator("#groupDownload[open]").waitFor();
  await page.route("**/api/v1/books/*",r=>r.fulfill({status:404,json:{}}));
  await page.getByRole("button",{name:"开始下载"}).click();
  await page.getByRole("button",{name:"重试未完成项"}).waitFor();
  if(await page.getByRole("button",{name:"管理本批"}).count())throw Error("expected 0.255.65");
  if(!await page.evaluate(async()=>{
    const old=await groupDownloads.current(owner);
    return old.failed===1 && !old.items[0].issue;
  }))throw Error("missing old task");
  return "beforeOK"
}"""

AFTER = """async page=>{
  await page.unrouteAll();
  await page.goto(new URL(page.url()).origin+"/offline/");
  // The old document must stay usable during installation. Reload only when
  // the new worker controls this tab and serves the new program.
  const ready=await page.evaluate(async()=>{
    const reg=await navigator.serviceWorker.getRegistration("/");
    await reg.update();
    for(let i=0;i<100;i++){
      if(!reg.installing && !reg.waiting && reg.active?.state==="activated" &&
         reg.active===navigator.serviceWorker.controller &&
         (await (await fetch("/offline/group-downloads.js")).text()).includes("管理本批"))return true;
      await new Promise(r=>setTimeout(r,120));
    }
    return false;
  });
  if(!ready)throw Error("offline assets did not update");
  await page.reload();
  await page.getByRole("button",{name:"管理本批"}).click({timeout:9000});
  await page.locator(".batchPending article").filter({hasText:"春天"}).waitFor({timeout:8000});
  await page.getByRole("button",{name:"重试此项"}).click();
  await page.waitForFunction(()=>document.getElementById("message")?.innerText.includes("分组下载完成"));
  if(!await page.evaluate(async()=>!(await groupDownloads.current(owner)) &&
      (await list("books",owner)).some(b=>b.title==="春天")))throw Error("failed migration");
  return "afterOK"
}"""


def exercise(root, args):
    with ExitStack() as old:
        guest, code = old.enter_context(windows_host(root, args.old_host, setup=True))
        port = urlsplit(guest.base).port
        login = dict(name="sample", password=secrets.token_hex(14))
        admin = Client(guest.base, guest.call("/auth/setup", "POST", dict(login, code=code))["token"])
        (root / "books/春天.txt").write_text("第一章 远行\n"+"风和日丽。\n"*80, "utf8")
        admin.call("/books/scan", "POST")
        with browser_session(guest.base, root, login["password"]) as run:
            script = root / "trial.cjs"
            script.write_text(BEFORE, "utf8")
            assert "beforeOK" in run(script).split("### Ran Playwright code")[0]
            old.close()
            with windows_host(root, args.host, port=port):
                script.write_text(AFTER, "utf8")
                assert "afterOK" in run(script).split("### Ran Playwright code")[0]
                print("PASS 0.255.65 cached entry, incomplete batch and login, title refresh and single retry")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", type=Path, required=True)
    parser.add_argument("--old-host", type=Path, required=True)
    with tempfile.TemporaryDirectory() as temp:
        exercise(Path(temp), parser.parse_args())
