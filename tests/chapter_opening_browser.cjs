async page=>{
  const $=s=>page.locator(s),check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.setDefaultTimeout(6000);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const ready=()=>$("#flowText").waitFor();
  const saved=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const jump=async n=>{
    await click("#openProgress");await click('[data-unit="page"]');
    await $(".journeyNumber").fill(String(n));await click(".journeyForm button");
  };
  // Independently find the first Unicode scalar on the next screen.
  // A line can contain both ordinary text and emoji.
  const firstUnread=()=>$("#flowText").evaluate(el=>{
    const range=document.createRange(),walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
    const dock=document.getElementById("readingDock");
    const edge=dock.offsetHeight?dock.getBoundingClientRect().top:innerHeight;
    let start=0,index=0,mid=0;
    while(walker.nextNode()){
      const node=walker.currentNode;
      let at=0;
      for(const c of node.data){
        range.setStart(node,at);at+=c.length;range.setEnd(node,at);
        const rect=range.getBoundingClientRect();
        if(rect.top>mid){start=index;mid=(rect.top+rect.bottom)/2;}
        if(rect.bottom>edge)return start;
        index++;
      }
    }
    return start;
  });
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await page.route("**/api/v1/books/*/pages/1",r=>r.abort(),{times:1});
  await click("#lastReading .primary");
  await $("#flowJump").filter({hasText:"重试"}).waitFor();
  const original=await saved();
  check(original.revision===1 && original.offset===2 && original.page===0,"failed preview counted as reading");
  await click("#flowJump");await ready();
  check(!await $("#scrollReading").isChecked() && await $("#flowBefore").isHidden(),"changed scrolling preference");
  check((await $("#flowText").textContent()).startsWith("第001句") &&
    await $("#text").textContent()==="第一章　潮生","title/body ownership");
  for(const [width,height] of [[320,568],[640,320],[1210,760],[390,844]]){
    await page.setViewportSize({width,height});
    await page.waitForTimeout(120);
    check(await $("#flowText").evaluate(n=>n.getBoundingClientRect().top+60<
      document.getElementById("readingDock").getBoundingClientRect().top &&
      document.documentElement.scrollWidth<=innerWidth+1),"empty or clipped opening at "+width);
  }
  check((await saved()).revision===1,"resize/prefetch wrote progress");
  await click("#moreReading");
  const expected=await firstUnread();
  await click("#nextScreen");
  const after=await saved();
  check(expected>0 && after.page===1 && after.offset===expected,
    "screen did not start at the first unread line "+expected+" / "+after.offset);
  await $("#readingFlow.screenFill #flowText").waitFor();
  check(await $("#flowJump").isHidden() && !await $("#scrollReading").isChecked(),"unexpected divider or preference");
  await jump(original.toc[1].page+1);
  await ready();
  check((await $("#text").textContent()).includes("空章") &&
    (await $("#flowText").textContent()).includes("夜色中的灯塔"),"empty chapter left a blank screen");
  await click("#openTypeset");await click('[data-pane="turns"]');
  await click("#joinChapters");await click("#closeTypeset");
  check((await $("#text").textContent()).includes("空章") && await $("#readingFlow").isHidden(),"crossed chapter");
  await jump(1);await ready();await click("#flowJump");
  const entered=await saved();
  check(entered.page===1 && entered.offset===0 && (await $("#text").textContent()).startsWith("第001句"),"body start");
  await jump(1);await ready();
  await page.mouse.move(130,310);await page.mouse.wheel(0,210);
  await page.waitForFunction(()=>reading.page===1);await idle();
  check((await saved()).offset>0 && !await $("#scrollReading").isChecked(),"scroll did not commit body position");
  await jump(1);await ready();
  for(const selector of ["#toggleTools","#downloadBook","#pickByPage"])await click(selector);
  await $("#first").fill("1");await $("#last").fill("2");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();await ready();
    check(await page.evaluate(()=>activePage.number===0) && !await $("#scrollReading").isChecked(),"offline position");
    await click("#openTypeset");await click("#switchFocus");await ready();
    await page.mouse.click(195,320);await $("#focusQuick").waitFor();
    check(await $("#focusLocation strong").textContent()==="第一章　潮生","focused preview menu");
    await click("#nextScreen");
    check(await page.evaluate(()=>activePage.number===1) && await $("#flowText").isHidden(),"offline limit");
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join("\n"));
  return "openingOK";
}
