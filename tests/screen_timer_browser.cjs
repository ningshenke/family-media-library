async page=>{
  page.setDefaultTimeout(8000);
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const saved=()=>page.evaluate(async()=>{
    const b=await api("/books/"+reading.book.id);
    return [b.page,b.offset,b.revision];
  });
  const settings=async(expected)=>{
    await click("#openTypeset");await click('[data-pane="turns"]');await click("#openScreens");
    if(expected)check(await $("#screenSeconds").inputValue()===expected,"interval lost");
    check(await $("#screenMinutes").inputValue()==="30","timer should reset at each start");
    await $("#screenSeconds").selectOption("5");
    await $("#screenMinutes").selectOption("5");
  };
  const start=async()=>{await settings();await click("#startScreens");await $("#screenClock").waitFor();};
  const stopped=()=>$("#openProgress").waitFor();
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click("#enter");await click("#lastReading .primary");await $("#text").waitFor();
  const title=await $("#openProgress strong").innerText();
  check(title.includes("潮生"),"wrong chapter in dock "+title);
  const before=await saved();
  await start();
  await page.waitForFunction(()=>scrollY>100);
  await click("#screenClock");await stopped();
  const line=await saved();
  check(line[0]===0 && line[1]>0 && line[2]===before[2]+1,"wrong screen checkpoint "+line);
  await settings("5");
  await click("#startScreens");
  await page.keyboard.press("Shift");await stopped();
  // Exhaust this source page and then stop a pending automatic fetch.
  await page.evaluate(()=>scrollTo(0,document.scrollingElement.scrollHeight));
  await page.waitForTimeout(300);
  let next,release;
  const requested=new Promise(resolve=>next=resolve),held=new Promise(resolve=>release=resolve);
  const match="**/pages/1";
  await page.route(match,async route=>{
    next();
    await held;
    await route.continue().catch(()=>{});
  },{times:1});
  await start();
  await Promise.race([requested,page.waitForTimeout(8300).then(()=>{throw Error("no timed page request")})]);
  await $("#screenClock").click();
  release();await idle();await stopped();
  check((await saved()).join()===line.join(),"stopped request advanced reading");
  const top=()=>$("#text").evaluate(n=>n.getBoundingClientRect().top);
  const beforeFailure=await top();
  await page.route(match,route=>route.fulfill({status:503,json:{error:{message:"暂时无法打开下一页"}}}),{times:1});
  await start();await stopped();await idle();
  check((await $("#readingNotice").innerText()).includes("暂时无法打开下一页"),"lost load error");
  check(await $("#readingNotice").isVisible() && await top()===beforeFailure,"error moved the page");
  check((await saved()).join()===line.join(),"failed page changed reading position");
  await start();
  // The end of the current page already shows a preview of page 1.
  // Measure the first unread character directly, including emoji.
  const unread=await page.evaluate(()=>{
    const edge=document.getElementById("readingDock").getBoundingClientRect().top;
    const preview=document.getElementById("flowText");
    const tree=document.createTreeWalker(preview,NodeFilter.SHOW_TEXT);
    const caret=document.createRange();
    let offset=0;
    while(tree.nextNode()){
      const node=tree.currentNode;
      let i=0;
      for(const c of node.data){
        caret.setStart(node,i);i+=c.length;caret.setEnd(node,i);
        const r=caret.getBoundingClientRect();
        if(r.width && r.bottom>edge)return offset;
        offset++;
      }
    }
    return null;
  });
  check(unread>0,"missing continuation before timed turn");
  await page.waitForFunction(()=>reading.page===1);
  await click("#screenClock");
  const updated=await saved();
  check(updated[0]===1 && updated[1]===unread && updated[2]===line[2]+1,"cross-page update "+updated+" expected "+unread);
  await start();
  await page.evaluate(()=>window.dispatchEvent(new Event("pagehide")));
  await stopped();await page.waitForTimeout(5300);
  check((await saved()).join()===updated.join(),"background advanced");
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const open=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await open.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  let point;
  try{
    await page.reload();await open.click();await idle();await $("#text").waitFor();
    const local=()=>page.evaluate(()=>one("positions",owner,current.id));
    const initial=await local();
    // A resumed continuation can already be scrolled past 100 pixels.
    // Wait for the first new checkpoint, not the restored scroll position.
    await start();
    await page.evaluate(async()=>{
      const end=performance.now()+8500;
      while(performance.now()<end){
        if((await one("positions",owner,current.id)).dirty)return;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error("no timed offline checkpoint");
    });
    await click("#screenClock");await stopped();
    const end=await local();
    check(end.dirty && end.page===initial.page && end.offset>initial.offset,"offline turn "+[initial.page,initial.offset,end.page,end.offset,end.dirty]);
    await start();
    await page.mouse.click(80,135);await stopped();
    check((await local()).offset===end.offset,"stop moved local position");
    const beforeMissing=await top();
    await page.evaluate(()=>run(()=>turnPage(current.plan.count+1)));
    check(await $("#readingNotice").isVisible() && (await $("#readingNotice").innerText()).includes("此页未下载"),
      "missing offline warning");
    check(await top()===beforeMissing && (await local()).stamp===end.stamp,"offline error shifted text");
    // Simulate a non-contiguous local plan. Never skip to the next available file.
    await page.evaluate(()=>{
      current.plan={...current.plan,numbers:[0,1,3],count:3};
      scrollTo(0,document.scrollingElement.scrollHeight);
    });
    await page.waitForTimeout(250);
    await start();await stopped();
    check((await $("#readingNotice").innerText()).includes("下一页未下载"),"gap skipped");
    check((await local()).stamp===end.stamp,"gap wrote offline history");
    await page.clock.install();
    await start();await page.clock.fastForward(300100);await stopped();
    check((await $("#readingNotice").innerText()).includes("定时结束"),"sleep timer");
    check((await local()).offset===end.offset,"advanced on waking after deadline");
    point={id:await page.evaluate(()=>current.id),offset:end.offset};
    await click("#openChapters");await click("#leaveBook");
  }finally{await page.context().setOffline(false);}
  await click("#sync");
  check(await page.evaluate(async({id,offset})=>{
    const p=await one("positions",owner,id);
    return !p.dirty && !p.conflict && p.page===1 && p.offset===offset;
  },point),"offline position not synced");
  check(!errors.length,errors.join(", "));
  return "timerOK";
}
