async page=>{
  const $=s=>page.locator(s);
  const check=(value,message)=>{if(!value)throw Error(message);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await $(s).click({timeout:4500});await idle();};
  const theme=()=>page.evaluate(()=>document.documentElement.dataset.readingTheme);
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  const touch=(type,x,y)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y}]});
  async function tray(){
    await touch("touchStart",195,320);await touch("touchEnd");
    await $("#focusQuick").waitFor({timeout:3000});
    check(await $("#focusLocation strong").innerText().then(v=>v.includes("潮生")) &&
      (await $("#focusLocation small").innerText()).includes("本章"),"missing current chapter");
    check(await $("#exitReadingFocus").evaluate(b=>{
      const r=b.getBoundingClientRect();
      return r.top>innerHeight/2 && r.bottom<innerHeight && b.contains(document.elementFromPoint(r.x+10,r.y+10));
    }),"exit control not reachable");
  }
  async function size(value){
    check(await page.evaluate(n=>document.getElementById("quickSize").valueAsNumber===n &&
      document.getElementById("fontSizeRange").valueAsNumber===n &&
      document.getElementById("quickValue").textContent===String(n) &&
      getComputedStyle(document.getElementById("text")).fontSize===n+"px",value),"size mismatch "+value);
  }
  const mark=()=>page.evaluateHandle(()=>firstReadingLine(document.getElementById("text")));
  const y=range=>range.evaluate(r=>{
    if(!r)throw Error("scrolled beyond the last sentence");
    return r.getBoundingClientRect().top;
  });
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await $("#text").waitFor();await idle();
  await click("#openTypeset");await click('[data-paper="warm"]');await click("#switchFocus");
  check(await $("#readingDock").isHidden() && await $("#exitReadingFocus").isHidden(),"controls cover the first line");
  await tray();
  // This tap lands below the final two lines. The toolbar must stay open
  // past the old timeout used for temporary PDF controls.
  await page.waitForTimeout(3700);
  await click("#quickPaper");check(await theme()==="night","night");
  const line=await mark(), before=await y(line);
  const r=await $("#quickSize").boundingBox(), cy=r.y+r.height/2;
  await touch("touchStart",r.x+32,cy);
  for(let x=36;x<r.width;x+=8)await touch("touchMove",r.x+x,cy);
  await touch("touchEnd");await size(34);
  check(await $("#quickMore").isDisabled(),"maximum size");
  await click("#quickLess");await size(33);
  await $("#quickSize").press("ArrowLeft");await size(32);
  check(Math.abs(await y(line)-before)<1.1,"lost paragraph on drag");
  await click("#focusLocation");check(await $("#progressPane").isVisible(),"chapter progress");
  await click("#closeTypeset");await click("#exitReadingFocus");
  check(await $("#focusQuick").isHidden(),"tray leaked into reading");
  await click("#openTypeset");await $("#fontSizeRange").press("Home");await size(15);
  await click("#fontMore");await size(16);await click("#closeTypeset");
  await page.waitForTimeout(850);
  check(Math.abs(await y(line)-before)<1.1,"lost paragraph in normal view");
  check(await page.evaluate(async()=>(await api("/books/"+reading.book.id)).revision===1),"settings saved as reading");
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();await $("#text").waitFor();
    check(await theme()==="night","night mode lost on offline reload");await size(16);
    const saved=()=>page.evaluate(()=>one("positions",owner,current.id));
    const start=await saved();
    await click("#openTypeset");await click("#switchFocus");await tray();
    await click("#quickPaper");check(await theme()==="warm","last light paper lost");
    await click("#quickMore");await size(17);
    await page.keyboard.press("Escape");await page.waitForTimeout(700);
    const end=await saved();
    check(start.offset===end.offset && start.page===end.page && !end.dirty,"offline position changed");
    await page.evaluate(()=>scrollTo(0,document.scrollingElement.scrollHeight));
    await page.waitForTimeout(400);
    const last=await mark();
    // Half-leading changes with the font. The same character must start
    // the screen, with its entire row visible and no preceding fragment.
    const sameStart=async()=>check(await last.evaluate(range=>{
      const article=document.getElementById("text");
      const first=firstReadingLine(article);
      const rect=range.getBoundingClientRect();
      return first && first.compareBoundaryPoints(Range.START_TO_START,range)===0 &&
        rect.top>=0 && rect.top<=11 && rect.bottom<=innerHeight &&
        readingLines(article).find(line=>line.bottom>0)?.top>=0;
    }),"chapter end jumped");
    await click("#openTypeset");await click("#switchFocus");await tray();
    await $("#quickSize").press("End");await size(34);await sameStart();
    await $("#quickSize").press("Home");await size(15);await sameStart();
    for(const [width,height] of [[320,568],[700,330],[1260,840]]){
      await page.setViewportSize({width,height});
      check(await $("#readingDock").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        [...d.querySelectorAll("button,input")].filter(b=>b.getClientRects().length).every(b=>{
          const r=b.getBoundingClientRect();
          return r.left>=-1 && r.right<=innerWidth+1 && r.bottom<=innerHeight+1 && r.width>=40;
        })),"toolbar overflow "+width);
    }
    await page.keyboard.press("Escape");
    check(await $("#focusQuick").isHidden() && await $("#readingDock").isVisible(),"Escape");
  }finally{await page.context().setOffline(false);}
  return {quickOK:true};
}
