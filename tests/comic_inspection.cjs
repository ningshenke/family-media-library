async page=>{
  const id=s=>page.locator("#"+s);
  const assert=(ok,msg)=>{if(!ok)throw Error(msg);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const tick=()=>page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r()))));
  const cdp=await page.context().newCDPSession(page);
  const touch=(type,...points)=>cdp.send("Input.dispatchTouchEvent",{
    type:"touch"+type,touchPoints:points.map(([x,y],id)=>({x,y,id}))
  });
  const twice=async(x,y)=>{
    for(let i=0;i<2;i++){await touch("Start",[x,y]);await touch("End");}
  };
  const overlay=id("comicZoomDialog");
  const measure=()=>id("comicZoomArea").evaluate(el=>{
    const r=el.firstElementChild.getBoundingClientRect(),bounds=el.getBoundingClientRect();
    return {x:(bounds.left+el.clientWidth/2-r.left)/r.width,y:(bounds.top+el.clientHeight/2-r.top)/r.height,
      left:r.left,top:r.top,width:r.width,height:r.height};
  });
  const near=(a,b)=>Math.abs(a-b)<.006;
  const saved=()=>page.evaluate(async()=>{
    const state=await api("/books/"+reading.book.id);
    return [state.revision,state.page,state.imageY,document.querySelector("#position").textContent].join("|");
  });
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await id("enter").click();
  await id("lastReading").getByRole("button",{name:"继续阅读",exact:true}).click();
  const panel=id("comicSurface").locator("img");
  await panel.waitFor();await idle();
  const before=await saved();
  const original=await panel.evaluate(img=>{
    const r=img.getBoundingClientRect(),w=r.height*img.naturalWidth/img.naturalHeight;
    return {x:.5+(257-r.left-r.width/2)/w,y:(315-r.top)/r.height};
  });
  await cdp.send("Emulation.setTouchEmulationEnabled",{enabled:true,maxTouchPoints:5});
  await twice(257,315);
  await overlay.waitFor({timeout:4200});
  const first=await measure();
  assert(await id("comicScale").innerText()==="200%" && near((257-first.left)/first.width,original.x) &&
    near((315-first.top)/first.height,original.y),"lost letterboxed panel at double tap "+JSON.stringify(first));
  await touch("Start",[150,380],[250,380]);
  await touch("Move",[125,380],[275,380]);await touch("End");await tick();
  const pinched=await measure();
  assert(near(pinched.width/first.width,1.5) && near((200-first.left)/first.width,(200-pinched.left)/pinched.width),
    "pinch moved the subject "+JSON.stringify(pinched));
  await touch("Start",[150,280]);await touch("Move",[214,365]);await touch("End");await tick();
  const pan=await measure();
  assert(pan.x<pinched.x-.04 && pan.y<pinched.y-.02,"pan failed");
  for(const [width,height] of [[844,390],[320,568],[390,844]]){
    await page.setViewportSize({width,height});await tick();
    const after=await measure();
    assert(near(after.x,pan.x) && near(after.y,pan.y),"rotation moved the subject "+JSON.stringify({pan,after}));
    assert(await overlay.evaluate(el=>el.querySelector(".zoomBar").scrollWidth<=el.clientWidth &&
      document.getElementById("comicClose").getBoundingClientRect().bottom<=innerHeight),"clipped actions");
  }
  await twice(210,375);await overlay.waitFor({state:"hidden",timeout:3000});
  await page.waitForTimeout(390);
  assert(await saved()===before,"double tap turned or saved an image page");
  await id("comicIssue").click();
  await page.locator('.issueTiles [data-number="2"]').click();
  await id("pdfScroll").locator("canvas:not([data-loading])").waitFor();
  await idle();
  await id("enterReadingFocus").click();
  await page.waitForTimeout(320);
  const source=id("pdfScroll").locator("canvas:not([data-loading])");
  await source.waitFor();
  const pdf=await saved(), paper=await source.boundingBox();
  await twice(292,385);await overlay.waitFor({timeout:3200});
  const detail=await measure();
  assert(near((292-detail.left)/detail.width,(292-paper.x)/paper.width) &&
      near((385-detail.top)/detail.height,(385-paper.y)/paper.height),"wrong PDF region");
  await page.waitForFunction(()=>{
    const c=document.querySelector("#comicZoomArea canvas"),s=document.querySelector("#pdfScroll canvas");
    return c && c.width>s.width && c.getContext("2d").getImageData(c.width/2,c.height/2,1,1).data[3]===255;
  },null,{timeout:4500});
  await page.keyboard.press("Escape");await tick();
  assert(await saved()===pdf && await page.evaluate(()=>readingGestures.focused()),"Escape left original page");
  await cdp.detach();await page.keyboard.press("Escape");
  await id("comicSeek").click();
  await id("pdfZoom").selectOption("1.5");await idle();
  await id("comicDismiss").click({position:{x:4,y:100}});
  await id("pdfScroll").evaluate(v=>v.scrollTo(70,76));await tick();
  const scroll=()=>id("pdfScroll").evaluate(v=>[v.scrollLeft,v.scrollTop].join());
  const previous=await scroll();
  await page.mouse.dblclick(206,351);await overlay.waitFor();
  await id("comicScale").click();await id("comicClose").click();await tick();
  assert(previous!=="0,0" && await scroll()===previous && await id("pdfZoom").inputValue()==="1.5" &&
    await saved()===pdf,"inspection disturbed PDF scroll, preset or page");
  assert(!errors.length,errors.join(","));
  return "inspectionOK";
}
