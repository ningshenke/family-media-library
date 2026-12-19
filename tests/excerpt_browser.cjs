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
  const selected=()=>$("#excerptWords mark").textContent();
  const length=()=>$("#excerptWords").evaluate(w=>Array.from(w.textContent).length);
  async function loadTo(n){
    for(let i=0;i<14 && await length()<n;i++){
      const count=await length();
      await $("#excerptScroll").evaluate(a=>a.scrollTop=a.scrollHeight);
      await page.waitForFunction(k=>Array.from(document.querySelector("#excerptWords").textContent).length>k,count);
    }
    check(await length()>=n,"not enough original text");
  }
  async function through(){
    // Measure the last whole glyph independently of the reader's binary search.
    const last=await $("#excerptScroll").evaluate(area=>{
      const bottom=area.getBoundingClientRect().bottom-1;
      const walk=document.createTreeWalker(document.getElementById("excerptWords"),NodeFilter.SHOW_TEXT);
      const r=document.createRange();
      let n=0;
      while(walk.nextNode()){
        let pos=0;
        for(const c of walk.currentNode.data){
          r.setStart(walk.currentNode,pos);pos+=c.length;r.setEnd(walk.currentNode,pos);
          if(r.getBoundingClientRect().bottom>bottom)return n;
          n++;
        }
      }
      return n;
    });
    await press("#excerptThrough");
    const count=Array.from(await selected()).length;
    check(count===last && count>4,"last full glyph "+JSON.stringify({last,count}));
    check(await $("#excerptPicker").evaluate(box=>box.scrollWidth<=box.clientWidth+1 &&
      [...box.querySelectorAll("button")].filter(b=>b.offsetWidth).every(b=>b.scrollWidth<=b.clientWidth+1)),
      "clipped controls");
  }
  async function tapGlyph(n,side){
    const pt=await $("#excerptWords").evaluate((words,{n,side})=>{
      const cursor=document.createRange(),area=document.getElementById("excerptScroll");
      const walk=document.createTreeWalker(words,NodeFilter.SHOW_TEXT);
      while(walk.nextNode()){
        const chars=Array.from(walk.currentNode.data);
        if(n>=chars.length){n-=chars.length;continue;}
        const i=chars.slice(0,n).join("").length;
        cursor.setStart(walk.currentNode,i);cursor.setEnd(walk.currentNode,i+chars[n].length);
        const box=area.getBoundingClientRect();
        area.scrollTop+=cursor.getBoundingClientRect().top-box.top-area.clientHeight*.5;
        const r=cursor.getBoundingClientRect();
        return [r.left+r.width*side,r.top+r.height*.5,chars[n]];
      }
    },{n,side});
    check(pt?.[2]==="🌙","expected emoji "+JSON.stringify(pt));
    await page.mouse.click(pt[0],pt[1]);
    const actual=Array.from(await selected());
    check(actual.length===n+1 && actual.at(-1)==="🌙","wrong tap "+JSON.stringify({n,pt,actual:actual.length}));
  }
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await press("#lastReading .primary");await $("#flowText").waitFor();
  const ink="#flowText [data-reading-note]";
  const start=await page.evaluate(()=>scrollY);
  await page.route("**/pages/2",route=>route.abort(),{times:1});
  await pick(0,"0002");await press("#selectionExtend");
  await $("#excerptScroll").evaluate(a=>a.scrollTop=a.scrollHeight);
  await $("#excerptMore").filter({hasText:"重试"}).waitFor();
  check(await selected()==="0002","failed read lost the start");
  await press("#excerptMore");await loadTo(501);
  await press("#excerptCancel");
  check(await page.evaluate(()=>scrollY)===start,"cancelled read moved the book");
  await pick(0,"0002");await press("#selectionExtend");await $("#excerptPicker[open]").waitFor();
  check(await selected()==="0002","initial quote");
  await through();await loadTo(1100);await tapGlyph(1086,.75);
  await press("#excerptLess");check((await selected()).endsWith("𠮷"),"previous glyph");
  await press("#excerptPlus");check((await selected()).endsWith("🌙"),"next glyph");
  await press("#excerptNote");
  check(Array.from(await $("#noteQuote").textContent()).length===1087,"note length");
  await $("#noteBody").fill("江上初晴");await press("#noteForm .primary");await $(ink).first().waitFor();
  check(await page.evaluate(()=>scrollY)===start,"modal scroll moved the book");
  await size(320,568);await pick(0,"0002");await press("#selectionExtend");
  await through();await loadTo(4096);await through();
  check(await length()===4096 && (await $("#excerptStatus").textContent()).includes("4096"),"selection limit");
  await page.keyboard.press("Escape");await $("#excerptPicker").waitFor({state:"hidden"});
  check(await page.evaluate(()=>scrollY)===start,"cancel moved the book");
  await size(390,844);await press("#toggleTools");await press("#downloadBook");
  await press("#pickByPage");await $("#first").fill("1");await $("#last").fill("5");await press("#download");
  const local=$("#books").getByRole("button",{name:"离线阅读",exact:true});
  await local.waitFor({timeout:17000});await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  try{
    await page.reload();await local.click();await idle();await $(ink).first().waitFor();
    await press("#openTypeset");await press("#switchFocus");
    await pick(0,"0007");await press("#selectionExtend");
    await loadTo(1930);
    check(await length()===1930 && (await $("#excerptStatus").textContent()).includes("下载"),"partial download boundary");
    await size(844,390);await through();await tapGlyph(1646,.25);
    await press("#excerptHighlight");
    await page.waitForFunction(async()=> (await list("notes",owner,current.id)).length===2);
    await size(390,844);await pick(0,"0007");await press("#selectionExtend");
    await loadTo(1700);await tapGlyph(1646,.75);await press("#excerptNote");
    check(Array.from(await $("#quote").textContent()).length===1647,"offline matching highlight");
    await $("#note").fill("离线长摘录");await press("#noteForm .primary");
    check(await page.evaluate(async()=>{
      const p=await one("positions",owner,current.id);
      return !p.page && !p.offset && !p.dirty && activePage.number===0;
    }),"offline excerpt moved reading position");
    await page.keyboard.press("Escape");await press("#back");await local.waitFor();
  }finally{await page.context().setOffline(false);}
  await $("#localFlags").waitFor({state:"hidden",timeout:19000});
  check(!errors.length,errors.join("\n"));
  return "excerptOK";
}
