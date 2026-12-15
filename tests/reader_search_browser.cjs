async page=>{
  const $=s=>page.locator(s), rows=$("#matches button");
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  async function click(s){
    await (typeof s==="string"?$(s):s).click({timeout:5000});
    await idle();
  }
  const normal=s=>s.replace(/\s/gu,"");
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await $("#text").waitFor();await idle();
  const [a,b]=await page.evaluate(async()=>{
    const url="/books/"+reading.book.id+"/pages/";
    return [(await api(url+0)).text,(await api(url+1)).text];
  });
  const startPart=Array.from(a).slice(-26).join(""),endPart=Array.from(b).slice(0,19).join("");
  const crossing=normal(startPart+endPart);
  const stored=offline=>page.evaluate(local=>local ? one("positions",owner,current.id) : api("/books/"+reading.book.id),offline);
  const same=(p,q)=>p.page===q.page && p.offset===q.offset;
  async function search(term){
    if(!await $("#queryText").isVisible()){
      await click("#toggleTools");await click("#findText summary");
    }
    await $("#queryText").fill(term);
    await click("#textQuery button");
    await $("#findStop").waitFor({state:"hidden",timeout:10000});
  }
  async function checkLayout(){
    const actual=await page.evaluate(()=>{
      const dialog=document.querySelector("#readerActions");
      const list=document.querySelector("#matches").getBoundingClientRect();
      const selected=dialog.querySelector("[aria-current=location]").getBoundingClientRect();
      const visible=n=>{
        const r=n.getBoundingClientRect();
        return !r.width || (r.top>=0 && r.bottom<=innerHeight+1 &&
          n.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)));
      };
      // A non-interactive painted layer can obscure the form without
      // affecting elementFromPoint. Check the overlapping header as well.
      const heading=dialog.querySelector(".actionHeading");
      const query=dialog.querySelector("#queryText");
      const overlap=heading.getBoundingClientRect().bottom>query.getBoundingClientRect().top+1;
      const clear=!overlap || getComputedStyle(heading).backgroundColor==="rgba(0, 0, 0, 0)";
      return {width:innerWidth,extra:dialog.scrollWidth-dialog.clientWidth,clear,
        buttons:[...dialog.querySelectorAll("#matchGroups button,#findBack,#queryText,#textQuery button,#closeActions,#returnTools")].filter(b=>!visible(b)).map(b=>b.id),
        clip:Math.round(Math.max(list.top-selected.top,selected.bottom-list.bottom))};
    });
    check(actual.clear && actual.extra<=1 && actual.clip<=1 && !actual.buttons.length,"search view "+JSON.stringify(actual));
  }
  const visibleMark=async()=>page.waitForFunction(()=>{
    const mark=document.querySelector("#text mark:is(.focus,.passageFocus)")?.getClientRects()[0];
    return mark && mark.top>=0 && mark.bottom<=document.querySelector("#readingDock").getBoundingClientRect().top;
  },undefined,{timeout:3000});
  async function exercise(local){
    const prefix=local?"offline ":"online ";
    const initial=await stored(local);
    await search("灯 影🌙");
    check(await rows.count()===40 && await $("#matchGroup option").count()===5,prefix+"grouping");
    check(await rows.first().locator("mark").textContent()==="灯影🌙",prefix+"unicode context");
    await $("#matchGroup").selectOption("4");
    check(await $("#findMore").isVisible() && same(initial,await stored(local)),prefix+"browse without saving");
    await click(rows.last());
    await page.waitForFunction(()=>document.querySelector("#showMatches span").textContent==="200 / 300");
    const hit=await stored(local);
    check(!same(initial,hit) && await $("#findJumps").isVisible(),prefix+"select");
    await page.setViewportSize({width:320,height:568});await visibleMark();
    check(await page.evaluate(()=>{
      const rect=id=>document.getElementById(id).getBoundingClientRect();
      const row=rect("back");
      return row.width>=40 && row.height>=40 && rect("openProgress").width>95 &&
        rect("findJumps").bottom<=row.top+1 && rect("readingDock").height<=112 &&
        ["openChapters","openProgress","openTypeset","toggleTools"].every(id=>rect(id).top===row.top);
    }),prefix+"compact search moved the return control");
    await click("#nextMatch");await visibleMark();
    check(!same(hit,await stored(local)),prefix+"boundary");
    await click("#prevMatch");
    check(same(hit,await stored(local)),prefix+"previous match");
    await page.setViewportSize({width:710,height:344});await visibleMark();
    await click("#showMatches");
    check(await $("#queryText").inputValue()==="灯 影🌙" &&
      await $("#matches [aria-current] small").textContent()==="200",prefix+"return to result");
    for(const [width,height] of [[710,344],[320,568],[390,844],[1280,800]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      await checkLayout();
    }
    await page.setViewportSize({width:710,height:344});
    await click("#returnTools");
    await click("#findText summary");await click("#closeActions");
    await click("#showMatches");
    await page.setViewportSize({width:390,height:844});
    await click("#earlierMatches");
    check(await rows.first().locator("small").textContent()==="121",prefix+"earlier");
    await click("#laterMatches");
    await click("#findBack");
    check(same(initial,await stored(local)) && await $("#findJumps").isHidden(),prefix+"original offset");
    await page.setViewportSize({width:390,height:844});
    await search(crossing);
    // The same two lines straddle a page break in each of the three chapters.
    check(await rows.count()===3 && (await rows.locator("mark").allTextContents()).every(s=>normal(s)===crossing),prefix+"cross-page excerpt");
    await click(rows.first());
    const mark=$("#text mark:is(.focus,.passageFocus)");
    check(normal(await mark.first().textContent())===normal(startPart),prefix+"first half");
    await click("#openProgress");await click("#next");
    check(normal(await mark.first().textContent())===normal(endPart) && (await stored(local)).page===1,prefix+"second half");
    await click("#restoreSearch");
    check(same(initial,await stored(local)),prefix+"cross-page restore");
    await search("未出现的关键词");
    check(await rows.count()===0 && (await $("#findStatus").innerText()).includes("未找到"),prefix+"empty");
    await click("#returnTools");await click("#closeActions");
  }
  await exercise(false);
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const read=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await read.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await click(read);
    await exercise(true);
    // Damage only the disposable IndexedDB fixture, never the source book.
    await page.evaluate(()=>transaction(["pages"],"readwrite",async s=>{
      const p=await read(s.pages.get([owner,current.id,current.gen,1]));
      p.text="损坏";await read(s.pages.put(p));
    }));
    await search(crossing);
    check(await rows.count()===2 && (await $("#findStatus").innerText()).includes("校验失败") &&
      !(await rows.locator(".meta").allTextContents()).some(s=>s.includes("潮生")),"missing page");
    await search("灯影🌙");await click(rows.first());
    await page.evaluate(()=>saveLocalPosition(owner,current.id,3,16,{gen:current.gen}));
    await click("#restoreSearch");
    const conflict=await stored(true);
    check(conflict.page===3 && conflict.offset===16 && await $("#findJumps").isVisible(),"stale return");
    await click("#hideMatches");
    await click("#openChapters");await $("#filterChapter").fill("渡月");await click("#lookInBook");
    check(await $("#queryText").inputValue()==="渡月" && await rows.count()===0,"old results under different query");
    await click("#closeActions");await click("#back");
    check(await $("#queryText").inputValue()==="" && await $("#findJumps").isHidden(),"reset");
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join(", "));
  return "readerSearchOK";
}
