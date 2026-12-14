async page=>{
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"),null,{timeout:8000});
  const click=async l=>{await idle();await l.click({timeout:4500});await idle();};
  const press=s=>click(id(s));
  const check=(value,msg)=>{if(!value)throw Error(msg);};
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  const focused=()=>page.evaluate(()=>document.documentElement.dataset.readingFocus==="page");
  const ink=id("text").locator("[data-reading-note]");
  const menu=id("selectionActions");
  const pick=async (value,occurrence=1,bottom=false)=>{
    const rect=await id("text").evaluate((a,{value,occurrence,bottom})=>{
      const chars=a.textContent;
      let i=-1;
      for(let k=0;k<occurrence;k++){
        i=chars.indexOf(value,i+1);
        if(i<0)throw Error("Missing phrase");
      }
      const range=document.createRange();
      const point=(offset,fn)=>{
        const walk=document.createTreeWalker(a,NodeFilter.SHOW_TEXT);
        while(walk.nextNode()){
          const t=walk.currentNode;
          if(offset<=t.length){range[fn](t,offset);return;}
          offset-=t.length;
        }
        throw Error("Range beyond page");
      };
      point(i,"setStart");point(i+value.length,"setEnd");
      const r=range.getBoundingClientRect();
      if(bottom)scrollBy(0,r.bottom-innerHeight+24);
      else if(r.bottom>innerHeight-80 || r.top<10)scrollBy(0,r.top-innerHeight*.38);
      const selection=getSelection();selection.removeAllRanges();selection.addRange(range);
      return range.getBoundingClientRect().toJSON();
    },{value,occurrence,bottom});
    await menu.waitFor({timeout:3500});
    const bounds=await menu.boundingBox();
    const view=page.viewportSize();
    check(bounds && bounds.y>=0 && bounds.x>=0 && bounds.x+bounds.width<=view.width+1 &&
      bounds.y+bounds.height<=view.height && (bounds.y>=rect.bottom || bounds.y+bounds.height<=rect.top),
      "Menu covers text "+JSON.stringify({rect,bounds}));
    check(await menu.evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Menu clipped");
  };
  const tools=async()=>{
    if(!await id("toggleTools").isVisible()){
      await page.mouse.click(186,315);
      await id("toggleTools").waitFor({timeout:2300});
    }
    await press("toggleTools");
  };
  const flow=async local=>{
    const quote=local?"晚风拂过水面":"第2行，灯影🌙";
    const note=local?"离线水面":"看见了月亮";
    const index=local?3:1;
    const editor=id(local?"editor":"noteEditor");
    const body=id(local?"note":"noteBody");
    const tone=local?"pink":"blue";
    await tools();await press("toolFocus");
    await id("readingDock").waitFor({state:"hidden",timeout:5800});
    check(await focused(),"Not in focus");
    await pick("第1行");
    await page.keyboard.press("Escape");
    check(await focused() && !await menu.isVisible(),"Escape exited reading");
    await pick(quote,index);await press("selectionHighlight");
    const mark=ink.filter({hasText:quote});
    await mark.first().waitFor({timeout:3000});
    check(!await editor.isVisible() && await focused() && await mark.count()===1,"Highlight");
    await click(mark);
    check(await editor.isVisible() && await id(local?"quote":"noteQuote").innerText()===quote,"Editor quote");
    await body.fill(note);
    await id(local?"tags":"noteTags").fill("夜航，灯光");
    const palette=editor.locator(".notePalette");
    await click(palette.locator('[data-ink="'+tone+'"]'));
    check(await palette.locator('[aria-pressed=true]').getAttribute("data-ink")===tone,"Palette");
    for(const [width,height] of [[320,568],[844,390],[1000,740],[390,844]]){
      await page.setViewportSize({width,height});
      check(await editor.evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        d.getBoundingClientRect().bottom<=innerHeight+1 &&
        [...d.querySelectorAll(".notePalette button")].every(b=>b.scrollWidth<=b.clientWidth+1)),"Editor overflow at "+width);
    }
    await click(id("noteForm").locator(".primary"));
    check(!await editor.isVisible() && (await mark.getAttribute("class")).includes(tone),"Lost color");
    await pick(quote,index);await press("selectionHighlight");
    check(await body.inputValue()===note && await editor.isVisible(),"Repeated highlight overwrote note");
    await press("cancelNote");
    await page.setViewportSize({width:320,height:568});
    await pick("第26行",1,true);await press("clearSelection");
    await page.setViewportSize({width:390,height:844});
    await tools();
    const section=id(local?"localPageNotes":"pageNotes");
    await click(section.locator("summary"));
    const row=section.locator(local?".card":".noteRow").filter({hasText:note});
    await click(local?row.getByRole("button",{name:"回到原文"}):row.locator(".resultButton"));
    check(await focused() && !await id("readerActions").isVisible(),"Jump did not uncover reader");
    const actual=await id("text").evaluate((a,local)=>{
      const mark=a.querySelector(local?".focus":".passageFocus");
      if(!mark)return null;
      const prefix=document.createRange();prefix.selectNodeContents(a);prefix.setEndBefore(mark);
      const box=mark.getBoundingClientRect();
      return {quote:mark.textContent,offset:Array.from(prefix.toString()).length,visible:box.top>=0 && box.bottom<=innerHeight-66};
    },local);
    check(actual?.visible && actual.quote===quote,"Return lost selection "+JSON.stringify(actual));
    await tools();await press("toolFocus");
    return actual.offset;
  };
  let stage="online";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    check(!await id("arrivals").isVisible(),"Single title repeated on shelf");
    await click(id("books").getByRole("button",{name:"阅读",exact:true}));
    const online=await flow(false);
    stage="download";
    await tools();await press("downloadBook");await press("download");
    const read=id("books").getByRole("button",{name:"离线阅读",exact:true});
    await read.waitFor({timeout:10000});await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);await page.reload();
    stage="offline";await click(read);
    const offline=await flow(true);
    check(offline>online && await page.evaluate(async expected=>(await one("positions",owner,current.id)).offset===expected,offline),
      "Wrong offline checkpoint");
    await tools();await press("toolLeave");await read.waitFor();
    stage="reconnect";
    await page.context().setOffline(false);
    await id("localFlags").waitFor({state:"hidden",timeout:19000});
    check(!errors.length,errors.join(","));
    return "focusNotesOK";
  }catch(e){
    throw Error(stage+" "+e.message.slice(0,270)+" "+errors.join(",").slice(0,135));
  }finally{await page.context().setOffline(false);}
}
