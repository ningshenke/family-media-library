async page=>{
  const id=s=>page.locator("#"+s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:9000});
  const click=async l=>{await idle();await l.click({timeout:4500});await idle();};
  const press=s=>click(id(s));
  const tab=name=>id("familyKinds").getByRole("button",{name,exact:true});
  const results=id("familyGroups");
  const hit=name=>results.getByRole("button",{name,exact:true});
  const query=id("familyQuery"),local=id("search");
  const find=async term=>{
    await idle();await query.fill(term);await query.press("Enter");await idle();
  };
  const visible=async l=>l.waitFor({timeout:6000});
  const pdf=()=>page.waitForFunction(()=>{
    const c=document.querySelector("#pdfScroll canvas");
    return c?.offsetWidth && c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data[3]===255;
  },null,{timeout:9000});
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  let stage="shelf";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await query.fill("云海行舟 第２話");await press("findOnShelf");
    check(await id("books").locator(".volume").count()===1,"title + issue on shelf");
    await press("closeShelfSearch");
    await query.fill("山");await press("findOnShelf");
    check(await local.inputValue()==="山" && await query.isHidden(),"shelf lost query");
    await click(id("books").getByRole("button",{name:"搜全库",exact:true}));
    stage="mixed";
    await visible(tab("有声书"));
    check(await query.inputValue()==="山" && await local.isHidden(),"family lost query");
    const books=results.locator('[data-kind="books"] li:visible');
    check(await books.count()===3 && await hit("山河纪行").isVisible() && await hit("山雀").isVisible(),"missing preview");
    for(const [width,height] of [[320,568],[390,844],[844,390],[1210,810]]){
      await page.setViewportSize({width,height});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
        [...document.querySelectorAll("#familyKinds button,#searchScope button")].every(b=>b.scrollWidth<=b.clientWidth+1)),
        "overflow at "+width);
    }
    await page.setViewportSize({width:390,height:844});
    await click(tab("书籍"));
    check(await books.count()===12 && !await hit("山雀").count(),"category preview");
    await click(hit("更多书籍结果"));
    await visible(hit("山间随笔 17"));
    check(await books.count()===18,"pagination");
    await click(hit("山间随笔 17"));
    check((await id("text").innerText()).includes("山间小径 17"),"wrong text");
    await press("back");
    const last=hit("山间随笔 17");
    check(await last.evaluate(b=>b===document.activeElement && b.getBoundingClientRect().bottom<innerHeight-65) &&
      await tab("书籍").getAttribute("aria-pressed")==="true","lost result position");
    stage="media";
    await click(tab("影视"));await click(hit("山河纪行"));
    await page.waitForFunction(()=>document.querySelector("#movie")?.videoWidth>0,null,{timeout:8500});
    await press("backVideo");
    check(await tab("影视").getAttribute("aria-pressed")==="true","movie back");
    await click(tab("音乐"));await click(hit("山雀"));
    await visible(id("audioPlayer"));
    check((await id("audioTrack").innerText()).includes("山雀"),"wrong music");
    await press("audioStop");
    await click(tab("有声书"));await click(hit("第二章"));await visible(id("audioPlayer"));
    check((await id("audioTrack").innerText()).includes("第二章"),"wrong chapter");
    await press("audioStop");
    await press("backFamilySearch");
    check(await local.inputValue()==="山" && await local.isVisible(),"lost initial scope");
    stage="comic";
    await local.fill("云海行舟");await press("scopeFamily");
    const series=hit("云海行舟");await visible(series);
    check((await results.innerText()).includes("第002话 · 第 2 页"),"not personal issue");
    await click(series);await pdf();
    check(await id("comicIssue").evaluate(b=>b.value)==="2","wrong issue");
    // Two files share the next number. Never choose the first copy implicitly.
    await press("next");await visible(id("issueBrowser"));
    const versions=id("issueBrowser").getByRole("button").filter({hasText:"第003话"});
    check(await versions.count()===2 && await id("comicIssue").evaluate(b=>b.value)==="2","ambiguous neighbor");
    const first=versions.filter({hasNotText:"下"});
    check(await first.count()===1 && await versions.filter({hasText:"第003话 下"}).count()===1,
      "cannot distinguish copies");
    await click(first);await pdf();
    check(await id("comicIssue").evaluate(b=>b.value)==="3","wrong chosen neighbor");
    await press("back");await visible(series);
    check((await results.innerText()).includes("第003话 · 第 1 页"),"stale series position");
    await click(series);await pdf();
    check(await id("comicIssue").evaluate(b=>b.value)==="3","series reopened the old issue");
    await press("back");await visible(series);
    stage="duplicate";
    await find("云海行舟 第３话");
    const second=hit("云海行舟 · 第003话 下");
    await click(second);await pdf();
    check(await id("comicIssue").evaluate(b=>b.value)==="4","wrong duplicate");
    await press("readStrip");await visible(id("stripCount"));
    await press("stripBack");await visible(second);
    check(await query.inputValue()==="云海行舟 第３话","strip lost query");
    stage="no matches";
    await find("不存在的故事");
    await page.waitForFunction(()=>document.querySelector("#familyStatus").textContent.includes("没有匹配内容"),null,{timeout:5000});
    check(!await id("familyKinds").isVisible() && !await results.locator("li").count(),"stale hits");
    await press("findOnShelf");
    check(await local.inputValue()==="不存在的故事","lost changed query");
    await local.press("Escape");
    check(await query.isVisible() && !await query.inputValue() && !await local.inputValue(),"cancel");
    check(!errors.length,errors.join(","));
    return "scopesOK";
  }catch(e){
    throw Error(stage+" "+e.message.slice(0,235)+" "+errors.slice(0,2).join(",")+" "+(await id("status").innerText()).slice(0,100));
  }
}