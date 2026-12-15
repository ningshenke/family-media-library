async page=>{
  const id=n=>page.locator("#"+n), check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async locator=>{await idle();await locator.click({timeout:5500});await idle();};
  const button=(parent,name)=>parent.getByRole("button",{name,exact:true});
  const panel=id("bookPanel"), directory=id("issueBrowser");
  const cards=page.locator("#books .volume");
  const work=title=>cards.filter({has:page.getByRole("heading",{name:title,exact:true})});
  const open=title=>click(button(id("books"),title+"的更多操作"));
  const filter=kind=>click(page.locator('#libraryKinds [data-kind="'+kind+'"]'));
  const group="云海行舟";
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let stage="shelf";
  try {
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await click(id("enter"));
    check(await id("shelfCount").innerText()==="2 部" && !await work(group).count(),
      "the continue card should not appear twice on the home page");
    const location=id("lastReading").locator(".currentIssue");
    check(await id("seriesPageCount").isHidden() && await location.getAttribute("aria-expanded")==="false","extra position details");
    await click(location);
    check((await id("seriesPageCount").innerText()).includes("全套第 13 / 119 页"),"position or cover");
    await click(location);
    await click(id("jumpShelf"));
    check(await cards.count()===2 && await page.locator("#books .seriesVolume").count()===1,"wrong grouping");
    check(await work(group).locator(".jacket").count()===1,"shelf cover missing or duplicated");
    await click(page.locator('#shelfFilter [data-status="finished"]'));
    await id("search").fill("云海");
    await click(work(group).locator(".issuePicker"));
    const tiles=directory.locator(".issueTiles button");
    check(await tiles.count()===1 && await tiles.first().getAttribute("data-number")==="4","filter leaked");
    await click(button(directory,"查看全套"));
    check(await tiles.count()===24,"lost full set");
    await click(button(directory,"关闭选话"));
    stage="library";
    await id("search").fill("");
    await click(id("sharedBooks"));
    check(await cards.count()===11 && await id("search").inputValue()==="","book count");
    await id("libraryOrder").selectOption("read");
    check((await cards.first().innerText()).includes(group),"last read order");
    check(Math.abs(await work(group).locator("progress").evaluate(p=>p.value)-12.375/119)<1e-6,"image offset lost");
    for(const width of [320,376,390,720,820,1280]){
      await page.setViewportSize({width,height:844});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll("#books .volume")].every(el=>
          el.getBoundingClientRect().right<=innerWidth+1 && el.querySelector(".volumeMenu").getBoundingClientRect().right<=innerWidth+1)),
        "overflow at "+width);
    }
    await page.setViewportSize({width:390,height:844});
    await filter("text");check(await cards.count()===6,"text");
    await filter("pdf");check(await cards.count()===1,"pdf");
    await filter("comic");check(await cards.count()===4,"comics");
    await open("远山");
    check((await id("bookOverview").innerText()).includes("2 话 · 6 页"),"incomplete series");
    await click(button(panel,"分话首图"));
    check((await id("bookOverview").innerText()).includes("图片目录 · 2 页"),"preview lost");
    await click(id("closeBookPanel"));
    await id("search").fill("第 ３８ 话");
    await click(work(group).locator(".jacket"));
    check(await tiles.count()===1 && await tiles.first().getAttribute("data-number")==="38","number lookup");
    await click(button(directory,"关闭选话"));await id("search").fill("");
    await click(id("bookDensity"));
    await click(id("bookActions").locator("summary"));
    await click(id("folderToggle"));check(await id("libraryKinds").isHidden(),"overlapping controls");
    await click(id("folderToggle"));check(await id("libraryKinds").isVisible(),"missing controls");
    stage="manage";
    await open(group);
    check(await panel.locator("a").getAttribute("href").then(h=>h.startsWith("/offline/?series=1&book=")),"download");
    await click(panel.locator(".loadVolumes"));
    check(await panel.locator(".volumeRow").count()===41,"paging");
    await panel.locator(".volumeFilters select").selectOption("outside");
    check(await panel.locator(".volumeRow").count()===38,"membership");
    await click(button(panel,"整套入架"));
    await open(group);
    await panel.locator(".volumeFilters input").fill("７");
    check(await panel.locator(".volumeRow").count()===1,"exact chapter");
    await click(panel.locator("summary"));
    await panel.locator(".markControl select").waitFor({timeout:3000});
    await page.evaluate(()=>{window.confirm=()=>false;});
    await click(button(panel,"结果移出"));check(await panel.isVisible(),"cancel");
    await page.evaluate(()=>{window.confirm=message=>message.includes("1 项");});
    await click(button(panel,"结果移出"));
    await open(group);
    await panel.locator(".volumeFilters select").selectOption("outside");
    check(await panel.locator(".volumeRow").count()===1 && (await panel.innerText()).includes("第007话"),"removed wrong issues");
    await click(id("closeBookPanel"));
    stage="novel";
    await filter("text");await open("青鸟");await click(button(panel,"加入书架"));
    check(await work("青鸟").locator(".onMyShelf").count()===1,"missing shelf marker");
    await open("青鸟");await panel.locator(".markControl select").selectOption("want");await idle();
    await open("青鸟");check(await panel.locator(".markControl select").inputValue()==="want","mark lost");
    await click(button(panel,"移出书架"));
    stage="directory";
    await filter("comic");await open("双城游记");
    await click(panel.locator(".volumeJump").nth(1));
    await id("comicSurface").locator("img").waitFor({timeout:5000});
    await click(id("back"));
    await page.reload();await click(page.locator('#navigation [data-view="library"]'));
    check(await page.locator("#books.compactShelf").count()===1,"view reset");
    await click(page.locator("#profileMenu summary"));await click(id("memberSecurity"));await click(id("logout"));
    check(!await id("bookDetails").textContent() && !await cards.count(),"stale after logout");
    check(!errors.length,errors.join(" / "));
    return {shelvesOK:true};
  } catch(e) {
    throw Error(stage+" "+e.message+" "+errors.join(" / ")+" "+(await page.locator("body").innerText()).slice(0,460));
  }
}
