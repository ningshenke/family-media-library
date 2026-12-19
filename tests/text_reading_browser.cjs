async page=>{
  const $=selector=>page.locator(selector);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  async function click(selector){await $(selector).first().click();await idle();}
  function check(ok,message){if(!ok)throw Error(message);}
  async function visible(selector="#text"){
    return page.evaluate(selector=>{
      const text=document.querySelector(selector);
      const bottom=document.querySelector("#readingDock").getBoundingClientRect().top;
      const caret=document.createRange(), chars=[];
      const nodes=document.createTreeWalker(text,NodeFilter.SHOW_TEXT);
      let base=0;
      while(nodes.nextNode()){
        const node=nodes.currentNode;
        let at=0;
        for(const char of node.data){
          caret.setStart(node,at);at+=char.length;caret.setEnd(node,at);
          const rect=caret.getBoundingClientRect();
          if(rect.top>=0 && rect.bottom<=bottom && rect.width>0)chars.push(base);
          base++;
        }
      }
      return [chars[0],chars.at(-1)];
    },selector);
  }
  async function checkLargeType(offline){
    await page.setViewportSize({width:650,height:300});
    await click("#openTypeset");
    await $("#fontMore").evaluate(button=>{for(let i=0;i<14;i++)button.click();});
    check(await $("#fontValue").innerText()==="34","maximum size");
    await click("#closeTypeset");
    const read=async()=>{
      const [first,last]=await visible();
      const state=await page.evaluate(async offline=>{
        const saved=offline?await one("positions",owner,current.id):await api("/books/"+reading.book.id);
        return {page:saved.page,offset:saved.offset,text:document.querySelector("#text").textContent};
      },offline);
      check(first!=null && first===state.offset,
        "first complete character "+first+" differs from checkpoint "+state.page+"/"+state.offset);
      return {...state,first,last};
    };
    const gap=(a,b)=>Array.from(a.text).slice(a.last+1,b.first).join("").trim();
    let prev=await read(), crossed=false;
    for(let i=0;i<45;i++){
      const [,through]=await visible("#flowText");
      await click("#nextScreen");
      const next=await read();
      if(next.page!==prev.page){
        const unshown=Array.from(next.text).slice((through??-1)+1,next.first).join("").trim();
        check(next.page===1 && next.first>(through??-1) && !unshown && !gap(prev,{first:Infinity}),"missed page end");
        crossed=true;break;
      }
      check(next.last>prev.last && !gap(prev,next),"missed or repeated text at "+prev.last);
      prev=next;
    }
    check(crossed,"never reached second page");
    await click("#previousScreen");
    let tail=await read();
    check(tail.page===0 && !gap(tail,{first:Infinity}),"reverse turn missed page end");
    for(let i=0;i<4;i++){
      await click("#previousScreen");
      const back=await read();
      check(back.first<tail.first && !gap(back,tail),"reverse skipped text at "+tail.first);
      tail=back;
    }
    await click("#openTypeset");
    await $("#fontLess").evaluate(button=>{for(let i=0;i<14;i++)button.click();});
    await click("#closeTypeset");
    await page.setViewportSize({width:320,height:568});
    await click("#openProgress");await click('[data-unit="page"]');
    await $(".journeyNumber").fill("1");await click(".journeyForm button");
  }
  await page.setViewportSize({width:360,height:650});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await $("#books .volumeName").click();
  await $("#text").waitFor();await idle();
  check(!await $("#chapter").isVisible(),"duplicate title above text");
  // Select across two paragraphs after an astral character. DOM offsets
  // count UTF-16 units, whereas server positions count Unicode scalars.
  check(await page.evaluate(()=>{
    const article=document.getElementById("text");
    if(article.textContent!==reading.text)return false;
    const walker=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
    let from,to;
    while(walker.nextNode()){
      if(!from && walker.currentNode.data.includes("🌙"))from=walker.currentNode;
      else if(from && walker.currentNode.data.includes("第1行")){to=walker.currentNode;break;}
    }
    if(!from || !to)return false;
    const range=document.createRange();
    range.setStart(from,from.data.indexOf("🌙")+2);
    range.setEnd(to,to.data.indexOf("第1行")+3);
    const selection=getSelection();
    selection.removeAllRanges();selection.addRange(range);
    const actual=originalSelection(article,reading.text,reading.page);
    selection.removeAllRanges();
    return actual && actual.quote===range.toString() &&
      actual.offset===Array.from(reading.text.split("🌙")[0]).length+1 &&
      actual.endOffset-actual.offset===Array.from(actual.quote).length;
  }),"paragraph styling changed the source selection");
  await click("#openTypeset");
  for(const [width,height] of [[390,800],[320,568],[650,360]]) {
    await page.setViewportSize({width,height});
    check(await $("#readingSheet").evaluate(sheet=>{
      const last=document.getElementById("switchFocus").getBoundingClientRect();
      const top=sheet.getBoundingClientRect().top;
      return sheet.scrollWidth<=sheet.clientWidth && last.bottom<=innerHeight+1 && last.height>=42 &&
        top>=innerHeight*(innerHeight>=550 ? .40 : .25);
    }),"Controls clipped at "+width);
  }
  await page.setViewportSize({width:360,height:650});
  await click("#closeTypeset");
  await click("#moreReading");
  const [,last]=await visible();
  await click("#nextScreen");
  const [start,end]=await visible();
  check(start>last && end>start && await page.evaluate(([last,start])=>
    !Array.from(reading.text).slice(last+1,start).join("").trim(),[last,start]),"first screen skipped or repeated");
  const saved=await page.evaluate(()=>api("/books/"+reading.book.id));
  check(saved.page===0 && saved.offset>0 && saved.offset<=start,"lost the first visible line");
  await click("#openTypeset");
  await click("[data-paper=night]");await click("#fontMore");
  await click("[data-face=sans]");await click('[data-leading="2.2"]');
  await click("#moreType");await click('[data-inset="7"]');
  await click('[data-gap="0.8"]');await click('[data-tracking="0.1"]');await click('[data-indent="2"]');
  await click("#closeTypeset");
  check(await page.evaluate(()=>{
    const highlight=document.querySelector("#text .ink-amber");
    return highlight && highlight.textContent===reading.annotations[0].quote && highlight.querySelector(".paraStart")!==null;
  }),"reflow changed a multi-paragraph highlight");
  const [from,to]=await visible();
  check(from<=start+13 && to>start,"lost anchor after reflow");
  check(await page.evaluate(()=>reading.offset)===saved.offset,"settings overwrote the saved position");
  await page.keyboard.press("PageDown");await idle();
  check(await page.evaluate(()=>reading.page===0 && reading.offset)>saved.offset,"keyboard skipped an entire page");
  const checkpoint=await page.evaluate(()=>api("/books/"+reading.book.id));
  const atTop=selector=>page.waitForFunction(selector=>{
    const r=document.querySelector(selector)?.getBoundingClientRect();
    return r && r.top>=-1 && r.top<52;
  },selector,{timeout:4000});
  await page.reload();
  await $("#lastReading").getByRole("button",{name:"继续阅读",exact:true}).click();
  await idle();await atTop("#text .passageFocus");
  const reopened=await page.evaluate(()=>api("/books/"+reading.book.id));
  check(reopened.offset===checkpoint.offset && reopened.revision===checkpoint.revision,"resume rewrote the anchor");
  for(const [width,height] of [[720,360],[360,650]]){
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))));
    await atTop("#text .passageFocus");
  }
  await click("#openProgress");
  check(await $("#previousChapter").isDisabled(),"unexpected previous chapter");
  await $(".journeyRange").evaluate(el=>{el.value="95";el.dispatchEvent(new Event("input"));});
  check((await $("#chapterPreview").innerText()).includes("归来") &&
    await page.evaluate(()=>reading.offset)===checkpoint.offset,"slider preview wrote a new location");
  await $(".journeyRange").dispatchEvent("pointercancel");
  check((await $("#chapterPreview").innerText()).includes("潮生"),"stale slider preview");
  await click("#nextChapter");
  check((await $("#text").innerText()).includes("渡月"),"next chapter");
  await click("#openProgress");await click("#previousChapter");
  check(await page.evaluate(()=>reading.page===0 && reading.offset===0),"previous chapter");
  await click("#openChapters");
  await $("#filterChapter").fill("渡月");await click("#chapterRows button");
  check((await $("#text").innerText()).includes("渡月"),"incorrect chapter");
  await click("#openChapters");await $("#filterChapter").fill("归来");
  await click("#lookInBook");
  check(await $("#queryText").inputValue()==="归来","lost query");
  await click("#textQuery button");await click("#matches button");
  await page.waitForFunction(()=>document.querySelector("#text mark")?.textContent.includes("归来"));
  await page.setViewportSize({width:320,height:568});
  await click("#openProgress");
  check(await page.evaluate(()=>document.querySelector("#readingSheet").scrollWidth<=innerWidth),"dialog overflow");
  await click('[data-unit="percent"]');await $(".journeyNumber").fill("40");
  await click(".journeyForm button");
  check(Math.abs(parseFloat(await $("#openProgress").innerText())-40)<.2,"inexact percentage");
  await click("#openProgress");await click('[data-unit="page"]');
  await $(".journeyNumber").fill("1");await click(".journeyForm button");
  check(await page.evaluate(()=>reading.page===0 && reading.offset===0),"page number jump");
  await checkLargeType(false);
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const offline=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await offline.waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await offline.click();await idle();
    await $("#readingDock").waitFor();
    check(await page.evaluate(()=>document.documentElement.dataset.readingTheme==="night" &&
      document.querySelector("#text").dataset.face==="sans" &&
      getComputedStyle(document.querySelector("#text")).fontSize==="20px" &&
      parseFloat(getComputedStyle(document.querySelector("#text")).letterSpacing)===2 &&
      document.querySelector("#text .paraIndent").getBoundingClientRect().width>=39),"layout not restored offline");
    await checkLargeType(true);
    await click("#moreReading");
    await click("#nextScreen");
    check(await page.evaluate(async()=>{
      const p=await one("positions",owner,current.id);
      return p.page===0 && p.offset>0 && p.dirty;
    }),"offline screen turn missing from device database");
    const point=await page.evaluate(()=>offlineOffset);
    await page.reload();await offline.click();await idle();await atTop("#text .focus");
    check(await page.evaluate(()=>offlineOffset)===point,"offline restart lost the position");
    await click("#openProgress");await click("#nextChapter");
    check((await $("#text").innerText()).includes("渡月"),"offline next chapter");
    await click("#openChapters");await $("#filterChapter").fill("3");await click("#chapterRows button");
    check((await $("#text").innerText()).includes("归来"),"offline chapter lookup");
    await click("#openTypeset");await click("#resetType");await click("#switchFocus");
    check(await page.evaluate(()=>document.documentElement.dataset.readingFocus==="page"),"focus shortcut");
    await page.keyboard.press("Escape");await click("#back");
    check(!await $("#readingDock").isVisible(),"reading toolbar leaked onto the shelf");
  }finally{await page.context().setOffline(false);}
  // Await the IndexedDB transaction itself. An async predicate can return
  // a Promise before the stored position is acknowledged.
  await page.evaluate(async()=>{
    const end=performance.now()+20000;
    while(performance.now()<end){
      const points=await list("positions",owner);
      if(points.some(p=>p.page>0 && !p.dirty && !p.conflict))return;
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error("Offline position not acknowledged");
  });
  check(await $("#readingDock").isHidden(),"scroll state leaked into the shelf");
  return {layoutRestored:true};
}
