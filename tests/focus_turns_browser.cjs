async page=>{
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await $(s).click();await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  await page.setViewportSize({width:390,height:844});
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  const touch=(type,x,y)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y}]});
  const tap=async x=>{await touch("touchStart",x,357);await touch("touchEnd");};
  const settle=async()=>{await page.waitForTimeout(420);await idle();};
  const hit=async x=>{await tap(x);await settle();};
  const swipe=async(x1,x2)=>{
    await touch("touchStart",x1,357);
    for(let i=1;i<=5;i++)await touch("touchMove",x1+(x2-x1)*i/5,357);
    await touch("touchEnd");await settle();
  };
  const saved=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const top=()=>page.evaluate(()=>{
    const article=document.getElementById("text"), start=firstReadingLine(article);
    const range=document.createRange();
    range.selectNodeContents(article);range.setEnd(start.startContainer,start.startOffset);
    return {y:start.getBoundingClientRect().top,offset:Array.from(range.toString()).length};
  });
  const stay=async(before,label)=>{
    const after=await top();
    check(Math.abs(after.y-before.y)<1.1 && before.offset===after.offset,label+" "+JSON.stringify([before,after]));
  };
  const prefs=async()=>{await click("#openTypeset");await click('[data-pane="turns"]');};
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await $("#text").waitFor();await idle();
  const start=await saved();
  await hit(323);
  check((await saved()).revision===start.revision,"normal mode must opt into edge taps");
  await prefs();
  for(const [width,height] of [[320,568],[568,320],[650,300],[390,844]]){
    await page.setViewportSize({width,height});
    // The chapter-join and continuous-scroll settings make this sheet
    // taller than short screens. All three actions must scroll fully into reach.
    await page.mouse.move(width/2,height*.75);
    await page.mouse.wheel(0,height);
    await page.waitForFunction(()=>{
      const n=document.getElementById("readingSheet");
      return n.scrollTop+n.clientHeight>=n.scrollHeight-1;
    },null,{timeout:3000});
    check(await $("#readingSheet").evaluate(n=>n.scrollWidth<=n.clientWidth &&
      ["tapFocus","openLight","openScreens"].every(id=>{
        const button=document.getElementById(id),r=button.getBoundingClientRect();
        return r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight+1 &&
          button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      })),"tap controls clipped "+width);
  }
  await click("#tapFocus");await hit(330);
  const tail=await top();
  check(tail.y>=0 && tail.offset>0 && (await saved()).offset===tail.offset,"last screen starts at a clipped character");
  check(await $("#readingDock").isHidden(),"turn should hide the toolbar");
  await hit(190);check(await $("#readingDock").isVisible(),"show toolbar");
  await hit(190);check(await $("#readingDock").isHidden(),"hide toolbar");
  await page.keyboard.press("Escape");await stay(tail,"focus exit");
  await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));await settle();
  const end=await top();
  await prefs();await click('[data-tap="left"]');await $("#tapOutsideFocus").check();await click("#tapFocus");
  await stay(end,"near-end focus entry");
  await page.keyboard.press("Escape");await stay(end,"near-end focus exit");
  async function beginning(){
    await click("#openChapters");await click('#chapterRows [data-index="163"]');
    check((await saved()).offset===0,"chapter start");
  }
  await beginning();
  await hit(47);
  const advanced=await saved();
  check(advanced.page===162 && advanced.offset>0,"left hand advance");
  await hit(327);
  check((await saved()).offset<advanced.offset,"left hand reverse");
  await beginning();
  const base=await saved();
  await tap(48);await tap(48);await settle();
  check((await saved()).revision===base.revision,"double tap turned a page");
  await page.evaluate(()=>getSelection().removeAllRanges());
  await touch("touchStart",48,357);await page.waitForTimeout(510);await touch("touchEnd");await settle();
  check((await saved()).revision===base.revision,"long press turned a page");
  await page.evaluate(()=>getSelection().removeAllRanges());
  await $("#text").evaluate(article=>{
    const node=document.createTreeWalker(article,NodeFilter.SHOW_TEXT).nextNode();
    getSelection().setBaseAndExtent(node,0,node,3);
  });
  await swipe(320,64);
  check((await saved()).revision===base.revision,"selection swipe turned a page");
  await page.evaluate(()=>getSelection().removeAllRanges());
  await prefs();await click('[data-tap="off"]');
  check(await $("#tapOutsideFocus").isDisabled(),"disabled setting");
  await click("#tapFocus");await hit(334);await hit(41);
  check((await saved()).revision===base.revision,"edge taps while disabled");
  await swipe(328,65);
  check((await saved()).offset>0,"horizontal swipe should still work");
  await page.keyboard.press("Escape");await beginning();
  await prefs();await click('[data-tap="both"]');
  check(await $("#tapOutsideFocus").isChecked(),"lost normal preference");
  await click("#closeTypeset");await hit(324);
  check((await saved()).offset>0,"both-sides mode, right edge");
  await beginning();
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();
    // Some WebViews never deliver an online event after a cold start.
    // Suppress that hint even on browsers that reliably send it.
    await page.evaluate(()=>addEventListener("online",e=>e.stopImmediatePropagation(),{capture:true}));
    check(await page.evaluate(()=>fetch("/api/v1/instance",{cache:"no-store"}).then(()=>false,()=>true)),"fixture still online");
    await prefs();
    check(await $('[data-tap="both"]').getAttribute("aria-pressed")==="true" &&
          await $("#tapOutsideFocus").isChecked(),"offline settings");
    await click("#tapFocus");await hit(45);
    const point=await page.evaluate(()=>one("positions",owner,current.id));
    check(point.page===162 && point.offset===(await top()).offset && point.offset>0 && point.dirty,"offline focus position");
    await page.keyboard.press("Escape");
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
  // Leave this browser disconnected while another session reads elsewhere.
  await page.context().setOffline(true);
  await page.reload();await offline.click();await idle();
  await click("#openProgress");await click("#nextChapter");
  const changed=await page.evaluate(()=>one("positions",owner,current.id));
  check(changed.page===163 && changed.dirty,"second offline turn");
  return "focusOK";
}
