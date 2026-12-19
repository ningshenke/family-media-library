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
  const read=async offline=>{
    await idle();await page.waitForTimeout(240);
    const data=await page.evaluate(async({offline,prefix})=>{
      const saved=offline?await one("positions",owner,current.id):await api("/books/"+reading.book.id);
      const dock=document.getElementById("readingDock");
      const edge=dock.offsetHeight?dock.getBoundingClientRect().top:innerHeight;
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
            if(r.width && r.top>=0 && r.bottom<=edge-mask){
              first??=at;last=at;bottom=r.bottom;
            }
            at++;
          }
        }
      }
      return {first,last,space:edge-bottom,position:prefix[saved.page]+saved.offset};
    },{offline,prefix});
    check(data.first===data.position && data.space>=0 && data.space<48,"bad fit "+JSON.stringify(data));
    return data;
  };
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
  for(const [width,height,focus] of [[390,844,false],[320,568,false],[740,360,false],[430,930,true]]){
    await size(width,height);await start();
    if(focus){await click("#openTypeset");await click("#switchFocus");}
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
  await size(390,844);await start();await click("#moreReading");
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
    await cycle(true,4,async()=>{
      await page.reload();await local.click();await idle();await $("#text").waitFor();
    });
    await page.keyboard.press("]");await idle();
    check((await $("#text").textContent()).includes("船来了"),"offline keyboard chapter");
    await click("#undoJump");await $("#flowText").waitFor();await read(true);
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join("\n"));
  return "pagesOK";
}
