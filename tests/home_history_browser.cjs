async page=>{
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click();await idle();};
  page.setDefaultTimeout(12000);
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  const requests=[];
  page.on("request",r=>{
    const url=new URL(r.url());
    if(url.pathname.endsWith("/api/v1/books"))requests.push(url.search);
  });
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
  await click($("#enter"));await $(".recentListLink").waitFor();
  const old="合成藏书 000061";
  const compact=()=>page.evaluate(()=>shelfPreview.historyPartial() &&
    library.filter(b=>b.format==="txt").length<=(shelfPreview.batch()?110:38));
  check(await compact() && requests.every(q=>q.includes("compact=1")),"full history on landing");
  const count=await page.evaluate(()=>{
    const group=comicSeries.groupFor(library.find(b=>b.format==="cbz"));
    return group.summary?.count ?? group.chapters.length;
  });
  check(await $("#home .homePick").first().getAttribute("aria-label")==="选话，共 "+count+" 话","lost issues");
  await click($("#home .homePick").first());
  await $("#issueBrowser").waitFor();
  check((await $("#issueBrowser").innerText()).includes(String(count)),"missing end of series");
  await page.keyboard.press("Escape");await $("#issueBrowser").waitFor({state:"hidden"});
  await click($(".recentListLink"));
  check(await $(".recentRows > *").count()===24,"series crowded out novels");
  check(!(await $(".recentRows").innerText()).includes(old),"old title already in recent");
  await click($(".editRecent"));
  const search=$(".editorFind");
  await search.fill("000061");
  check(await $(".editorRow").count()===1 && (await $(".editorCopy").innerText()).includes(old),"old title missing");
  for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    check(await $("#homeEditor").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
      d.querySelector(".editorList").clientHeight>=60 &&
      d.querySelector(".editorFoot").getBoundingClientRect().bottom<=innerHeight+1),"editor overflow "+width);
  }
  const change=label=>click($("#homeEditor").getByRole("button",{name:label+" · "+old,exact:true}));
  const commit=async()=>{await click($(".editorFoot .primary"));await $(".recentListLink").waitFor();};
  await change("隐藏");await click($('[data-section="hidden"]'));await search.fill("000061");
  await change("恢复");await click($('[data-section="works"]'));await search.fill("000061");
  await change("置顶");await commit();
  const pinned=async()=>check(await compact() && (await $("#lastReading").innerText()).includes(old),"pin missing");
  await pinned();await page.reload();await $(".recentListLink").waitFor();await pinned();
  await click($("#lastReading").getByRole("button",{name:"继续阅读",exact:true}));
  await $("#reader").waitFor();
  check((await $("#text").innerText()).includes("林间来信"),"wrong book");
  await click($("#back"));await $(".recentListLink").waitFor();await pinned();
  await click($("#bookActions summary"));await click($("#editHome"));
  await search.fill("000061");await change("取消置顶");await commit();
  check(await page.evaluate(async()=>!(await api("/me/home-layout")).layout.pinned.length),"pin still present");
  check(!errors.length,errors.join(","));
  return {historyOK:true};
}
