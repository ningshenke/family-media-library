async page=>{
  const $=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async id=>{await idle();await $(id).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  await size(390,844);
  await $("name").fill("馆员");await $("password").fill(FIXTURE_PASSWORD);await click("enter");
  await click("lastReading .primary");await click("toggleTools");await click("openEdition");
  await page.waitForFunction(()=>typeof editionView!=="undefined" && editionView?.textMap);
  await idle();await page.waitForTimeout(320);
  const read=async(local=false)=>{
    await idle();await page.waitForTimeout(145);
    return page.evaluate(async local=>{
      const v=editionView,win=v.doc.defaultView;
      const saved=local?await one("positions",owner,current.id):await api("/books/"+reading.book.id);
      const range=v.doc.createRange();
      const bottom=win.innerHeight-(parseFloat(v.frame.style.clipPath.split(" ")[2])||0);
      let first,last,top,edge,at,letter=0,clipped=[];
      const walk=v.doc.createTreeWalker(v.doc.body,NodeFilter.SHOW_TEXT);
      while(walk.nextNode()){
        const node=walk.currentNode;
        let unit=0;
        for(const c of node.data){
          range.setStart(node,unit);unit+=c.length;range.setEnd(node,unit);
          if(/\s/u.test(c))continue;
          const r=range.getBoundingClientRect();
          if(r.width && r.height && r.bottom>0 && r.top<bottom){
            if(r.top<-.01 || r.bottom>bottom+.01)clipped.push([letter,r.top,r.bottom]);
            first??=letter;last=letter;top??=r.top;edge=r.bottom;
          }
          letter++;
        }
      }
      if(v.section===v.sections[0]){
        const txt=local?await indexedText(v,saved.page):(await api("/books/"+reading.book.id+"/pages/"+saved.page)).text;
        at=v.section.starts[saved.page-v.section.firstPage]+Array.from(txt).slice(0,saved.offset).filter(c=>!(/\s/u.test(c))).length;
      }
      const img=v.doc.images[0]?.getBoundingClientRect();
      const picture=img && img.bottom>0 && img.top<bottom ? [img.top,img.bottom] : [];
      return {section:v.sections.indexOf(v.section),first,last,at,top,edge,picture,clipped:clipped.slice(0,1),letter,revision:saved.revision,
        y:win.scrollY,h:win.innerHeight,bottom,mask:v.frame.style.clipPath};
    },local);
  };
  const turn=async(n,local=false,kind="key")=>{
    if(kind==="key")await page.keyboard.press(n===1?"PageDown":"PageUp");
    if(kind==="button")await click(n===1?"editionScreenNext":"editionScreenPrev");
    if(kind==="hardware")await page.evaluate(n=>readingGestures.textStep(n),n);
    return read(local);
  };
  const check=(ok,...data)=>{if(!ok)throw Error(JSON.stringify(data));};
  const cdp=await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  async function swipe(){
    const touch=(type,x)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x==null?[]:[{x,y:178}]});
    await touch("touchStart",288);
    for(let i=1;i<=5;i++)await touch("touchMove",288-i*46);
    await touch("touchEnd");
    await page.waitForTimeout(160);
    return read();
  }
  const results=[];
  for(const [w,h] of [[390,844],[320,568],[740,360]]){
    await size(w,h);await page.waitForTimeout(210);
    let start=await read();
    check(start.h>=h-105 && start.first===0 && !start.clipped.length,start);
    const pages=[start];
    let pictures=0;
    for(let n=0;n<32;n++){
      const x=n===0?await swipe():await turn(1,false,["hardware","button","key"][n%3]);
      const old=pages.at(-1);
      if(x.section!==0){
        check(old.last===old.letter-1,"section end",w,old);
        break;
      }
      if(x.picture.length) {
        pictures++;
        check(x.picture[0]>=0 && x.picture[1]<=x.bottom,"illustration",w,x);
      }
      check(!x.clipped.length && (x.first==null ? x.picture.length : x.first===old.last+1 && x.first===x.at),"turn",w,old,x);
      if(x.first==null)x.last=old.last;
      pages.push(x);
    }
    check(pictures===1 && pages.length<32 && start.letter===3428,"count",w,pictures,pages.length);
    const prev=await turn(-1,false,"button");
    check(prev.last===start.letter-1 && !prev.clipped.length,"back",w,prev);
    results.push([w,pages.length,prev.first]);
    await $("editionToc").selectOption({index:1});await idle();
    await $("editionToc").selectOption({index:0});await idle();
  }
  const open=async()=>{
    if(!await $("openEdition").isVisible())await click("toggleTools");
    await click("openEdition");await page.waitForFunction(()=>!!editionView?.pager);
  };
  await size(390,844);
  await page.waitForTimeout(220);
  // Simulate a newer progress write from a second device before the next turn.
  await page.evaluate(async()=>{
    const path="/books/"+reading.book.id, current=await api(path);
    await api(path+"/progress","PUT",{page:0,offset:3,revision:current.revision});
  });
  const conflict=await turn(1,false,"button");
  await $("editionWarning").waitFor();
  const ahead=await turn(1,false,"button");
  check(conflict.first>0 && ahead.first>conflict.first && ahead.at===3 && ahead.revision===conflict.revision,
    "a conflict must protect the other device without disabling paging",conflict,ahead);
  await click("editionClose");
  await page.waitForFunction(()=>reading?.savedOffset===3);
  await open();
  const restored=await read();
  check(restored.at===3 && !await $("editionWarning").isVisible(),"resume conflict",restored);
  const base=await turn(1,false,"button");
  const next=await turn(1,false,"hardware");
  check(base.last+1===next.first,"cross picture",base,next);
  await click("enterEditionFocus");
  const focus=await read();
  check(focus.h===844 && focus.first===next.first && !focus.clipped.length,"focus",focus,next);
  await size(740,360);await page.waitForTimeout(180);
  const wide=await read();
  check(wide.h===360 && wide.first<=next.first && wide.last>=next.first && !wide.clipped.length,"wide",wide,next);
  await size(390,844);await page.waitForTimeout(180);
  await page.keyboard.press("Escape");await idle();
  const back=await read();
  check(back.first===next.first && back.at===next.at && next.revision===back.revision,"resized",back,next);
  await click("editionClose");await open();
  const saved=await read();
  check(saved.first===next.first,"reopen",saved,next);
  await click("editionClose");if(!await $("downloadBook").isVisible())await click("toggleTools");
  await click("downloadBook");await $("withLayout").check();await click("download");
  const offline=$("books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  try{
    await page.context().setOffline(true);await page.reload();
    await offline.click();await idle();await open();
    const here=await read(true);
    const there=await turn(1,true,"button");
    check(here.last+1===there.first && there.first===there.at && !there.clipped.length,"offline",here,there);
    await click("editionClose");await open();
    const again=await read(true);
    check(again.first===there.first && again.first===again.at,"local reopen",again,there);
    await click("editionOptions");await $("editionTheme").selectOption("night");await click("editionOptions");
    const dark=await page.evaluate(()=>getComputedStyle(document.getElementById("editionStage")).backgroundColor);
    check(dark==="rgb(27, 32, 31)","night paper at clipped edge",dark);
    const prior=await turn(-1,true,"button");
    check(prior.last+1===again.first && !prior.clipped.length,"reverse",prior,again);
  }finally{await page.context().setOffline(false);}
  return {screensOK:results};
}
