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
  await click('#watchShelfCards [data-kind="music"]');
  await page.waitForFunction(()=>{
    const a=document.querySelector("#audioSurface audio");
    return a && !a.paused && a.readyState>=2;
  });
  await click("#audioClose");await $("#miniPlayer").waitFor();
  await click("#lastReading .primary");await $("#flowText").waitFor();
  async function resize(cover,pan=0,event="resize"){
    await page.evaluate(({cover,pan,event})=>{
      const view=visualViewport;
      for(const [name,value] of Object.entries({height:innerHeight-cover,offsetTop:pan})){
        if(cover)Object.defineProperty(view,name,{value,configurable:true});
        else delete view[name];
      }
      view.dispatchEvent(new Event(event));
    },{cover,pan,event});
    await page.waitForTimeout(150);
  }
  const bounds=()=>page.evaluate(()=>{
    const rect=id=>document.getElementById(id).getBoundingClientRect();
    const live=id=>{
      const b=rect(id);
      return document.getElementById(id).contains(document.elementFromPoint(b.left+b.width/2,b.top+b.height/2));
    };
    const dock=rect("readingDock"),mini=rect("miniPlayer");
    return {width:innerWidth,bottom:visualViewport.height+visualViewport.offsetTop,
      dock:[dock.top,dock.bottom],mini:[mini.top,mini.bottom],hit:live("openProgress")&&live("miniToggle"),
      mask:getComputedStyle(document.getElementById("readingDock"),"::before").height};
  });
  const info=await page.evaluate(()=>api("/books/"+reading.book.id));
  const prefix=[0];
  for(const n of info.pageUnits)prefix.push(prefix.at(-1)+n);
  const start=async()=>{
    await click("#openProgress");await click('[data-unit="page"]');
    await $(".journeyNumber").fill("1");await click(".journeyForm button");
  };
  const visible=async()=>{
    await idle();await page.waitForTimeout(230);
    const screen=await page.evaluate(({prefix})=>{
      const bar=document.getElementById("readingDock");
      const edge=bar.offsetHeight ? bar.getBoundingClientRect().top : visualViewport.offsetTop+visualViewport.height;
      const text=document.getElementById("text"),range=document.createRange();
      const mask=parseFloat(text.style.getPropertyValue("--partial-line"))||0;
      let at=prefix[reading.page],first,last,bottom;
      for(const block of [text,document.getElementById("flowText")]){
        if(!block.offsetWidth)continue;
        const walker=document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
        while(walker.nextNode()){
          const node=walker.currentNode;
          let i=0;
          for(const c of node.data){
            range.setStart(node,i);i+=c.length;range.setEnd(node,i);
            const rect=range.getBoundingClientRect();
            if(rect.width && rect.top>=visualViewport.offsetTop && rect.bottom<=edge-mask){
              first??=at;last=at;bottom=rect.bottom;
            }
            at++;
          }
        }
      }
      return {first,last,space:edge-bottom,edge,mask};
    },{prefix});
    check(screen.space>=0 && screen.space<48,"incomplete screen "+JSON.stringify(screen));
    return screen;
  };
  async function controls(){
    const r=await bounds();
    check(r.hit && r.mini[1]<=r.bottom && r.bottom-r.mini[1]<=18 &&
          r.dock[1]<=r.mini[0] && r.mini[0]-r.dock[1]<=10,
          "clipped or detached player "+JSON.stringify(r));
  }
  async function cycle(){
    const before=await visible();
    await page.keyboard.press("PageDown");
    const after=await visible();
    check(after.first===before.last+1,"skipped text "+JSON.stringify([before,after]));
    await page.keyboard.press("PageUp");
    const back=await visible();
    check(back.first===before.first && back.last===before.last,"back "+JSON.stringify([before,back]));
    return back;
  }
  for(const [w,h,c,p] of [[390,844,120,0],[620,800,122,38],[625,815,0,0],[740,360,86,5],[920,750,62,0]]){
    await size(w,h);await resize(c,p);await start();
    await page.keyboard.press("PageDown");await idle();
    await controls();await cycle();
    if(c){await resize(c,0,"scroll");await controls();}
    await resize(0);
  }
  await size(390,844);await start();await page.keyboard.press("PageDown");
  await resize(105);await controls();
  await click("#miniToggle");
  check(await page.evaluate(()=>document.querySelector("#audioSurface audio").paused),"pause");
  await click("#miniToggle");await click("#openTypeset");await click("#switchFocus");
  check(!await $("#miniPlayer").isVisible(),"player over focused page");
  await cycle();
  await page.keyboard.press("Escape");
  await controls();
  const small=await visible();
  await click("#miniStop");await $("#miniPlayer").waitFor({state:"hidden"});
  const large=await cycle();
  check(large.first===small.first && large.last>small.last && large.edge-small.edge>=60,
    "space not reclaimed "+JSON.stringify([small,large]));
  check(!errors.length,errors.join(", "));
  return {musicScreensOK:true};
}
