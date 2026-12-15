async page=>{
  const $=selector=>page.locator(selector);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:7000});
  const click=async selector=>{await idle();await $(selector).click({timeout:6000});await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const saved=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const wheel=async distance=>{
    await page.mouse.move(180,370);
    await page.mouse.wheel(0,distance);
    await page.waitForTimeout(800);await idle();
  };
  // Independent scalar count, including the supplementary characters in this book.
  const visible=()=>page.evaluate(()=>{
    const walker=document.createTreeWalker(document.getElementById("text"),NodeFilter.SHOW_TEXT);
    const range=document.createRange();
    let offset=0;
    while(walker.nextNode()){
      let pos=0;
      for(const c of walker.currentNode.data){
        range.setStart(walker.currentNode,pos);pos+=c.length;range.setEnd(walker.currentNode,pos);
        if(range.getBoundingClientRect().bottom>2)return offset;
        offset++;
      }
    }
    throw Error("no visible line");
  });
  const tail=async()=>{
    await $("#text").evaluate(n=>n.scrollIntoView({block:"end"}));
    await page.waitForTimeout(100);
  };
  const ready=()=>$("#flowText").waitFor({timeout:4000});
  const previous=async()=>{
    await $("#text").evaluate(n=>n.scrollIntoView({block:"start"}));
    await $("#flowPrevious").waitFor({timeout:5000});
    await page.waitForTimeout(160);
  };
  const toggle=async()=>{
    await click("#openTypeset");await click('[data-pane="turns"]');
    await click("#scrollReading");await click("#closeTypeset");
  };
  let stage="default";
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
    await click("#books .volumeName");
    const start=await saved();
    check(!await $("#scrollReading").isChecked() && !await $("#readingFlow").isVisible(),"unexpected opt-in");
    const url="**/api/v1/books/*/pages/1";
    stage="failed preview";
    await page.route(url,r=>r.abort(),{times:1});
    await toggle();await tail();
    await $("#flowJump").filter({hasText:"重试"}).waitFor({timeout:4000});
    check((await saved()).revision===start.revision,"failed request wrote progress");
    await click("#flowJump");await ready();
    check((await saved()).revision===start.revision && (await $("#flowText").innerText()).includes("第29行"),"prefetch changed progress or text");
    stage="preview";
    await wheel(300);
    const before=await saved();
    check(before.page===0 && before.offset===await visible(),"partial preview counted as a turn");
    stage="reverse during load";
    let release;
    const stall=new Promise(resolve=>{release=resolve;});
    await page.route(url,async route=>{await stall;await route.continue();},{times:1});
    const requested=page.waitForRequest(url,{timeout:5000});
    await page.mouse.wheel(0,850);await requested;
    await page.mouse.wheel(0,-650);await page.waitForTimeout(500);
    const reversed=await page.evaluate(()=>[reading.page,document.getElementById("flowText").getBoundingClientRect().top,scrollY,document.body.hasAttribute("aria-busy")]);
    release();await idle();
    check(reversed[0]===0 && reversed[1]>0 && reversed[3] && (await saved()).page===0 &&
      (await $("#text").textContent()).includes("第0行"),"late turn "+JSON.stringify(reversed));
    stage="inertia";
    await wheel(1150);
    const checkpoint=await saved(),offset=await visible();
    check(checkpoint.page===1 && checkpoint.offset===offset,"first line "+offset+" vs "+checkpoint.page+"/"+checkpoint.offset);
    check((await $("#text").innerText()).includes("第29行"),"wrong next article");
    stage="reopen";
    await page.reload();await click("#lastReading .primary");
    const resumed=await saved();
    check(resumed.page===checkpoint.page && resumed.offset===offset && resumed.revision===checkpoint.revision &&
      await $("#scrollReading").isChecked(),"wrong restored position");
    stage="previous preview retry";
    const prevUrl="**/api/v1/books/*/pages/0";
    await toggle();
    await page.route(prevUrl,r=>r.abort(),{times:1});
    await toggle();await $("#text").evaluate(n=>n.scrollIntoView({block:"start"}));
    await $("#flowReturn").filter({hasText:"重试"}).waitFor({timeout:4500});
    check(Math.abs(await $("#text").evaluate(n=>n.getBoundingClientRect().top))<2 &&
      (await saved()).revision===checkpoint.revision,"failed preview moved the current article");
    await wheel(-530);
    check((await saved()).page===1 && await $("#flowReturn").evaluate(n=>n.getBoundingClientRect().top<130),
      "previous retry out of view");
    await click("#flowReturn");await previous();
    stage="delayed previous turn";
    let releaseBack;
    const held=new Promise(resolve=>{releaseBack=resolve;});
    await page.route(prevUrl,async route=>{await held;await route.continue();},{times:1});
    const pending=page.waitForRequest(prevUrl,{timeout:4500});
    await page.mouse.move(150,390);await page.mouse.wheel(0,-380);await pending;
    await page.mouse.wheel(0,640);
    await page.waitForFunction(()=>document.getElementById("flowPrevious").getBoundingClientRect().bottom<0,null,{timeout:3500});
    releaseBack();await idle();await page.waitForTimeout(450);
    check((await saved()).page===1 && await page.evaluate(()=>reading.page===1),"late previous turn");
    stage="backward and forward";
    await wheel(-630);
    const back=await saved();
    check(back.page===0 && back.offset>0 && back.offset===await visible(),"wrong previous line "+back.page+"/"+back.offset);
    check(!await $("#flowBefore").isVisible(),"preview before first page");
    await ready();await wheel(600);
    const forth=await saved();
    check(forth.page===1 && forth.offset===await visible(),"return after reversing");
    stage="previous control";
    await previous();await click("#flowReturn");await page.waitForTimeout(480);await idle();
    const screen=await saved();
    check(screen.page===0 && screen.offset>0 && screen.offset===await visible(),"previous last screen");
    await tail();await ready();await click("#flowJump");
    stage="page control";
    await tail();await ready();await click("#flowJump");
    check((await saved()).page===2 && (await saved()).offset===0,"explicit next page");
    await toggle();
    check(!await $("#readingFlow").isVisible(),"disable");
    await click("#openProgress");await click('[data-unit="page"]');
    await $(".journeyNumber").fill("1");await click(".journeyForm button");
    await toggle();
    stage="download";
    for(const selector of ["#toggleTools","#downloadBook","#download"])await click(selector);
    const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
    await offline.waitFor({timeout:10000});
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);
    let local;
    try{
      stage="offline integrity";
      await page.reload();await offline.click();await idle();
      check(await $("#scrollReading").isChecked(),"setting missing offline");
      check(await page.evaluate(()=>activePage.number===0),"wrong starting page");
      // Discard any page already previewed before the damaged copy is installed.
      await toggle();
      await page.evaluate(async()=>{
        const original=await one("pages",owner,current.id,current.gen,1);
        window.testPage=original;
        await transaction(["pages"],"readwrite",({pages})=>read(pages.put({...original,text:"坏页"})));
      });
      await toggle();await tail();
      await $("#flowJump").filter({hasText:"重试"}).waitFor({timeout:4200});
      check(!await $("#flowText").isVisible() && await page.evaluate(()=>activePage.number===0),"corrupted page");
      await page.evaluate(()=>transaction(["pages"],"readwrite",({pages})=>read(pages.put(window.testPage))));
      await click("#flowJump");await ready();
      stage="offline focus";
      await click("#openTypeset");await click("#switchFocus");
      await tail();await ready();await wheel(1300);
      const p=await page.evaluate(()=>one("positions",owner,current.id));
      local=await visible();
      check(p.dirty && p.page===1 && p.offset===local,"offline saved "+p.page+"/"+p.offset+" vs "+local);
      await page.keyboard.press("Escape");await idle();
      await $("#back").evaluate(b=>b.click());await offline.waitFor();await idle();
      await page.reload();await offline.click();await idle();
      check(await page.evaluate(n=>activePage.number===1 && offlineOffset===n,local),"offline reopen");
      stage="offline reverse";
      await previous();await wheel(-470);
      const reversed=await page.evaluate(()=>one("positions",owner,current.id));
      local=await visible();
      check(reversed.dirty && reversed.page===0 && local>0 && reversed.offset===local,"offline reverse first line");
      await page.reload();await offline.click();await idle();
      check(await page.evaluate(n=>activePage.number===0 && offlineOffset===n,local),"offline reverse reopen");
      await ready();await wheel(770);
      local=await visible();
      const next=await page.evaluate(()=>one("positions",owner,current.id));
      check(next.dirty && next.page===1 && next.offset===local,"offline forward after reverse");
    }finally{await page.context().setOffline(false);}
    stage="sync";
    await page.evaluate(async n=>{
      await synchronize("silent");
      const result=await call(route(current.id));
      if(result.page!==1 || result.offset!==n)throw Error("wrong synced coordinate");
    },local);
    check(!errors.length,errors.join(","));
    return "flowOK/"+local;
  }catch(error){throw Error(stage+": "+error.message);}
}