async page=>{
  page.setDefaultTimeout(6000);
  const id=name=>page.locator("#"+name), dialog=id("issueBrowser");
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async node=>{await idle();await node.click();await idle();};
  const open=()=>click(id("home").locator(".homePick"));
  const mode=name=>dialog.getByRole("radio",{name,exact:true});
  const start=()=>click(dialog.locator(".issueStart .primary"));
  const next=page.locator(".nearbyIssues [data-direction=next]");
  const first=page.locator("#comicSurface img").first();
  const jump=async n=>{
    await open();
    const input=dialog.getByPlaceholder("输入话号");
    await input.fill(String(n));
    await input.press("Enter");
    await idle();
  };
  if(await dialog.isVisible()){
    // The other client wrote a newer image position after the directory opened.
    await start();
    check((await id("status").textContent()).includes("另一客户端"),"stale directory did not warn");
    check(await id("reader").isHidden() && await id("strip").isHidden(),"stale choice opened reader");
    return "conflictOK";
  }
  if(await id("account").isVisible()){
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("漫读");
    await id("password").fill(FIXTURE_PASSWORD);
    await click(id("enter"));
    await open();
    check(await mode("自动").isChecked(),"unexpected initial mode");
    await page.setViewportSize({width:320,height:568});
    await page.waitForFunction(()=>{
      const focused=document.querySelector(".issueTiles [aria-current]")?.getBoundingClientRect();
      const grid=document.querySelector(".issueTiles").getBoundingClientRect();
      return focused?.top>=grid.top && focused.bottom<=grid.bottom;
    });
    check(await dialog.locator(".issueFind").evaluate(row=>row.scrollWidth===row.clientWidth &&
      [...row.querySelectorAll("input")].every(i=>i.offsetHeight>=44)),"mode controls clipped");
    await mode("单页").check();
    check(await dialog.locator(".issueStart .primary").innerText()==="单页打开","mode not reflected");
    return "staleChoiceReady";
  }
  await open();
  check(await mode("自动").isChecked(),"explicit mode leaked into reopened directory");
  await start();
  await page.waitForFunction(()=>document.querySelector("#stripPages img[data-issue='38']")?.naturalWidth>0);
  await click(id("stripBack"));
  await open();
  await mode("单页").check();
  await start();
  await first.waitFor();
  check((await id("comicIssue").innerText()).includes("038"),"wrong paged chapter");
  await click(id("back"));
  check(await next.isVisible() && (await next.getAttribute("aria-label"))==="下一话 · 39 话",
    "wrong nearby chapter");
  await click(next);
  await first.waitFor();
  check((await id("comicIssue").innerText()).includes("039"),"next did not open chapter 39");
  await click(id("back"));
  await page.setViewportSize({width:390,height:844});
  await jump(70);
  await first.waitFor();
  check(await id("comicNextIssue").isDisabled(),"skip button crossed a missing issue");
  await click(id("next"));await click(id("next"));
  check(await id("next").innerText()==="选话","no prompt at gap");
  await click(id("next"));
  check((await dialog.innerText()).includes("没有第 71 话") &&
    await dialog.locator(".issueMatches button").count()===3,"missing issue did not offer neighbors");
  await page.keyboard.press("Escape");
  check((await id("comicIssue").innerText()).includes("070"),"cancel changed the issue");
  await click(id("back"));
  check(await next.isVisible() && (await next.innerText()).includes("缺第 71 话"),
    "Nearby grid suppressed the gap warning");
  await click(next);
  check((await dialog.innerText()).includes("没有第 71 话") &&
    await dialog.locator(".issueMatches button").count()===3,"gap or duplicate silently skipped");
  await page.keyboard.press("Escape");
  await jump(73);
  await first.waitFor();
  check(await id("comicPrevIssue").isDisabled(),"previous jumped to arbitrary copy");
  await click(id("prev"));
  check(await dialog.locator(".issueMatches button").count()===2,"previous did not offer both files");
  await page.keyboard.press("Escape");
  await click(id("back"));
  check(await page.locator(".nearbyIssues [data-direction=prev][aria-haspopup=dialog]").isVisible(),
    "Nearby grid suppressed duplicate choices");
  await click(page.locator(".nearbyIssues [data-direction=prev]"));
  check(await dialog.locator(".issueMatches button").count()===2,"duplicate didn't prompt");
  await page.keyboard.press("Escape");
  await jump(136);
  await first.waitFor();
  await click(id("back"));
  check(!await next.count(),"phantom next chapter");
  return "neighborsOK";
}
