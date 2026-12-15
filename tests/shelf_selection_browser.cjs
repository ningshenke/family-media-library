async page=>{
  const id=n=>page.locator("#"+n);
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async locator=>{await idle();await locator.click({timeout:4500});await idle();};
  const button=(area,name)=>area.getByRole("button",{name,exact:true});
  const search=word=>id("search").fill(word);
  const pickMore=async()=>{
    await click(id("bookActions").locator("summary"));
    await click(id("pickMore"));
  };
  const remove=async()=>{
    check(!await id("pickStart").isVisible(),"Removal exposed on the home page");
    await click(id("bookActions").locator("summary"));
    await click(button(id("bookActions"),"批量移出"));
  };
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
  await page.locator("#books:visible,#homeIssues:visible").first().waitFor({timeout:6000});
  await idle();
  if(await id("books").locator(".emptyShelf").count()) {
    check((await id("books").locator("button").allInnerTexts()).join()==="影视,音乐,有声书" &&
      !await id("pickRow").isVisible() && !await id("bookUploadEntry").isVisible(),
      "empty library should expose media routes only");
    return {emptyOK:true};
  }
  if(await page.locator(".homeDownload").count()) {
    check(await id("arrivals").isHidden(),"repeated series");
    if (await id("lastReading").getByRole("button",{name:"开始阅读",exact:true}).count()) {
      check(!await id("lastReading").locator("progress").count(),"false reading position");
      check(await id("homeIssues").locator("[aria-current]").getAttribute("aria-label")==="第001话","covered first issue");
      return {firstOK:true};
    }
    const quick=async name=>{
      await click(button(id("lastReading"),"加入书架"));
      await click(button(id("readingMenu"),name));
    };
    await quick("挑选分话");
    check(await dialog.locator('[aria-current="step"]').innerText()==="52","current issue page");
    await click(button(dialog,"第052话"));
    await page.keyboard.press("Escape");
    check(await dialog.isHidden(),"dialog escape");
    await quick("挑选分话");
    check(await button(dialog,"加入书架").isDisabled(),"cancel retained draft");
    await click(button(dialog,"第050话"));
    await click(button(dialog,"上一组"));
    await dialog.locator("input").fill("第 ３ 话");
    check(await dialog.locator(".pickNumbers button").count()===1,"partial number");
    await click(button(dialog,"第003话"));
    await click(button(dialog,"加入书架"));
    check((await id("books").innerText()).includes("在架 2 / 56 话"),"picked across pages");
    await remove();
    await click(id("pickAll"));
    await page.evaluate(()=>{window.confirm=message=>message.includes("阅读位置会保留");});
    await click(id("pickApply"));
    await quick("只收本话");
    check((await id("books").innerText()).includes("在架 1 / 56 话"),"current issue only");
    await pickMore();
    const quickGrid=page.locator("#books .quickGrid");
    const range=page.locator("#books .quickHeading select");
    check(await range.inputValue()==="49–56 话","incorrect initial issue range");
    check(await quickGrid.locator("[aria-current]").isDisabled(),"already shelved issue selectable");
    await click(button(quickGrid,"第051话"));
    await range.selectOption({index:0});
    await click(button(quickGrid,"第006话"));
    await click(id("pickReview"));
    check(await id("chosenBooks").locator("label").count()===2,"range changed selection");
    await click(button(id("chosenBooks"),"取消"));
    await click(page.locator(".quickHeading").getByRole("button",{name:"上次",exact:true}));
    check(await button(quickGrid,"第051话").getAttribute("aria-pressed")==="true","lost issue after locating");
    await click(id("pickClear"));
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
    check(await id("bookActions").isVisible() && !errors.length,"return to shelf "+errors);
    await click(id("bookActions").locator("summary"));
    check(await id("pickMore").isVisible(),"missing picker after returning to shelf");
    return {issuesOK:true};
  }
  const view=name=>page.locator('#navigation [data-view="'+name+'"]');
  const review=id("chosenBooks");
  await click(view("library"));
  check(await id("search").isVisible() && await id("familyQuery").isHidden(),"two searches");
  const coverTop=await id("books").evaluate(node=>node.getBoundingClientRect().top);
  check(coverTop<=200,"first cover at "+coverTop);
  await click(id("findFamily"));
  check(await id("search").isHidden() && await id("familyQuery").isVisible(),"family search missing");
  await page.keyboard.press("Escape");
  check(await id("search").isVisible(),"local search not restored");
  await search("第７话");
  const entry=page.locator(".quickGrid button");
  check(await entry.count()===1 && await entry.getAttribute("aria-label")==="第007话","filtered directory leaked");
  await click(entry);
  await id("comicSurface").locator("img").waitFor({timeout:5500});
  check((await id("readBook").innerText()).includes("第007话"),"incorrect issue opened");
  await click(id("back"));
  await search("青鸟");
  await click(id("findFamily"));
  await id("familyGroups").getByRole("button",{name:"青鸟",exact:true}).waitFor({timeout:6000});
  check(await id("familyQuery").inputValue()==="青鸟","family query lost");
  await click(id("backFamilySearch"));
  check(await id("search").inputValue()==="青鸟" && await page.locator("#books .volume").count()===1,"local filter lost");
  await search("");
  await id("libraryOrder").selectOption("added");
  check(!(await page.locator("#books .volume").first().innerText()).includes("云海行舟"),"wrong arrival order");
  await id("libraryOrder").selectOption("title");
  await click(id("bookActions").locator("summary"));
  check(await id("batchBooksOpen").isHidden(),"batch edit exposed to member");
  await click(id("folderToggle"));
  check(await id("familyQuery").isVisible() && await id("search").isHidden(),"folder search");
  await click(id("folderToggle"));
  await page.setViewportSize({width:320,height:620});
  await page.evaluate(()=>document.documentElement.style.fontSize="22px");
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.querySelectorAll("#books .volumeMenu")].every(b=>b.getBoundingClientRect().right<=innerWidth)),
    "large title or menu overflow");
  await page.evaluate(()=>document.documentElement.style.removeProperty("font-size"));
  await click(view("shelf"));
  await pickMore();
  check(await id("findFamily").isHidden() && await id("familyQuery").isHidden(),"selection lost on global action");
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
  const summary=await id("pickSummary").innerText();
  check(summary.includes("已选 3 项") && summary.includes("含其他结果 2 项"),"hidden count");
  await click(id("pickReview"));
  check(await review.locator("label").count()===3 && await review.locator(".elsewhere").count()===2,"review across queries");
  await click(button(review,"其他结果"));
  check(await review.locator("label").count()===2,"review other results");
  await click(button(review,"取消勾选"));
  check((await review.innerText()).includes("保留 1 / 3 项"),"draft total");
  await page.keyboard.press("Escape");
  check((await id("pickSummary").innerText()).includes("已选 3 项"),"cancel should preserve draft");
  await click(id("pickReview"));
  const find=review.getByRole("searchbox");
  await find.fill("第 ７ 话");
  check(await review.locator("label").count()===1 && (await review.innerText()).includes("第007话"),"exact issue label");
  await find.fill("青鸟");
  await click(review.locator("label").first());
  await click(button(review,"确定"));
  check((await id("pickSummary").innerText()).includes("已选 2 项"),"did not change selection");
  await search("青鸟");
  check(await volume("青鸟").getAttribute("aria-pressed")==="false","unchecked selection still present");
  await click(volume("青鸟"));
  await search("不存在的标题");
  await click(button(id("books"),"清除关键词"));
  check(await volume("云海行舟").getAttribute("aria-pressed")==="mixed","selection lost on reset");
  await page.route("**/api/v1/library/browse/shelf",r=>r.fulfill({status:503,json:{error:{message:"稍后再试"}}}),{times:1});
  await click(id("pickApply"));
  check(await id("pickBar").isVisible() && await id("pickApply").isEnabled(),"lost failed batch");
  await click(id("pickApply"));
  await remove();
  await search("第 52 话");
  await click(id("pickAll"));
  await click(id("pickReview"));
  check((await review.innerText()).includes("第052话"),"wrong issue for removal");
  await click(button(review,"取消"));
  await page.evaluate(()=>{window.confirm=message=>{window.removing=message;return false;};});
  await click(id("pickApply"));
  check(await id("pickApply").isEnabled() && await page.evaluate(()=>window.removing.includes("1 项")),"cancel or scope");
  await page.evaluate(()=>{window.confirm=message=>message.includes("阅读位置会保留");});
  await click(id("pickApply"));
  await click(button(id("books"),"清除关键词"));
  await pickMore();
  check(await volume("青鸟").isDisabled(),"existing book selectable");
  await click(id("pickAll"));
  await click(id("pickClear"));
  check(await id("pickApply").isDisabled(),"clear all");
  await click(id("pickAll"));
  await page.keyboard.press("Escape");
  await idle();
  check(await id("bookActions").isVisible() && await id("pickBar").isHidden(),"cancel from home");
  await remove();
  await click(id("pickAll"));
  await click(page.locator("#profileMenu summary"));
  await click(id("memberSecurity"));await click(id("logout"));
  check(!await id("pickSummary").textContent() && !await dialog.textContent() && !await review.textContent(),"logout retained private content");
  check(!errors.length,errors.join(", "));
  return {selectionOK:true};
}
