async page=>{
  const $=sel=>page.locator(sel);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const press=async id=>{await idle();await $("#"+id).click();await idle();};
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  page.setDefaultTimeout(6000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await press("enter");
  const read=async()=>{
    await $("#books .volumeName:visible, #lastReading .primary:visible").first().click();
    await $("#text").waitFor();await idle();
  };
  await read();
  const progress=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const key=await page.evaluate(()=>reading.book.id);
  const quick=async local=>{
    const before=await page.evaluate(()=>scrollY);
    for(const [width,height] of [[320,568],[390,844],[610,360],[740,390],[980,760],[1160,720],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
      const slim=width<1160 && (height>460 || width<610);
      if(slim){
        const expand=$("#moreReading");
        check(await expand.isVisible(),"no toggle "+width);
        if(await expand.getAttribute("aria-expanded")==="true")await press("moreReading");
        const size=await $("#readingDock").boundingBox();
        check(size.height<=58 && await $("#previousScreen").isHidden() && await $("#searchInBook").isHidden(),
              "compact toolbar "+width+" "+size.height);
        const line=await page.evaluate(()=>scrollY);
        await press("moreReading");
        const tall=await $("#readingDock").boundingBox();
        check(tall.height<=112 && tall.height>size.height && await page.evaluate(()=>scrollY)===line,
              "expanded toolbar "+width+" "+tall.height);
      }
      const problem=await page.evaluate(()=>{
        const dock=document.getElementById("readingDock"),short=document.getElementById("readingShortcuts");
        if(dock.scrollWidth>dock.clientWidth+1 || document.documentElement.scrollWidth>innerWidth)return "overflow";
        if(innerHeight<=460 && dock.clientHeight>65)return "landscape toolbar";
        if(innerWidth>=1160 && short.getBoundingClientRect().right>document.getElementById("text").getBoundingClientRect().left)return "overlap";
        if(dock.classList.contains("compactReading")){
          const group=["openChapters","openProgress","openTypeset","toggleTools","moreReading","back"];
          const rect=id=>document.getElementById(id).getBoundingClientRect();
          if(group.some(id=>Math.abs(rect(id).bottom-rect("back").bottom)>2 || rect(id).width<43))
            return "main row";
          if(rect("previousScreen").right>rect("readingExtras").left+1 ||
             rect("nextScreen").left<rect("readingExtras").right-1 ||
             rect("nextScreen").bottom>rect("back").top)return "page controls out of place";
        }
        for(const id of ["back","searchInBook","enterReadingFocus","openProgress","openTypeset","toggleTools","previousScreen","nextScreen"]){
          const el=document.getElementById(id),r=el.getBoundingClientRect();
          if(r.width<36 || r.height<36 || !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)))return id;
        }
      });
      check(!problem,width+" "+problem);
    }
    check(before>0,"not reading mid-page");
    const y=await page.evaluate(()=>scrollY);
    await page.keyboard.press("Escape");
    check(await $("#searchInBook").isHidden() && await $("#moreReading").isVisible(),"escape did not fold");
    await page.mouse.click(195,390);await $("#searchInBook").waitFor({timeout:2100});
    await press("searchInBook");
    check(await $("#queryText").evaluate(n=>n===document.activeElement),"search focus");
    await page.keyboard.type("1/3");
    check(await $("#queryText").inputValue()==="1/3","typing intercepted");
    await press("closeActions");
    await page.keyboard.press("/");
    check(await $("#findText").evaluate(n=>n.open && !!n.closest("dialog[open]")),"keyboard shortcut");
    await press("returnTools");await press("closeActions");
    check(await page.evaluate(()=>scrollY)===y,"search moved text");
    await press("enterReadingFocus");
    check(!await $("#readingDock").isVisible(),"controls in focus mode");
    await page.keyboard.press("Escape");
    await $("#searchInBook").waitFor();
    if(local)check(!await $("#readAloud").isVisible(),"no offline browser voice");
  };
  await press("moreReading");await press("nextScreen");await quick(false);
  const initial=await progress();
  // Delay the real write. The voice should receive the sentence that is
  // visible now, even if the user opens narration during the debounce.
  let release;
  const pending=new Promise(r=>release=r);
  await page.route("**/books/"+key+"/progress",async r=>{await pending;await r.continue();},{times:1});
  const at=await page.evaluate(()=>{
    dispatchEvent(new WheelEvent("wheel",{deltaY:258}));scrollBy(0,258);
    const text=document.getElementById("text"),line=firstReadingLine(text),span=document.createRange();
    span.selectNodeContents(text);span.setEnd(line.startContainer,line.startOffset);
    document.getElementById("readAloud").click();
    return Array.from(span.toString()).length;
  });
  try{
    const state=await $("#speechTools").evaluate(n=>[n.open,n.inert,reading.offset,scrollY]);
    check(state[0] && state[1],"speech not waiting for scroll "+JSON.stringify([state,initial.offset,at,errors]));
    check(await $("#toolTitle").textContent()==="朗读设置" && !await $("#findText summary").isVisible(),"speech pane");
  }finally{release();}
  await page.waitForFunction(()=>!document.getElementById("speechTools").inert);
  const saved=await progress();
  check(at>initial.offset && saved.offset===at,"speech offset "+[at,saved.offset,initial.offset]);
  await press("returnTools");await $("#findText summary").waitFor();await press("closeActions");
  // Capture the first browser utterance without producing any audio.
  if(await $("#readAloud").isHidden())await press("moreReading");
  await press("readAloud");
  await page.waitForFunction(()=>document.getElementById("speechEngine").value==="browser");
  const expected=await page.evaluate(offset=>{
    window.speechSynthesis.speak=utterance=>{window.fixtureSpoken=utterance.text;};
    return Array.from(reading.text).slice(offset).join("").trimStart();
  },at);
  await press("speechStart");
  await page.waitForFunction(()=>window.fixtureSpoken);
  check(expected.startsWith(await page.evaluate(()=>window.fixtureSpoken)),"wrong first spoken passage");
  await press("speechStop");
  await press("back");await $("#collection").waitFor();
  check(!await $("#readingShortcuts").count(),"stale shortcuts");
  await read();
  check((await progress()).offset===at,"resume");
  await press("toggleTools");await press("downloadBook");await press("download");
  const local=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await local.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await local.click();await idle();
    await quick(true);
    const y=await page.evaluate(()=>scrollY);
    await page.mouse.move(182,261);await page.mouse.wheel(0,120);
    await page.waitForFunction(y=>scrollY>y && !document.getElementById("searchInBook").offsetHeight,y);
    await press("back");await local.waitFor();
    check(!await $("#readingShortcuts").count(),"stale offline shortcuts");
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors.join(" "));
  return {shortcutsOK:true,at};
}
