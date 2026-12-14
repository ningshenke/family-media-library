async page=>{
  const id=s=>page.locator("#"+s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click({timeout:4500});await idle();};
  const menu=id("readingMenu"),jump=id("homeIssues").getByRole("button",{name:"跳话"});
  const answers=menu.locator(".issueMatches button");
  const find=async number=>{
    await menu.locator("input").fill(number);
    await menu.locator("input").press("Enter");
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
        [...document.querySelectorAll(".seriesSave button,.jumpToIssue,#lastReading .primary")].every(b=>{
          const r=b.getBoundingClientRect();
          return (bar.width<innerWidth/2 || r.bottom<=bar.top) &&
            document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)?.closest("button")===b;
        });
    });
    check(ok,"obstructed action "+width);
  }
  await page.setViewportSize({width:390,height:844});
  await click(jump);await find("abc");
  check(!(await answers.count()) && (await menu.innerText()).includes("数字话号"),"invalid number");
  await find("71");
  check(await answers.count()===3 && (await menu.innerText()).includes("没有第 71 话"),"missing issue");
  await page.keyboard.press("Escape");
  check(await jump.evaluate(n=>n===document.activeElement),"lost focus after cancel");
  await click(jump);await find("第７２話");
  check(await answers.count()===2 && (await answers.nth(1).innerText()).includes("下篇"),"duplicate labels");
  await click(answers.nth(1));
  await page.waitForFunction(()=>document.querySelector("#pdfScroll canvas")?.width>0,null,{timeout:9000});
  await click(id("back"));await jump.waitFor();
  check((await id("homeIssues").locator("[aria-current]").innerText()).includes("72 话 · 2"),"wrong second file");
  await click(id("books").getByRole("button",{name:"只收本话"}));
  const add=id("lastReading").getByRole("button",{name:"选择入架范围"});
  await click(add);
  check(await menu.getByRole("button",{name:"本话已在架"}).isDisabled(),"current issued twice");
  await click(menu.getByRole("button",{name:"挑选分话"}));
  await id("pickIssues").locator("input").fill("72");
  check(await id("pickIssues").locator(".pickNumbers button").count()===1,"already owned cut selectable");
  // Escape first clears a populated native search field in Chromium.
  await page.keyboard.press("Escape");
  if(await id("pickIssues").isVisible()){
    check(await id("pickIssues").locator("input").inputValue()==="","search did not clear");
    await page.keyboard.press("Escape");
  }
  await id("pickIssues").waitFor({state:"hidden"});
  await click(add);await click(menu.getByRole("button",{name:"补齐整套"}));
  check(await add.count()===0,"shelf incomplete");
  await click(jump);await find("第１３６话");
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0,null,{timeout:9000});
  await click(id("back"));await jump.waitFor();
  check((await id("homeIssues").locator("[aria-current]").innerText()).includes("136 话"),"direct jump");
  return "jumpMenuOK";
}
