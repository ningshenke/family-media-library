async page=>{
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  page.setDefaultTimeout(6500);
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await $("#flowText").waitFor();
  const info=await page.evaluate(()=>api("/books/"+reading.book.id));
  const prefix=[0];
  for(const n of info.pageUnits)prefix.push(prefix.at(-1)+n);
  const start=async()=>{
    await click("#openProgress");await click('[data-unit="page"]');
    await $(".journeyNumber").fill("1");await click(".journeyForm button");
  };
  // Count the actual glyphs in the window independently of the turning code.
  const read=async (offline,tail=false)=>{
    await idle();await page.waitForTimeout(240);
    const data=await page.evaluate(async({offline,prefix})=>{
      const saved=offline?await one("positions",owner,current.id):await api("/books/"+reading.book.id);
      const dock=document.getElementById("readingDock");
      const edge=dock.offsetHeight?dock.getBoundingClientRect().top:Math.min(innerHeight,visualViewport.offsetTop+visualViewport.height);
      const text=document.getElementById("text");
      const mask=parseFloat(text.style.getPropertyValue("--partial-line"))||0;
      let at=prefix[saved.page],first,last,bottom;
      const caret=document.createRange();
      for(const el of [text,document.getElementById("flowText")]){
        if(!el.offsetWidth)continue;
        const tree=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
        while(tree.nextNode()){
          const node=tree.currentNode;
          let i=0;
          for(const c of node.data){
            caret.setStart(node,i);i+=c.length;caret.setEnd(node,i);
            const r=caret.getBoundingClientRect();
            if(r.width && r.top>=visualViewport.offsetTop && r.bottom<=edge-mask){
              first??=at;last=at;bottom=r.bottom;
            }
            at++;
          }
        }
      }
      return {first,last,space:edge-bottom,position:prefix[saved.page]+saved.offset};
    },{offline,prefix});
    check(data.space>=0 && (tail || (data.first===data.position && data.space<48)),"bad fit "+JSON.stringify(data));
    return data;
  };
  // A browser can obscure just the bottom of the layout viewport. Model
  // that independent change, including a pan without a resize.
  async function viewportOnly(offline,focus=false){
    const change=async (cover,offset=0,zoom=1,event="resize")=>{
      await page.evaluate(({cover,offset,zoom,event})=>{
        const view=window.visualViewport;
        for(const [name,value] of Object.entries({height:innerHeight-cover,offsetTop:offset,scale:zoom})){
          if(cover)Object.defineProperty(view,name,{value,configurable:true});
          else delete view[name];
        }
        view.dispatchEvent(new Event(event));
      },{cover,offset,zoom,event});
      await page.waitForTimeout(130);
      const result=await page.evaluate(()=>{
        const dock=document.getElementById("readingDock");
        const rect=dock.getBoundingClientRect();
        const progress=document.getElementById("openProgress");
        const r=progress.getBoundingClientRect();
        const hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
        const mask=getComputedStyle(document.getElementById("text"),"::after");
        return {height:innerHeight,shown:!!rect.height,bottom:rect.bottom,hit:progress.contains(hit),mask:parseFloat(mask.bottom)};
      });
      const inset=zoom>1.02 ? 0 : cover-offset;
      check(result.shown ? result.bottom===result.height-inset && result.hit : result.mask===inset,
        "visual viewport "+JSON.stringify({cover,offset,zoom,result}));
    };
    const full=await read(offline);
    await change(105);
    const reduced=await read(offline);
    check(reduced.first===full.first && reduced.last<full.last,"same first line at new visual height");
    await page.keyboard.press("PageDown");
    check((await read(offline)).first===reduced.last+1,"visual viewport gap");
    await page.keyboard.press("PageUp");
    const back=await read(offline);
    check(back.first===reduced.first && back.last===reduced.last,"visual viewport reverse");
    await change(105,45,1,"scroll");
    const panned=await read(offline);
    check(panned.first===reduced.first && panned.last===reduced.last,
      "pan changed readable lines "+JSON.stringify([reduced,panned]));
    if(focus){
      await page.mouse.click(215,350);
      await click("#nextScreen");
    }else await page.keyboard.press("PageDown");
    const after=await read(offline);
    check(after.first===panned.last+1,"panned gap "+JSON.stringify([panned,after]));
    await page.keyboard.press("PageUp");
    const before=await read(offline);
    check(before.first===panned.first && before.last===panned.last,"panned back "+JSON.stringify([panned,before]));
    await change(105,0,1.5);
    await change(0);
    const restored=await read(offline);
    check(restored.first===full.first && restored.last===full.last,"restore viewport");
  }
  async function chapterEnd(offline,focus){
    await size(390,695);
    if(focus){await click("#openTypeset");await click("#switchFocus");}
    await page.evaluate(local=>local ? turnPage(17,400,{resume:true}) : turn(17,400,{resume:true}),offline);
    const initial=await read(offline,true);
    check(initial.first<=initial.position && initial.position-initial.first<22 &&
      initial.last===prefix[18]-1,"missing end of chapter "+JSON.stringify(initial));
    for(const height of [775,865,690,815]){
      await size(390,height);
      const here=await read(offline,true);
      check(here.first===initial.first && here.last===initial.last && here.position===initial.position,
        "last lines shifted "+JSON.stringify([initial,here]));
    }
    await page.keyboard.press("PageDown");await idle();
    check((await $("#text").textContent()).includes("船来了"),"stuck at last line");
    if(focus)await page.keyboard.press("Escape");
  }
  async function cycle(offline,count,reopen){
    const screens=[await read(offline)];
    for(let i=0;i<count;i++){
      await page.keyboard.press("PageDown");
      const now=await read(offline);
      check(now.first===screens.at(-1).last+1,"gap or overlap "+JSON.stringify([screens.at(-1),now]));
      screens.push(now);
    }
    if(reopen){
      // The new document has no remembered screen starts. Backward turns
      // must use its own layout and only commit the final landing page.
      await reopen();
      const resumed=await read(offline);
      check(resumed.first===screens.at(-1).first && resumed.last===screens.at(-1).last,
        "resume "+JSON.stringify([screens.at(-1),resumed]));
    }
    for(const target of screens.slice(0,-1).reverse()){
      await page.keyboard.press("PageUp");
      const prev=await read(offline);
      check(prev.first===target.first && prev.last===target.last,"back "+JSON.stringify([target,prev]));
    }
  }
  // A temporary focus toolbar covers lines the reader has already seen.
  // Turning from it must agree with the full page in both directions.
  async function trayTurns(offline,width,height){
    await size(width,height);await start();
    await click("#openTypeset");await click("#switchFocus");
    const turn=async selector=>{
      await page.mouse.click(width/2,height*.42);
      await $(selector).waitFor();
      await click(selector);
      await $("#readingDock").waitFor({state:"hidden"});
      return read(offline);
    };
    const screens=[await read(offline)];
    for(let i=0;i<3;i++){
      const next=await turn("#nextScreen");
      check(next.first===screens.at(-1).last+1,"toolbar overlap or gap "+JSON.stringify([screens.at(-1),next]));
      screens.push(next);
    }
    for(const target of screens.slice(0,-1).reverse()){
      const prev=await turn("#previousScreen");
      check(prev.first===target.first && prev.last===target.last,"toolbar back "+JSON.stringify([target,prev]));
    }
    await page.keyboard.press("Escape");
  }
  await trayTurns(false,390,844);
  await trayTurns(false,780,360);
  for(const [width,height,focus] of [[390,844,false],[320,568,false],[740,360,false],[430,930,true]]){
    await size(width,height);await start();
    if(focus){await click("#openTypeset");await click("#switchFocus");}
    if(width===390 || focus)await viewportOnly(false,focus);
    await cycle(false,5);
    if(focus)await page.keyboard.press("Escape");
  }
  for(const [w,h] of [[390,844],[390,784],[740,360],[920,840]]){
    await size(w,h);await start();
    await cycle(false,3,async()=>{
      await page.reload();await click("#lastReading .primary");await $("#text").waitFor();
    });
  }
  // Change only the available height, as when mobile browser controls
  // expand or collapse. Check the saved anchor and the new bottom line.
  await size(390,844);await start();
  for(const height of [737,810,705,844]){
    const original=await read(false);
    await size(390,height);
    const resized=await read(false);
    check(resized.first===original.first && resized.last!==original.last,"height change shifted the start");
    await page.keyboard.press("PageDown");
    check((await read(false)).first===resized.last+1,"stale visible height");
  }
  // Start turning before the browser toolbar finishes moving. Count
  // characters from the last visible line at the instant of the key.
  for(const [w,short,tall] of [[360,713,800],[412,825,915],[844,322,390]]){
    await size(w,tall);await start();
    for(const height of [short,tall]){
      const from=await read(false);
      const original=page.viewportSize().height;
      await page.keyboard.press("PageDown");
      for(let i=1;i<=5;i++)await size(w,Math.round(original+(height-original)*i/5));
      const next=await read(false);
      check(next.first===from.last+1,"height during forward "+JSON.stringify([from,next]));
    }
  }
  // Check the optional chapter stop and keep this setting for the offline pass.
  await click("#openTypeset");await click('[data-pane="turns"]');
  check(await $("#joinChapters").isChecked(),"new reader should fill short chapters");
  await click("#joinChapters");await click("#closeTypeset");
  await chapterEnd(false,false);
  await chapterEnd(false,true);
  await size(390,844);await start();await click("#moreReading");
  // In normal mode the expanded dock stays on screen and occupies space.
  const expanded=await read(false);
  await click("#nextScreen");
  const following=await read(false);
  check(following.first===expanded.last+1 && await $("#previousScreen").isVisible(),"persistent dock");
  await click("#previousScreen");
  check((await read(false)).first===expanded.first,"back with persistent dock");
  check(await $("#quickPreviousChapter").isDisabled(),"before first chapter");
  await click("#quickNextChapter");
  check((await $("#text").textContent()).includes("船来了"),"next chapter");
  await click("#undoJump");
  await click("#openTypeset");await click("#switchFocus");await $("#flowText").waitFor();
  await page.mouse.click(195,345);await click("#focusNextChapter");
  check(await $("#readingDock").isHidden() && (await $("#text").textContent()).includes("船来了"),"focus turn");
  await page.keyboard.press("Escape");await click("#undoJump");
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const local=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await local.waitFor({timeout:14000});await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await local.click();await idle();await $("#flowText").waitFor();
    await trayTurns(true,390,844);
    await viewportOnly(true);
    await cycle(true,4,async()=>{
      await page.reload();await local.click();await idle();await $("#text").waitFor();
    });
    await page.keyboard.press("]");await idle();
    check((await $("#text").textContent()).includes("船来了"),"offline keyboard chapter");
    await click("#undoJump");await $("#flowText").waitFor();await read(true);
    await chapterEnd(true,false);
    await chapterEnd(true,true);
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join("\n"));
  return "pagesOK";
}
