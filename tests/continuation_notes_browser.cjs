async page=>{
  const $=s=>page.locator(s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const press=async s=>{await idle();await $(s).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.setDefaultTimeout(7000);
  async function pick(index,quote){
    const part=$("#flowText .screenPart").nth(index);
    await part.waitFor();
    await part.evaluate((block,quote)=>{
      if(getComputedStyle(block).userSelect==="none")throw Error("Selection disabled");
      let at=block.textContent.indexOf(quote),end=at+quote.length;
      if(at<0)throw Error("Missing quote");
      const range=document.createRange(),walk=document.createTreeWalker(block,NodeFilter.SHOW_TEXT);
      let started=false;
      while(walk.nextNode()){
        const n=walk.currentNode;
        if(!started && at<n.length){range.setStart(n,at);started=true;}
        if(end<=n.length){range.setEnd(n,end);break;}
        at-=n.length;end-=n.length;
      }
      if(range.toString()!==quote)throw Error("Wrong test range");
      const sel=getSelection();
      sel.removeAllRanges();sel.addRange(range);
    },quote);
    await $("#selectionNote").waitFor();
    check(await $("#selectionActions").evaluate(m=>m.getBoundingClientRect().bottom<=innerHeight &&
      m.scrollWidth<=m.clientWidth+1),"selection menu clipped");
  }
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
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await press("#lastReading .primary");await $("#flowText").waitFor();
  const pos=()=>page.evaluate(async()=>{
    const {page,offset,revision}=await api("/books/"+reading.book.id);
    return [page,offset,revision,scrollY,document.getElementById("flowText").getBoundingClientRect().top].join();
  });
  const start=await pos();
  const quote="001春风渡口🌙";
  await pick(0,quote);await press("#selectionPoint");
  await pick(0,quote);await press("#selectionHighlight");
  check(await pos()===start && await $("#status").isHidden(),"highlight banner moved the first line");
  const ink="#flowText [data-reading-note]";
  await press(ink);
  check(await $("#noteQuote").textContent()===quote,"wrong original text");
  await $("#noteBody").fill("下半屏");
  await press("#noteForm .primary");
  await pick(0,quote);await press("#selectionNote");
  check(await $("#noteBody").inputValue()==="下半屏","duplicate note");
  await press("#cancelNote");
  check(await pos()===start,"annotation advanced book");
  // Delay only the continuation annotations. New text remains selectable
  // and its existing highlight must not destroy a live native selection.
  let release;
  const held=new Promise(resolve=>release=resolve);
  await page.route("**/api/v1/me/annotations?*page=1",async route=>{
    await held;
    await route.continue();
  },{times:1});
  await page.reload();await press("#lastReading .primary");
  await pick(0,quote);
  check(!await $(ink).count(),"late highlight arrived too early");
  release();
  await page.waitForFunction(()=>bookNavigator.previewPage(1)?.notes?.length===1);
  check(await page.evaluate(()=>getSelection().toString())===quote,"lost selection during note fetch");
  await press("#clearSelection");await $(ink).waitFor();
  await size(970,1100);
  await $("#flowText .screenPart").nth(2).waitFor();
  const across="062春风渡口🌙000";
  await span(1,496,3,3,true);
  await press("#selectionHighlight");
  const fragments=$("#flowText .screenPart").nth(2).locator("[data-reading-note]");
  await fragments.waitFor();
  check((await $(ink).allTextContents()).slice(1).join("")===across,"incomplete cross-page highlight");
  await fragments.click();
  check(await $("#noteQuote").textContent()===across,"tail did not edit whole highlight");
  await $("#noteBody").fill("三页一条");
  await press("#noteForm .primary");
  await span(1,496,3,3);
  await press("#selectionNote");
  check(await $("#noteBody").inputValue()==="三页一条","range duplicated");
  await press("#cancelNote");
  await size(390,844);await press("#toggleTools");await press("#downloadBook");await press("#download");
  const local=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await local.waitFor({timeout:15000});await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await local.click();await idle();
    await $(ink).first().waitFor();
    check(await $(ink).first().textContent()===quote,"previous highlight missing");
    await span(0,4,1,3);
    await press("#selectionNote");
    check(await $("#quote").textContent()==="归途000","included control text in local quote");
    await $("#note").fill("跨页摘记");await press("#noteForm .primary");
    check(await $("#text [data-reading-note]").textContent()==="归途" &&
      await $(ink).first().textContent()==="000","missing local fragment");
    await $(ink).first().click();
    check(await $("#note").inputValue()==="跨页摘记","wrong local note opened from tail");
    await $("#note").fill("跨页离线编辑");await press("#noteForm .primary");
    await size(970,1100);
    await press("#openTypeset");await press("#switchFocus");
    await fragments.waitFor();
    check(await fragments.textContent()==="000","missing downloaded tail");
    await fragments.click();
    check(await $("#note").inputValue()==="三页一条","lost downloaded note");
    await $("#note").fill("三页同步");await press("#noteForm .primary");
    const another="002春风渡口🌙";
    await pick(2,another);await press("#selectionPoint");
    await pick(2,another);await press("#selectionNote");
    check(await $("#quote").textContent()===another,"wrong local quote");
    await $("#note").fill("离线标记");await press("#noteForm .primary");
    await $(ink).nth(1).waitFor();
    check(await $("#message").evaluate(m=>m.hidden),"duplicate offline notification");
    check(await page.evaluate(async()=>{
      const p=await one("positions",owner,current.id);
      return !p.page && !p.offset && !p.dirty && activePage.number===0;
    }),"offline mark moved reading position");
    await page.keyboard.press("Escape");await press("#back");await local.waitFor();
  }finally{await page.context().setOffline(false);}
  await $("#localFlags").waitFor({state:"hidden",timeout:19000});
  check(!errors.length,errors.join("\n"));
  return "notesOK";
}
