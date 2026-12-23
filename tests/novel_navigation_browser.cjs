async page=>{
  const $=selector=>page.locator(selector);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  async function click(selector){await $(selector).click();await idle();}
  function check(ok,message){if(!ok)throw Error(message);}
  const checkpoint=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const rows=$("#chapterRows button"), filter=$("#filterChapter"), range=$(".journeyChapterRange");
  // The layout viewport can stay tall while a soft keyboard hides its
  // lower half. Reaching the end must only require scrolling the list.
  async function keyboardDirectory(){
    const old=page.viewportSize();
    const view=async(cover,pan=0)=>{
      await page.evaluate(({cover,pan})=>{
        for(const [name,value] of Object.entries({height:innerHeight-cover,offsetTop:pan})){
          if(cover)Object.defineProperty(visualViewport,name,{value,configurable:true});
          else delete visualViewport[name];
        }
        visualViewport.dispatchEvent(new Event("resize"));
      },{cover,pan});
      await page.waitForTimeout(120);
    };
    const usable=async item=>check(await item.evaluate(node=>{
      const r=node.getBoundingClientRect(),v=visualViewport;
      return r.top>=v.offsetTop && r.bottom<=v.offsetTop+v.height &&
        node.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    }),"chapter or filter behind keyboard at "+page.viewportSize().width);
    for(const [width,height,cover,pan] of [[390,844,372,0],[360,760,415,60],[740,360,200,10]]){
      await page.setViewportSize({width,height});
      await filter.focus();await view(cover,pan);
      await usable(filter);await usable($("#chapterRows [aria-current]"));
      await filter.fill("第");
      await $("#chapterRows").evaluate(el=>el.scrollTop=el.scrollHeight);
      await usable(rows.last());await usable(filter);
      await filter.fill("243");await usable(rows.first());
      await view(0);await click("#chapterHere");await selected(163);
    }
    await page.setViewportSize(old);
    await $("#chapterRows").evaluate(el=>el.scrollTop=el.scrollHeight);
    await view(230);
    check(await $("#chapterRows").evaluate(el=>el.scrollTop>0 && el.scrollTop>el.scrollHeight/2),
      "keyboard reset manual chapter browsing");
    await view(0);await click("#chapterHere");await selected(163);
  }
  const change=async percent=>{
    await range.evaluate((n,p)=>{n.value=String(p);n.dispatchEvent(new Event("input"));},percent);
  };
  const commit=async()=>{await range.dispatchEvent("change");await idle();};
  const first=async n=>check(await rows.first().getAttribute("data-index")===String(n),"expected first "+n);
  const selected=async n=>{
    const b=$("#chapterRows [aria-current]");
    check(await b.getAttribute("data-index")===String(n),"current chapter");
    check(await b.evaluate(e=>{
      const box=e.getBoundingClientRect(), list=e.parentElement.getBoundingClientRect();
      return box.top>=list.top-1 && box.bottom<=Math.min(list.bottom,innerHeight)+1;
    }),"chapter out of view");
  };
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await $("#lastReading .currentChapter").waitFor({timeout:5500});
  check((await $("#lastReading .currentChapter").innerText()).includes("第163章"),"current TXT chapter");
  await click("#lastReading h2 button");
  check(await $("#bookPanelTitle").innerText()==="青山渡","novel detail from home");
  await page.keyboard.press("Escape");
  await click("#lastReading .primary");await $("#text").waitFor();await idle();
  const start=await checkpoint();
  check(start.page===162 && start.pageUnits.length===245,"fixture");
  check(await $("#undoJump").isHidden(),"empty trail");
  await click("#openChapters");
  check(await $("#chapterCount").textContent()==="共 245 章" && await rows.count()===80,"bounded directory");
  await first(161);await selected(163);
  await keyboardDirectory();
  await click("#laterChapters");await first(241);
  check(await $("#laterChapters").isDisabled() && await rows.count()===5,"last group");
  await click("#earlierChapters");await first(161);
  await $("#chapterGroup").selectOption({index:0});await first(1);
  check(await $("#earlierChapters").isDisabled(),"first group");
  await click("#chapterHere");await selected(163);
  await page.setViewportSize({width:710,height:344});
  await click("#chapterOrder");await first(165);await selected(163);
  await filter.fill("第");await first(245);await click("#laterChapters");await first(165);
  await filter.fill("渡 口");await first(244);
  check(await rows.count()===31 && await $("#chapterGroups").isHidden(),"filter and groups");
  await filter.fill("未收录");
  check(await rows.count()===0,"unexpected match");
  await click("#chapterHere");await selected(163);
  await page.setViewportSize({width:320,height:568});
  await filter.fill("２４３");await first(243);
  check((await checkpoint()).revision===start.revision,"browsing changed the saved position");
  await filter.press("Enter");await $("#readingSheet").waitFor({state:"hidden"});await idle();
  const chapter=await checkpoint();
  check(chapter.page===242 && chapter.offset===0 && (await $("#text").innerText()).includes("月下归舟"),"jump by ordinal");
  check(await $("#openProgress").evaluate(b=>b.scrollWidth<=b.clientWidth+1 &&
    document.getElementById("undoJump").offsetWidth>=40 && document.getElementById("readingDock").offsetHeight<=58),
    "percent overflows beside the undo button");
  await click("#moreReading");
  check(await $("#readingDock").evaluate(b=>b.offsetHeight<=112 && b.scrollWidth<=b.clientWidth+1),
    "narrow turn controls wrap beside undo");
  await click("#moreReading");
  await click("#openProgress");
  const initial=await $(".journeyValue").textContent();
  check(await range.inputValue()==="0" && await $(".journeyRemaining").isVisible(),"chapter start");
  await change(50);
  check(await $(".journeyValue").textContent()!==initial,"whole-book preview");
  check((await checkpoint()).revision===chapter.revision,"preview wrote progress");
  await range.dispatchEvent("pointercancel");
  check(await range.inputValue()==="0" && await $(".journeyValue").textContent()===initial,"cancel preview");
  await change(50);await commit();
  const saved=await checkpoint();
  check(saved.page===242 && saved.offset===Math.round((chapter.pageUnits[242]-1)*.5),"character offset");
  await click("#openProgress");await change(100);await commit();
  const end=await checkpoint();
  check(end.page===242 && end.offset===chapter.pageUnits[242]-1,"end crossed into next chapter");
  await click("#openProgress");
  check((await $(".journeyBack small").textContent()).includes("第243章"),"missing previous name");
  await click(".journeyBack");
  const reverted=await checkpoint();
  check(reverted.page===saved.page && reverted.offset===saved.offset,"return to exact character on page");
  await click("#undoJump");
  const head=await checkpoint();
  check(head.page===chapter.page && head.offset===0,"return to chapter heading");
  await click("#undoJump");
  const home=await checkpoint();
  check(home.page===start.page && home.offset===start.offset && await $("#undoJump").isHidden(),"return from directory");
  await click("#openChapters");await filter.fill("163");await click("#chapterRows button");
  await click("#toggleTools");
  await click("#downloadBook");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();
    await click("#openChapters");await click("#chapterHere");await selected(163);
    await keyboardDirectory();
    await click('[data-pane="progress"]');await change(75);await commit();
    const point=await page.evaluate(()=>one("positions",owner,current.id));
    check(point.dirty && point.page===162 && point.offset===Math.round((chapter.pageUnits[162]-1)*.75),"offline position");
    await page.reload();await offline.click();await idle();await click("#openProgress");
    check(await page.evaluate(()=>offlineOffset)===point.offset && Math.abs(Number(await range.inputValue())-75)<.2,"offline restore");
    check(await $(".journeyBack").isHidden(),"trail leaked across reader sessions");
    await $(".journeyNumber").fill("81");await click(".journeyForm button");
    check((await page.evaluate(()=>one("positions",owner,current.id))).page===80,"offline jump");
    await click("#undoJump");
    const returned=await page.evaluate(()=>one("positions",owner,current.id));
    check(returned.page===point.page && returned.offset===point.offset && returned.dirty,"offline return");
  }finally{await page.context().setOffline(false);}
  // Await the IndexedDB transaction itself. An async predicate can return
  // a Promise before the stored position is acknowledged.
  await page.evaluate(async()=>{
    const end=performance.now()+20000;
    while(performance.now()<end){
      const points=await list("positions",owner);
      if(points.some(p=>p.page===162 && p.offset>0 && !p.dirty && !p.conflict))return;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error("Offline position not acknowledged");
  });
  return "novelOK";
}
