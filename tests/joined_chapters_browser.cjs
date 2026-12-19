async page=>{
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async s=>{await idle();await $(s).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  const check=(ok,...why)=>{if(!ok)throw Error(JSON.stringify(why));};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(6500);
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
  await click("#lastReading .primary");await idle();
  const info=await page.evaluate(()=>api("/books/"+reading.book.id));
  const prefix=[0];
  for(const n of info.pageUnits)prefix.push(prefix.at(-1)+n);
  const options=async()=>{await click("#openTypeset");await click('[data-pane="turns"]');};
  const toggle=async()=>{await options();await click("#joinChapters");await click("#closeTypeset");};
  const originals=await page.evaluate(async count=>{
    const pages=[];
    for(let i=0;i<count;i++)pages.push((await api("/books/"+reading.book.id+"/pages/"+i)).text);
    return pages;
  },info.pages);
  const chars=Array.from(originals.join(""));
  const next=pos=>{while(pos<chars.length && /\s/u.test(chars[pos]))pos++;return pos;};
  const read=async(local=false)=>{
    await idle();await page.waitForTimeout(300);
    return page.evaluate(async({local,prefix})=>{
      const saved=local?await one("positions",owner,current.id):await api("/books/"+reading.book.id);
      const dock=document.getElementById("readingDock"),t=document.getElementById("text"),f=document.getElementById("flowText");
      const edge=dock.offsetHeight?dock.getBoundingClientRect().top:visualViewport.height+visualViewport.offsetTop;
      const mask=parseFloat(t.style.getPropertyValue("--partial-line"))||0;
      const top=visualViewport.offsetTop;
      const crop=f.getBoundingClientRect().bottom;
      const range=document.createRange();
      let i=prefix[saved.page],first,last,firstTop,savedTop,bottom,clipped,visible="",parts=0;
      for(const el of [t,...f.querySelectorAll(".screenPart")]){
        if(!el.offsetWidth)continue;
        parts++;
        const tree=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
        while(tree.nextNode()){
          const node=tree.currentNode;
          let k=0;
          for(const c of node.data){
            const pos=i++;
            range.setStart(node,k);k+=c.length;range.setEnd(node,k);
            if(/\s/u.test(c))continue;
            const rect=range.getBoundingClientRect(),limit=el===t?edge-mask:Math.min(crop,edge-mask);
            if(rect.width && rect.bottom>top && rect.top<limit){
              if(rect.top<top-.01 || rect.bottom>limit+.01)clipped??=[pos,rect.top,rect.bottom,limit];
              first??=pos;firstTop??=rect.top;last=pos;bottom=rect.bottom;
              if(pos===prefix[saved.page]+saved.offset)savedTop=rect.top;
              visible+=c;
            }
          }
        }
      }
      return {first,last,firstTop,savedTop,visible,clipped,space:edge-bottom,page:saved.page,offset:saved.offset,position:prefix[saved.page]+saved.offset,
        parts,mask,revision:saved.revision};
    },{local,prefix});
  };
  const turn=async (dir,local=false)=>{
    await page.keyboard.press(dir>0?"PageDown":"PageUp");
    return read(local);
  };
  const stats=({visible,...rest})=>rest;
  const whole=x=>{
    check(!x.clipped && x.first!=null && x.visible===chars.slice(x.first,x.last+1).join("").replace(/\s/gu,"") &&
      x.first===next(x.position),"partial or mislocated",stats(x));
  };
  const start=async()=>{
    await click("#openProgress");await click('[data-unit="page"]');
    await $(".journeyNumber").fill("1");await click(".journeyForm button");
  };
  async function cycle(local=false){
    const pages=[await read(local)];whole(pages[0]);
    check(!pages[0].first,"start",stats(pages[0]));
    while(pages.length<40 && next(pages.at(-1).last+1)<chars.length){
      const x=await turn(1,local),prior=pages.at(-1);
      whole(x);
      check(next(prior.last+1)===x.first,"gap",stats(prior),stats(x));
      pages.push(x);
    }
    check(next(pages.at(-1).last+1)===chars.length,"end",stats(pages.at(-1)));
    for(let i=pages.length-2;i>=0;i--){
      const x=await turn(-1,local);
      whole(x);
      check(x.first===pages[i].first && x.last===pages[i].last,"reverse",stats(pages[i]),stats(x));
    }
    return pages.map(stats);
  }
  // The short chapter fixture fits more than thirteen complete storage
  // pages on a phone. Verify the actual glyphs under both toolbar layouts.
  if(info.toc.length===74){
    const requests=[];
    page.on("request",r=>{
      if(r.url().endsWith("/offline/pages") && r.method()==="POST")
        requests.push(r.postDataJSON());
    });
    const filled=async(local=false)=>{
      await idle();
      await page.waitForFunction(()=>{
        const dock=document.getElementById("readingDock");
        const edge=dock.offsetHeight?dock.getBoundingClientRect().top:innerHeight;
        return document.querySelector("#flowText .screenPart:last-child")?.getBoundingClientRect().bottom>=edge;
      },null,{timeout:14000});
      const x=await read(local);whole(x);
      check(x.space<72 && x.visible.endsWith("小荷。"),"short chapter clipped or blank",stats(x));
      return x;
    };
    const move=async(dir,from,local=false)=>{
      await page.keyboard.press(dir>0?"PageDown":"PageUp");
      const x=await filled(local);
      const [a,b]=dir>0?[from,x]:[x,from];
      check(next(a.last+1)===b.first,"lost title or repeated line",stats(a),stats(b));
      return x;
    };
    await configure(15,1.55);await size(430,932);await start();
    await click("#openTypeset");await click("#switchFocus");
    const first=await filled();
    check(first.first===0 && first.last>=prefix[14]-1,"old thirteen-page cap",stats(first));
    const before=requests.length;
    let dropped=false;
    await page.route(url=>url.pathname.endsWith("/offline/pages"),r=>{
      dropped=true;
      return r.abort();
    },{times:1});
    const second=await move(1,first), third=await move(1,second);
    check(dropped && requests.slice(before).some(r=>r.previewNotes && r.pages.length===8),
      "missing grouped fetch or single-page fallback");
    await page.reload();await click("#lastReading .primary");
    const restored=await filled();
    check(restored.first===third.first && restored.revision===third.revision,"reload changed progress");
    const prior=await move(-1,restored);
    await move(-1,prior);
    await size(900,1350);await start();
    const tall=await filled();
    check(tall.first===0 && tall.last>=prefix[20]-1,"tall screen",stats(tall));
    await span(0,0,14,3);
    await click("#selectionNote");
    check(await $("#noteQuote").textContent()===chars.slice(0,prefix[14]+3).join(""),"long joined quote");
    await $("#noteBody").fill("十五章");await click("#noteForm .primary");
    const mark=$("#flowText .screenPart").nth(13).locator("[data-reading-note]").first();
    await mark.waitFor();
    // A fresh batch must include a note whose first character is before it.
    await page.reload();await click("#lastReading .primary");
    await mark.waitFor();await filled();
    await click("#toggleTools");await click("#downloadBook");await click("#download");
    const local=$("#books").getByRole("button",{name:"离线阅读",exact:true});
    await local.waitFor({timeout:20000});await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);
    try{
      await page.reload();await local.click();await mark.waitFor();
      const a=await filled(true);
      await move(-1,await move(1,a,true),true);
      await span(0,1,15,2,true);await click("#selectionNote");
      check(await $("#quote").textContent()===chars.slice(1,prefix[15]+2).join(""),"offline selection");
      await $("#note").fill("离线十六章");await click("#noteForm .primary");
      await page.waitForFunction(async()=> (await list("notes",owner,current.id)).some(n=>n.parts?.length===16));
      await click("#back");await local.waitFor();
    }finally{await page.context().setOffline(false);}
    await $("#localFlags").waitFor({state:"hidden",timeout:19000});
    check(!errors.length,errors);
    return "shortOK";
  }
  await $("#flowText .screenPart").nth(1).waitFor();
  const initial=await read();whole(initial);
  check(await $("#joinChapters").isChecked() && initial.parts>=3 && initial.space<40 &&
    initial.revision===info.revision,"default screen fill",stats(initial));
  await toggle();
  await page.reload();await click("#lastReading .primary");
  const before=await read();whole(before);
  check(before.parts===1 && before.space>500 && before.revision===initial.revision &&
    !await $("#joinChapters").isChecked(),"explicit chapter break after reload",stats(before));
  await page.route("**/api/v1/books/*/pages/1",r=>r.abort(),{times:1});
  await toggle();
  await $("#flowJump").filter({hasText:"重试"}).waitFor();
  await click("#flowJump");
  await $("#flowText .screenPart").nth(1).waitFor();
  const shown=await read();
  whole(shown);
  check(shown.parts>=3 && shown.space<40 && before.revision===shown.revision,"preview",stats(shown));
  await options();await click("#scrollReading");
  check(await $("#joinChapters").isDisabled() && await $("#joinChapters").isChecked(),"scroll preference");
  await click("#scrollReading");await click("#closeTypeset");
  const moved=await turn(1);whole(moved);
  check(moved.first===next(shown.last+1) && moved.page===2 && moved.offset>0,"third chapter",stats(moved));
  await page.reload();await click("#lastReading .primary");
  const resumed=await read();whole(resumed);
  check(resumed.first===moved.first && resumed.revision===moved.revision,"resume",stats(resumed));
  const previous=await turn(-1);whole(previous);
  check(!previous.first && previous.last===shown.last,"reconstruct after reopening",stats(previous));
  await toggle();
  check((await read()).parts===1,"turn joining off");
  await toggle();
  for(const [w,h] of [[390,844],[320,568],[740,360],[1200,830]]){
    await size(w,h);await page.waitForTimeout(230);await start();
    const screens=await cycle();
    for(const x of screens.slice(0,-1)){
      check(x.space<115,"unexpected gap",w,stats(x));
      check(!chars.slice(x.first,x.last+1).join("").trim().endsWith("过江"),"stranded title",w,stats(x));
    }
  }
  await size(390,844);await page.waitForTimeout(230);await start();
  await click("#openTypeset");await click("#switchFocus");
  await cycle();await page.keyboard.press("Escape");
  await $("#openTypeset").waitFor();
  // Use scalar offsets even on runs split into several marks by an earlier save.
  async function span(first,start,last,end,backwards=false){
    await page.evaluate(([first,start,last,end,backwards])=>{
      const blocks=[document.getElementById("text"),...document.querySelectorAll("#flowText .screenPart")];
      function point(index,offset){
        const walker=document.createTreeWalker(blocks[index],NodeFilter.SHOW_TEXT);
        while(walker.nextNode()){
          const n=walker.currentNode,chars=Array.from(n.data);
          if(offset<=chars.length)return [n,chars.slice(0,offset).join("").length];
          offset-=chars.length;
        }
        throw Error("Missing selection point");
      }
      const a=point(first,start),b=point(last,end);
      getSelection().setBaseAndExtent(...(backwards?b:a),...(backwards?a:b));
    },[first,start,last,end,backwards]);
    await $("#selectionNote").waitFor();
  }
  async function configure(font,leading){
    await click("#openTypeset");
    await $("#fontSizeRange").evaluate((el,v)=>{el.value=v;el.dispatchEvent(new Event("input",{bubbles:true}));},font);
    await click('[data-leading="'+leading+'"]');await click("#closeTypeset");
    await page.waitForTimeout(140);
  }
  // The second title takes several visual lines. A note splits its text
  // across three DOM nodes. The fifth title has a storage page to itself.
  await size(360,820);await configure(30,1.85);await start();
  const tall=await read();whole(tall);
  const title=info.toc[1].title,body=prefix[1]+Array.from(title).length+1;
  check(tall.last>=body,"missing first body line",stats(tall));
  await span(1,9,1,16);await click("#selectionNote");
  await $("#noteBody").fill("长章名");await click("#noteForm .primary");
  await $("#flowText [data-reading-note]").waitFor();
  const runs=$("#flowText .screenPart").first().locator(".chapterTitleRun");
  check(await runs.count()>=3 && (await runs.allTextContents()).join("")===title,"incomplete title");
  for(const h of [620,700,820]){
    await size(360,h);await page.waitForTimeout(180);
    const x=await read();whole(x);
    check(x.revision===tall.revision && (h<820?x.last===prefix[1]-1:x.last===tall.last),
      "split title or changed position",h,stats(x));
  }
  await size(360,620);await page.waitForTimeout(160);
  const nextTitle=await turn(1);whole(nextTitle);
  check(nextTitle.first===prefix[1] && nextTitle.last>=body,"lost chapter start",stats(nextTitle));
  await click("#text [data-reading-note] .chapterTitleRun");
  check(await $("#noteBody").inputValue()==="长章名","cannot open title note");
  await click("#cancelNote");
  const back=await turn(-1);whole(back);
  check(!back.first && back.last===prefix[1]-1,"reverse into title",stats(back));

  // A stored character can move horizontally after wrapping. It must
  // stay on the first whole row while changing font size or line height.
  await size(380,720);await configure(34,2.2);
  await click("#openProgress");await click('[data-unit="page"]');
  await $(".journeyNumber").fill("6");await click(".journeyForm button");
  await read();const ref=await turn(1);whole(ref);
  check(ref.page===5 && ref.offset>0,"no long paragraph",stats(ref));
  for(const [font,leading] of [[15,1.55],[24,1.85],[19,1.55],[34,2.2]]){
    await configure(font,leading);
    const x=await read();
    check(x.revision===ref.revision && x.position===ref.position && !x.clipped &&
      x.savedTop!=null && Math.abs(x.savedTop-x.firstTop)<2,"reflow at top",font,stats(x));
  }
  await size(390,844);await click("#openTypeset");await click("#resetType");await click("#closeTypeset");
  await start();await read();
  await span(0,prefix[1]-6,1,8);
  await click("#selectionNote");
  check(await $("#noteQuote").textContent()===chars.slice(prefix[1]-6,prefix[1]+8).join(""),"chapter quote");
  await $("#noteBody").fill("跨章摘记");await click("#noteForm .primary");
  const fragment=$("#flowText [data-reading-note]").first();
  await fragment.waitFor();
  await click("#toggleTools");await click("#downloadBook");await click("#download");
  const local=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await local.waitFor({timeout:15000});await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await local.click();await idle();
    await fragment.waitFor();await fragment.click();
    check(await $("#note").inputValue()==="跨章摘记","missing downloaded note");
    await click("#cancelNote");
    await cycle(true);
  }finally{await page.context().setOffline(false);}
  check(!errors.length,errors);
  return "joinedOK";
}
