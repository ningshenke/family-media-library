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
    await idle();await page.waitForTimeout(280);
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
            if(r.width && r.top>=0 && r.bottom<=edge){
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
  check(state.revision===unchanged.revision,"late arrival advanced reading");
  await size(360,780);
  await page.reload();await $("#lastReading .primary").click();await $("#text").waitFor();
  const right=await snap();
  check(right.at===first.at && Math.abs(right.top-right.mark)<10,"saved character absent from first line");
  const left=await turn("PageUp");
  check(left.last+1===right.first && left.first===left.at && left.revision===first.revision+1,
    "incomplete reverse "+JSON.stringify([left,right]));
  check(!failures.length,failures.join("\n"));
  return "secondDevice";
}
