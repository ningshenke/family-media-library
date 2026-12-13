async page=>{
  const id=n=>page.locator("#"+n);
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async locator=>{await idle();await locator.click({timeout:4500});await idle();};
  const button=(area,name)=>area.getByRole("button",{name,exact:true});
  const search=word=>id("search").fill(word);
  const card=name=>page.locator("#books .volume").filter({has:page.getByRole("heading",{name,exact:true})});
  const volume=name=>card(name).locator(".pickTile");
  const dialog=id("pickIssues");
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:820});
  await page.reload();
  await page.locator("#name:visible,#collection:visible").first().waitFor();
  if(await id("name").isVisible() && await id("collection").isHidden()) {
    await id("name").fill("家人");
    await id("password").fill(FIXTURE_PASSWORD);
    await click(id("enter"));
  }
  await id("books").waitFor({timeout:6000});
  await idle();
  if(await id("books").locator(".emptyShelf").count()) {
    check(!await id("books").locator("button").count() && !await id("pickRow").isVisible(),"unusable empty buttons "+(await id("books").innerHTML()));
    return {emptyOK:true};
  }
  if(await id("books").locator(".startShelf").count()) {
    check(await id("arrivals").isHidden(),"repeated series");
    if (await id("lastReading").getByRole("button",{name:"开始阅读",exact:true}).count()) {
      check(!await id("lastReading").locator("progress").count(),"false reading position");
      check(await id("homeIssues").locator("[aria-current]").getAttribute("aria-label")==="第001话","covered first issue");
      return {firstOK:true};
    }
    const quick=name=>button(id("books"),name);
    await click(quick("挑选分话"));
    check(await dialog.locator('[aria-current="step"]').innerText()==="52","current issue page");
    await click(button(dialog,"第052话"));
    await page.keyboard.press("Escape");
    check(await dialog.isHidden(),"dialog escape");
    await click(quick("挑选分话"));
    check(await button(dialog,"加入书架").isDisabled(),"cancel retained draft");
    await click(button(dialog,"第050话"));
    await click(button(dialog,"上一组"));
    await dialog.locator("input").fill("第 ３ 话");
    check(await dialog.locator(".pickNumbers button").count()===1,"partial number");
    await click(button(dialog,"第003话"));
    await click(button(dialog,"加入书架"));
    check((await id("books").innerText()).includes("在架 2 / 56 话"),"picked across pages");
    await click(id("pickStart"));
    await click(id("pickAll"));
    await page.evaluate(()=>{window.confirm=message=>message.includes("阅读位置会保留");});
    await click(id("pickApply"));
    await click(quick("只收本话"));
    check((await id("books").innerText()).includes("在架 1 / 56 话"),"current issue only");
    await click(id("pickMore"));
    await click(card("云海行舟").locator(".pickSome"));
    await dialog.locator("input").fill("52");
    check(!await dialog.locator(".pickNumbers button").count(),"already on shelf");
    await dialog.locator("input").fill("50");
    await click(button(dialog,"第050话"));
    await dialog.locator("input").fill("3");
    await click(button(dialog,"第003话"));
    await click(button(dialog,"确定"));
    check(await volume("云海行舟").getAttribute("aria-pressed")==="mixed","partial group selection");
    await click(id("pickApply"));
    check(await id("pickRow").isVisible() && !errors.length,"return to shelf "+errors);
    return {issuesOK:true};
  }
  await click(id("pickMore"));
  for(const width of [320,360,390,720,820,1280]) {
    await page.setViewportSize({width,height:820});
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
      [...document.querySelectorAll("#books .volumeTools button,#pickBar button")].every(b=>
        b.getBoundingClientRect().right<=innerWidth+1)),"overflow "+width);
  }
  await page.setViewportSize({width:390,height:820});
  await card("星河").scrollIntoViewIfNeeded();
  const art=await card("星河").locator(".jacket").boundingBox();
  await page.mouse.click(art.x+26,art.y+30);
  await click(id("bookDensity"));
  await search("青鸟");
  await click(id("pickAll"));
  await search("第７话");
  await click(id("pickAll"));
  check((await id("pickSummary").innerText()).includes("已选 3 项，含其他结果 2 项"),"hidden count");
  await search("不存在的标题");
  await click(button(id("books"),"清除筛选"));
  check(await volume("云海行舟").getAttribute("aria-pressed")==="mixed","selection lost on reset");
  await page.route("**/api/v1/library/browse/shelf",r=>r.fulfill({status:503,json:{error:{message:"稍后再试"}}}),{times:1});
  await click(id("pickApply"));
  check(await id("pickBar").isVisible() && await id("pickApply").isEnabled(),"lost failed batch");
  await click(id("pickApply"));
  await click(id("pickStart"));
  await search("第 52 话");
  await click(id("pickAll"));
  await page.evaluate(()=>{window.confirm=message=>{window.removing=message;return false;};});
  await click(id("pickApply"));
  check(await id("pickApply").isEnabled() && await page.evaluate(()=>window.removing.includes("1 项")),"cancel or scope");
  await page.evaluate(()=>{window.confirm=message=>message.includes("阅读位置会保留");});
  await click(id("pickApply"));
  await click(button(id("books"),"清除筛选"));
  await click(id("pickMore"));
  check(await volume("青鸟").isDisabled(),"existing book selectable");
  await click(id("pickAll"));
  await click(id("pickClear"));
  check(await id("pickApply").isDisabled(),"clear all");
  await click(id("pickAll"));
  await page.keyboard.press("Escape");
  await idle();
  check(await id("pickRow").isVisible(),"cancel from home");
  await click(id("pickStart"));
  await click(id("pickAll"));
  await click(page.locator("#profileMenu summary"));
  await click(id("logout"));
  check(!await id("pickSummary").textContent() && !await dialog.textContent(),"logout retained private content");
  check(!errors.length,errors.join(", "));
  return {selectionOK:true};
}
