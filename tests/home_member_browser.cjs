async page=>{
  const id=name=>page.locator("#"+name);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:360,height:800});
  // The other account must still be able to browse books when the new feed fails.
  await page.route("**/api/v1/home/arrivals",r=>r.fulfill({status:503,json:{error:{message:"暂时无法获取"}}}),{times:1});
  await id("name").fill("家人");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  const arrivals=id("arrivals");
  const retry=arrivals.getByRole("button",{name:/重试/});
  await retry.waitFor();
  if(await id("lastReading").isVisible() || await id("watchShelf").isVisible() ||
     !await arrivals.locator(".jacket").count())throw Error("Personal state crossed accounts or a feed failure hid books");
  await retry.click();
  await idle();
  if(await arrivals.locator('[data-kind="videos"]').count())throw Error("Missing film still on home page");
  for(const [kind,work,title] of [["music","港湾","潮声"],["audioBooks","山居笔记","第一章"]]){
    await arrivals.locator('.arrivalKinds [data-kind="'+kind+'"]').click();
    await arrivals.getByRole("button",{name:"播放《"+work+"》",exact:true}).click();
    await idle();
    await page.waitForFunction(name=>{
      const a=document.querySelector("#audioSurface audio");
      return a && !a.paused && a.currentTime>0 && a.getAttribute("aria-label")===name;
    },title,{timeout:7500});
    await id("audioClose").click();
    await idle();
  }
  await id("profileMenu").locator("summary").click();
  await id("memberSecurity").click();await id("logout").click();
  await id("enter").waitFor();
  if(await id("home").locator("button,img").count() || errors.length)throw Error("Session cleanup "+errors);
  return {memberHome:true};
}
