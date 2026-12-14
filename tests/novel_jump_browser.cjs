async page=>{
  const $=selector=>page.locator(selector);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  async function click(selector){await $(selector).click();await idle();}
  const checkpoint=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const input=$(".journeyNumber");
  const submit=async v=>{await input.fill(v);await click(".journeyForm button");};
  const unit=u=>click('[data-unit="'+u+'"]');
  function check(ok,message){if(!ok)throw Error(message);}
  async function surfaces(back){
    for(const [width,height] of [[320,568],[390,844],[568,320],[710,344],[1280,800]]){
      await page.setViewportSize({width,height});
      await click("#openProgress");
      const result=await page.evaluate(()=>{
        const s=document.querySelector("#readingSheet"), errors=[];
        const rect=s.getBoundingClientRect();
        if(s.scrollHeight>s.clientHeight+1 || s.scrollWidth>s.clientWidth+1)errors.push("overflow");
        for(const el of s.querySelectorAll("#progressPane :is(input,button)")){
          const b=el.getBoundingClientRect();
          if(!b.width)continue;
          const hit=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
          if(!el.contains(hit) || b.height<32)errors.push(el.id||el.className);
        }
        return {height:rect.height,errors};
      });
      check(!result.errors.length && (width!==710 || result.height<=240),width+" sheet "+JSON.stringify(result));
      check(await $(".journeyBack").isVisible()===back,"panel state");
      await page.keyboard.press("Escape");
      await $("#readingSheet").waitFor({state:"hidden"});
      check(await $("#undoJump").isVisible()===back,"dock state");
      check(await $("#readingDock").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        [...d.querySelectorAll("button")].every(b=>{
          const r=b.getBoundingClientRect();
          return !r.width || b.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
        })),"dock "+width);
    }
  }
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  const resume=async()=>{await $("#lastReading .currentChapter").waitFor();await click("#lastReading .primary");await $("#text").waitFor();await idle();};
  await resume();
  const start=await checkpoint();
  await page.mouse.move(164,320);await page.mouse.wheel(0,445);
  await page.waitForFunction(()=>scrollY>240 && reading.offset>0);
  await click("#openProgress");
  const track=await $(".journeyRange").boundingBox();
  await page.mouse.move(track.x+track.width*.66,track.y+track.height/2);
  await page.mouse.down();
  await page.mouse.move(track.x+track.width*.24,track.y+track.height/2,{steps:8});
  const scrolled=await checkpoint();
  check(scrolled.page===start.page && scrolled.offset>0,"manual scroll checkpoint");
  await page.mouse.up();await idle();
  check((await checkpoint()).page<100,"drag release");
  await click("#undoJump");
  const restored=await checkpoint();
  check(restored.page===start.page && restored.offset===scrolled.offset && await $("#undoJump").isHidden(),"restore manual scroll");
  for(let i=0;i<13;i++){
    await click("#openProgress");await click("#nextChapter");
  }
  for(let i=0;i<12;i++)await click("#undoJump");
  check(await $("#undoJump").isHidden() && (await checkpoint()).page===start.page+1,"bounded trail");
  await surfaces(false);
  const beforeInput=await checkpoint();
  await click("#openProgress");
  await unit("chapter");
  for(const bad of ["0","246","1e2","3.1","-1",""]){
    await submit(bad);
    check(await $("#jumpError").isVisible() && await input.getAttribute("aria-invalid")==="true","invalid "+bad);
  }
  await unit("percent");await submit("100.1");
  check(await $("#jumpError").isVisible() && (await checkpoint()).revision===beforeInput.revision,"percent overflow");
  await unit("chapter");await submit("８１");
  check((await checkpoint()).page===80,"full-width ordinal");
  await surfaces(true);
  await click("#openProgress");await unit("percent");await submit("13.25");
  const at=await checkpoint();
  check(at.pageUnits.slice(0,at.page).reduce((n,v)=>n+v,at.offset)===
    Math.round((at.pageUnits.reduce((n,v)=>n+v)-1)*.1325),"decimal percent");
  await click("#undoJump");
  check((await checkpoint()).page===80,"undo percent");
  await click("#openProgress");
  const range=$(".journeyRange"), prior=await range.inputValue();
  await range.focus();
  await range.evaluate(r=>{r.value="77";r.dispatchEvent(new Event("input"));});
  await page.keyboard.press("Escape");await range.dispatchEvent("change");
  check(await $("#readingSheet").isVisible() && prior===await range.inputValue(),"cancel preview");
  await page.keyboard.press("Escape");
  await page.evaluate(()=>api("/books/"+reading.book.id+"/progress","PUT",{page:4,offset:25,revision:reading.revision}));
  await click("#undoJump");
  const conflict=await checkpoint();
  check(conflict.page===4 && conflict.offset===25 && await page.evaluate(()=>reading.page)===80 &&
    await $("#undoJump").isVisible(),"stale online undo");
  await page.reload();await resume();
  check(await $("#undoJump").isHidden(),"reset after reload");
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();
    await click("#openProgress");await submit("81");
    await page.evaluate(()=>saveLocalPosition(owner,current.id,10,14,{gen:current.gen}));
    await click("#undoJump");
    const stored=await page.evaluate(()=>one("positions",owner,current.id));
    check(stored.page===10 && stored.offset===14 && await page.evaluate(()=>activePage.number)===80 &&
          await $("#undoJump").isVisible() && (await $("#text").innerText()).includes("第81章"),"stale offline undo");
  }finally{await page.context().setOffline(false);}
  return "jumpOK";
}
