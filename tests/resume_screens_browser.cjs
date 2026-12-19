async page=>{
  const $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const idle=()=>page.waitForFunction(()=>document.body && !document.body.hasAttribute("aria-busy"));
  const size=(width,height)=>page.setViewportSize({width,height});
  const failures=[];
  page.on("pageerror",err=>failures.push(err.message));
  await size(390,844);
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await $("#enter").click();
  await $("#lastReading .primary").click();await $("#text").waitFor();
  const saved=()=>page.evaluate(()=>api("/books/"+reading.book.id));
  const snap=async()=>{
    await idle();
    // The middle of this chapter always has more text below the dock.
    // A four-character storage page can arrive before its continuation.
    // Measure after the text covers the screen, even on a cold second device.
    await page.waitForFunction(()=>{
      const bottom=document.getElementById("readingDock").getBoundingClientRect().top;
      const range=document.createRange();
      return ["text","flowText"].some(id=>{
        const el=document.getElementById(id);
        if(!el.offsetWidth)return false;
        range.selectNodeContents(el);
        return range.getBoundingClientRect().bottom>bottom;
      });
    },null,{timeout:6000});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    return page.evaluate(async()=>{
      const {page,offset,pageUnits,revision}=await api("/books/"+reading.book.id);
      const dock=document.getElementById("readingDock"),text=document.getElementById("text");
      const edge=dock.getBoundingClientRect().top-(parseFloat(text.style.getPropertyValue("--partial-line"))||0);
      const base=pageUnits.slice(0,page).reduce((a,b)=>a+b,0);
      const caret=document.createRange();
      let n=base,first,last,top,mark;
      for(const article of [text,document.getElementById("flowText")]){
        if(!article.offsetWidth)continue;
        const walk=document.createTreeWalker(article,NodeFilter.SHOW_TEXT);
        while(walk.nextNode()){
          let i=0;
          for(const c of walk.currentNode.data){
            caret.setStart(walk.currentNode,i);i+=c.length;caret.setEnd(walk.currentNode,i);
            const r=caret.getBoundingClientRect();
            if(r.width && r.top>=visualViewport.offsetTop && r.bottom<=edge){
              first??=n;last=n;top??=r.top;
              if(n===base+offset)mark=r.top;
            }
            n++;
          }
        }
      }
      return {first,last,top,mark,at:base+offset,revision};
    });
  };
  const turn=async key=>{await page.keyboard.press(key);return snap();};
  const state=await saved();
  if(!state.page){
    for(let n=0;n<3;n++)await turn("PageDown");
    check((await saved()).page>=3,"no storage boundary");
    return "firstDevice";
  }
  const first=await snap();
  check(first.at===first.first && first.revision===state.revision,"cold restore");
  // A shift of the top edge alone keeps the dock at the same screen
  // coordinate but changes the number of complete lines above it.
  async function topInset(inset){
    await page.evaluate(inset=>{
      for(const [name,value] of Object.entries({height:innerHeight-inset,offsetTop:inset})){
        if(inset)Object.defineProperty(visualViewport,name,{value,configurable:true});
        else delete visualViewport[name];
      }
      visualViewport.dispatchEvent(new Event("scroll"));
    },inset);
    await page.waitForTimeout(140);
  }
  await topInset(68);
  const shifted=await snap();
  check(shifted.first===first.first && shifted.last<first.last && shifted.revision===first.revision,
    "top obscured "+JSON.stringify([first,shifted]));
  const prev=await turn("PageUp");
  check(prev.first===prev.at && prev.last+1===shifted.first && prev.revision===shifted.revision+1,
    "panned cold reverse "+JSON.stringify([shifted,prev]));
  const back=await turn("PageDown");
  check(back.first===shifted.first && back.last===shifted.last && back.revision===prev.revision+1,
    "panned cold return "+JSON.stringify([shifted,back]));
  await topInset(0);
  const unshifted=await snap();
  check(unshifted.first===first.first && unshifted.last===first.last && unshifted.revision===back.revision,
    "after top restored "+JSON.stringify([first,unshifted]));
  await page.reload();await $("#lastReading .primary").click();await $("#text").waitFor();await idle();
  // Keep width constant as browser controls change height. Delay either
  // the measurement read or the final annotated read. The latter also runs
  // when the previous screen was remembered during this session.
  async function delayedReverse(pattern,height){
    const start=await snap();
    let release;
    const held=new Promise(resolve=>release=resolve);
    const requested=page.waitForRequest(pattern,{timeout:4500});
    await page.route(pattern,async route=>{await held;await route.continue();},{times:1});
    await page.keyboard.press("PageUp");
    try{
      await requested;
      const old=page.viewportSize().height;
      for(let i=1;i<=5;i++)await size(390,Math.round(old+(height-old)*i/5));
    }finally{release();}
    const left=await snap();
    check(left.revision===start.revision+1 && left.first===left.at && left.last+1===start.first,
      "height during reverse "+JSON.stringify([start,left]));
    const right=await turn("PageDown");
    check(right.first===start.first && right.revision===left.revision+1,
      "gap returning after resize "+JSON.stringify([left,right]));
  }
  await delayedReverse("**/api/v1/books/*/pages/"+(state.page-1),747);
  const priorNotes=new RegExp("/me/annotations\\?.*&page=("+Array.from({length:state.page},(_,i)=>i).join("|")+")$");
  await delayedReverse(priorNotes,916);
  await page.reload();await $("#lastReading .primary").click();await $("#text").waitFor();
  await delayedReverse(priorNotes,788);
  await size(390,844);
  await page.reload();await $("#lastReading .primary").click();await $("#text").waitFor();
  const restored=await snap();
  check(restored.at===first.at && restored.revision===first.revision+8,"cold return");
  // Rotate during a delayed read of the immediately preceding storage page.
  // The obsolete turn may not commit an intermediate page or a stale line.
  let release;
  const held=new Promise(resolve=>release=resolve);
  const previous="**/api/v1/books/*/pages/"+(state.page-1);
  const requested=page.waitForRequest(previous,{timeout:4500});
  await page.route(previous,async route=>{await held;await route.continue();},{times:1});
  await page.keyboard.press("PageUp");
  try{await requested;await size(740,360);}finally{release();}
  await idle();
  const unchanged=await saved();
  check(restored.revision===unchanged.revision,"late arrival advanced reading");
  await size(360,780);
  await page.reload();await $("#lastReading .primary").click();await $("#text").waitFor();
  const right=await snap();
  check(right.at===first.at && Math.abs(right.top-right.mark)<10,"saved character absent from first line");
  const left=await turn("PageUp");
  check(left.last+1===right.first && left.first===left.at && left.revision===restored.revision+1,
    "incomplete reverse "+JSON.stringify([left,right]));
  check(!failures.length,failures.join("\n"));
  return "secondDevice";
}
