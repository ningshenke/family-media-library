async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:12000});
  const click=async loc=>{await idle();await loc.click({timeout:5000});await idle();};
  const press=s=>click(id(s));
  const card=name=>page.locator("#books > .bookDownload").filter({hasText:name});
  const find=async (field,text)=>{
    await press(field);await id("pickQuery").fill(text);
    await click(id("pickResults").locator("button").first());
  };
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  const errors=[],requests=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.on("request",r=>{if(r.url().endsWith("/offline/pages"))requests.push(r.postDataJSON());});
  let stage="catalogue";
  try{
    const origin=await page.evaluate(()=>location.origin);
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);
    await press("enter");await id("collection").waitFor();
    await page.goto(origin+"/offline/");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await press("catalog");
    await press("pickBook");
    await id("pickQuery").fill("不在书架上的星辰");
    check(await id("pickResults").locator("button").count()===0,"unmatched query");
    await id("pickQuery").fill("白鹭  晚风 长篇");
    await click(id("pickResults").getByRole("button",{name:/青山渡/}));
    await press("pickByPage");
    await id("first").fill("100");await id("last").fill("99");
    check(await id("download").isDisabled(),"invalid range accepted");
    await press("pickContinue");
    check((await id("pickSummary").innerText()).includes("163–172"),"saved chapter shortcut");
    await find("pickTo","１７６");
    check((await id("pickSummary").innerText()).includes("163–176"),"chapter end");
    for(const width of [320,390,844,1280]){
      await page.setViewportSize({width,height:740});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"layout "+width);
    }
    await press("download");
    const txt=card("青山渡");
    await txt.waitFor({timeout:8500});
    check((await txt.locator(".savedDirectory").innerText()).includes("完整 14 章"),"chapter count");
    await click(txt.locator(".savedDirectory"));
    check(await id("pickResults").locator("button").count()===14,"local rows");
    await id("pickQuery").fill("１７６");
    check((await id("pickResults").locator("button").first().innerText()).includes("第176章"),"full ordinal");
    await id("pickQuery").fill("入山");
    check(await id("pickResults").locator("button").count()===2,"matching titles");
    await press("pickClose");
    const plan=await page.evaluate(async()=>{
      const [b]=await list("books",owner);
      // Damage one page and leave its old digest in place. A refill must
      // request it again rather than claiming a valid copy to the server.
      await transaction(["pages"],"readwrite",async({pages})=>{
        const p=await read(pages.get([owner,b.id,b.gen,165]));
        await read(pages.put({...p,text:"本机内容损坏"}));
      });
      return b.plan;
    });
    check(plan.first===162 && plan.count===14,"initial range");
    stage="keep existing";
    const edit=async()=>{
      await click(txt.locator("summary"));
      await click(txt.getByRole("button",{name:"更改下载范围"}));
    };
    await click(txt.locator(".extendBook"));
    check(await id("pickKeep").isChecked() && (await id("pickHint").innerText()).includes("完整 24 章 · 新增 10 页"),
      "extension preview");
    check(await page.evaluate(async()=>!(await list("jobs",owner)).length),"extension started without confirmation");
    await press("chooseBack");
    await edit();await press("pickNext");
    check(await id("pickKeep").isChecked() && (await id("pickSummary").innerText()).includes("163–186"),
      "combined range");
    await press("pickKeep");
    await page.evaluate(()=>{window.confirm=text=>{window.refused=text;return false;};});
    await press("download");
    check(await id("pickSettings").isVisible() && await page.evaluate(()=>window.refused?.includes("替换《青山渡》")),
      "cancel replacement");
    await press("pickKeep");await press("download");
    await txt.getByText(/已下载第 163–186 页/).waitFor({timeout:10000});
    const batch=requests.find(r=>r.known?.length===24);
    check(batch && batch.known.filter(Boolean).length===13 && batch.known[3]===null,"page reuse");
    check(await page.evaluate(async()=>{
      const [b]=await list("books",owner);
      const p=await one("pages",owner,b.id,b.gen,165);
      return p.text.includes("第166章") && sha256(p.text)===p.sha256;
    }),"bad page not repaired");
    stage="long local directory";
    await edit();await press("pickWhole");await press("download");
    await txt.getByText("整本已下载 · 245 页").waitFor({timeout:16000});
    await click(txt.locator(".savedDirectory"));
    const range=id("localGroup"),items=id("pickResults").locator("button");
    check(await range.inputValue()==="160" && await items.count()===40 &&
      (await id("pickResults").locator("[aria-current]").innerText()).includes("第163章"),"resume window");
    for(const [width,height] of [[320,590],[740,320],[390,844]]){
      await page.setViewportSize({width,height});
      check(await id("pickDialog").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        document.getElementById("pickResults").clientHeight>=120),"clipped chapter window "+width);
    }
    await range.selectOption("240");
    check(await items.count()===5 && (await items.last().innerText()).includes("第245章"),"last group");
    await click(id("pickMatches").getByText("上一组"));
    check(await range.inputValue()==="200","previous group");
    await id("pickQuery").fill("第");await click(id("pickMatches").getByText("下一组"));
    check((await items.first().innerText()).includes("第41章"),"filtered paging");
    await id("pickQuery").fill("");
    check(await range.inputValue()==="160","restore current group");
    await press("pickClose");
    stage="EPUB";
    await press("catalog");await find("pickBook","港口手记");
    await press("withLayout");check(await id("pickRange").isHidden(),"publisher layout needs all pages");
    await press("withLayout");await press("pickByChapter");
    await find("pickFrom","进港");await find("pickTo","进港");
    const expected=await page.evaluate(async()=>{
      const detail=await call(route(document.getElementById("catalogBook").value));
      return detail.publicationToc.slice(1,4);
    });
    const [dock,fruit,accounts]=expected;
    const span=await id("pickSummary").innerText();
    check(span.includes((dock.page+1)+"–"+(fruit.page+1)),"last page of a long chapter "+span);
    await find("pickFrom","清点");
    check((await id("pickSummary").innerText()).includes("共 1 页") && accounts.page===fruit.page,"shared page");
    check((await id("pickHint").innerText()).includes("完整 2 章 · 不完整 1 章"),"shared-page preview");
    await press("download");
    const book=card("港口手记");
    await book.waitFor({timeout:8000});
    await page.context().setOffline(true);
    await page.reload();await book.waitFor({timeout:9000});
    stage="offline directory";
    for(const width of [320,390,844,1280]){
      await page.setViewportSize({width,height:740});
      check(await book.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
        [...el.querySelectorAll(".savedDirectory, .extendBook")].every(b=>b.offsetHeight>=40 && b.scrollWidth<=b.clientWidth+1)),
        "offline controls "+width);
    }
    await click(book.locator(".extendBook"));
    check((await id("message").innerText()).includes("仍可离线阅读") && !await id("choose").isVisible(),
      "offline download should leave the shelf usable");
    await click(book.locator(".savedDirectory"));
    const rows=id("pickResults").locator("button");
    check(await rows.count()===3 && (await rows.nth(0).innerText()).includes("仅末段") &&
      (await rows.nth(1).innerText()).includes("完整") && (await rows.nth(2).innerText()).includes("完整"),
      "wrong chapter availability");
    await page.keyboard.press("Escape");await id("pickDialog").waitFor({state:"hidden"});
    check(await page.evaluate(async()=>!(await list("positions",owner)).some(p=>p.dirty)),
      "browsing changed position");
    await click(book.locator(".downloadArt"));
    stage="offline anchor";
    const actual=await page.evaluate(()=>[activePage.number,offlineOffset,activePage.text.includes("𠮷打开果篮")]);
    check(actual[0]===fruit.page && actual[1]===fruit.offset && actual[2],"anchor "+actual.join());
    await press("openChapters");await press("leaveBook");
    stage="offline local jumps";
    for(const [index,offset] of [[2,accounts.offset],[0,0],[1,fruit.offset]]){
      await click(book.locator(".savedDirectory"));await click(rows.nth(index));
      const at=await page.evaluate(()=>[activePage.number,offlineOffset]);
      check(at[0]===fruit.page && at[1]===offset,"wrong offline landing "+at.join());
      await press("openChapters");await press("leaveBook");
    }
    stage="another tab changes the position";
    await click(book.locator(".savedDirectory"));
    const other=await page.context().newPage();
    try{
      await other.goto(origin+"/offline/");
      await other.locator("#books .bookDownload").filter({hasText:"港口手记"}).locator(".savedDirectory").click({timeout:7000});
      await other.locator("#pickResults button").nth(2).click();
      await other.waitForFunction(offset=>activePage && offlineOffset===offset,accounts.offset,{timeout:6500});
    }finally{await other.close();}
    await click(rows.nth(0));
    check(await id("reader").isHidden() && (await id("message").innerText()).includes("重新选章"),
      "stale chapter menu overwrote another tab");
    await click(book.locator(".downloadArt"));
    check((await page.evaluate(()=>offlineOffset))===accounts.offset,"newer position lost");
    await press("openChapters");await press("leaveBook");
    await click(book.locator(".savedDirectory"));await click(rows.nth(1));
    await press("openChapters");await press("leaveBook");
    await page.context().setOffline(false);
    await id("localFlags").waitFor({state:"hidden",timeout:18000});
    await press("catalog");await press("pickBook");await id("pickQuery").fill("白鹭");
    await press("pickClose");await press("chooseBack");await press("signOut");
    check(!await id("pickQuery").inputValue() && !(await id("choose").textContent()).includes("白鹭") &&
      !await id("pickResults").textContent() && !await id("pickTitle").textContent(),
      "account data retained");
    check(!errors.length,errors.join(", "));
    return "pickerOK";
  }catch(e){
    const msg=await id("message").textContent({timeout:1000}).catch(()=>"");
    throw Error(stage+" "+msg+" "+errors.join(", ").slice(0,128)+" "+e.message.slice(0,380));
  }finally{await page.context().setOffline(false);}
}
