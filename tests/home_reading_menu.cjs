async page=>{
  const id=s=>page.locator("#"+s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click({timeout:4500});await idle();};
  const menu=id("issueBrowser"),jump=id("homeIssues").locator(".homePick");
  const answers=menu.locator(".issueMatches button");
  const find=async number=>{
    await menu.getByPlaceholder("输入话号").fill(number);
    await menu.getByPlaceholder("输入话号").press("Enter");
    await idle();
  };
  await page.setViewportSize({width:320,height:568});
  await id("name").fill("读者");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
  await jump.waitFor({timeout:6800});
  for(const [width,height] of [[320,568],[390,844],[1280,800]]){
    await page.setViewportSize({width,height});
    const ok=await page.evaluate(()=>{
      const bar=document.querySelector("#rail").getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll(".homeAdd,.homePick,#lastReading .primary,#lastReading .readingAlternate")].filter(b=>b.getClientRects().length).every(b=>{
          const r=b.getBoundingClientRect();
          return (bar.width<innerWidth/2 || r.bottom<=bar.top) &&
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===b;
        });
    });
    check(ok,"obstructed action "+width);
    check(await jump.isVisible()===(width<=720) && await id("homeIssues").isVisible(),"responsive directory");
    await click(width<=720?jump:id("homeIssues").locator(".issuePicker"));
    check(await menu.getByPlaceholder(width<=720?"输入话号":"输入话数").isVisible() && await menu.locator(".issueTiles [data-number]").count()===24,"full directory");
    check(await id("homeIssues").locator(".homeJump input").isVisible(),"inline issue jump missing");
    await page.keyboard.press("Escape");
  }
  await page.setViewportSize({width:390,height:844});
  await click(jump);await find("abc");
  check(!(await answers.count()) && (await menu.innerText()).includes("数字话号"),"invalid number");
  await find("71");
  check(await answers.count()===3 && (await menu.innerText()).includes("没有第 71 话"),"missing issue");
  await page.keyboard.press("Escape");
  check(await jump.evaluate(n=>n===document.activeElement),"lost focus after cancel");
  const direct=id("homeIssues").locator(".homeJump input");
  await direct.fill("71");await direct.press("Enter");
  check(await answers.count()===3 && (await menu.innerText()).includes("没有第 71 话"),"direct gap");
  await page.keyboard.press("Escape");
  check(await direct.evaluate(n=>n===document.activeElement),"lost input focus after gap");
  await direct.fill("第７２話");await direct.press("Enter");
  check(await answers.count()===2 && (await answers.nth(1).innerText()).includes("下篇"),"duplicate labels");
  await click(answers.nth(1));
  await page.waitForFunction(()=>document.querySelector("#pdfScroll canvas")?.width>0,null,{timeout:9000});
  await click(id("back"));await jump.waitFor();
  await click(jump);
  check(await menu.locator(".issueTiles [aria-current]").getAttribute("data-index")==="72","wrong second file");
  await page.keyboard.press("Escape");
  await click(id("lastReading").getByRole("button",{name:"加入书架"}));
  await click(id("readingMenu").getByRole("button",{name:"只收本话"}));
  const add=id("lastReading").getByRole("button",{name:"选择入架范围"});
  await click(add);
  check(await id("readingMenu").getByRole("button",{name:"本话已在架"}).isDisabled(),"current issued twice");
  await click(id("readingMenu").getByRole("button",{name:"挑选分话"}));
  await id("pickIssues").locator("input").fill("72");
  check(await id("pickIssues").locator(".pickNumbers button").count()===1,"already owned cut selectable");
  // Escape first clears a populated native search field in Chromium.
  await page.keyboard.press("Escape");
  if(await id("pickIssues").isVisible()){
    check(await id("pickIssues").locator("input").inputValue()==="","search did not clear");
    await page.keyboard.press("Escape");
  }
  await id("pickIssues").waitFor({state:"hidden"});
  await click(add);await click(id("readingMenu").getByRole("button",{name:"补齐整套"}));
  check(await add.count()===0,"shelf incomplete");
  await direct.fill("第１３６话");await direct.press("Enter");
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0,null,{timeout:9000});
  await click(id("back"));await jump.waitFor();
  check((await id("lastReading").locator(".currentIssue").innerText()).includes("第 136 话") &&
    await id("homeIssues").locator("[aria-current]").getAttribute("aria-label")==="第136话","direct jump");
  return "jumpMenuOK";
}
