async page=>{
  const $=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async id=>{await idle();await $(id).click();await idle();};
  const size=(width,height)=>page.setViewportSize({width,height});
  await size(390,844);
  await $("name").fill("馆员");await $("password").fill(FIXTURE_PASSWORD);await click("enter");
  await click("lastReading .primary");await click("toggleTools");await click("openEdition");
  await page.waitForFunction(()=>typeof editionView!=="undefined" && editionView?.textMap);
  await idle();await page.waitForTimeout(320);
  const check=(ok,...data)=>{if(!ok)throw Error(JSON.stringify(data));};
  const sample=async (local=false)=>{
    await idle();await page.waitForTimeout(100);
    return page.evaluate(async local=>{
      const v=editionView,doc=v.doc,win=doc.defaultView;
      if(v.section!==v.sections[0])return {next:true};
      const saved=local?await one("positions",owner,current.id):await api("/books/"+reading.book.id);
      const txt=local?await indexedText(v,saved.page):(await api("/books/"+reading.book.id+"/pages/"+saved.page)).text;
      const at=v.section.starts[saved.page-v.section.firstPage]+Array.from(txt).slice(0,saved.offset).filter(c=>!(/\s/u.test(c))).length;
      const mode=win.getComputedStyle(doc.body).writingMode;
      // Inspect the rendered mask rather than the pager's internal row list.
      const inset=(win.getComputedStyle(v.frame).clipPath.match(/[\d.]+px/g)||[]).map(parseFloat);
      const w=win.innerWidth,h=win.innerHeight,left=inset[3]||0,right=w-(inset[1]||0),bottom=h-(inset[2]||0);
      const visible=r=>r.width && r.height && r.right>left && r.left<right && r.bottom>0 && r.top<bottom;
      const whole=r=>r.top>=-.01 && r.bottom<=bottom+.01 && r.left>=left-.01 && r.right<=right+.01;
      const walk=doc.createTreeWalker(doc.body,NodeFilter.SHOW_TEXT),range=doc.createRange();
      let first,last,total=0,cut,shown=0;
      while(walk.nextNode()){
        const node=walk.currentNode;
        let unit=0;
        for(const c of node.data){
          range.setStart(node,unit);unit+=c.length;range.setEnd(node,unit);
          if(/\s/u.test(c))continue;
          const r=range.getBoundingClientRect();
          if(visible(r)){
            if(!whole(r))cut??=[total,r.left,r.top,r.right,r.bottom];
            first??=total;last=total;shown++;
          }
          total++;
        }
      }
      const img=doc.images[0].getBoundingClientRect();
      return {mode,w,h,first,last,total,shown,at,cut,left,right,bottom,revision:saved.revision,
        image:[img.width,img.height],picture:visible(img)?whole(img)?"whole":"cut":null};
    },local);
  };
  const open=async()=>{
    if(!await $("openEdition").isVisible())await click("toggleTools");
    await click("openEdition");await page.waitForFunction(()=>!!editionView?.pager);
  };
  const resize=async(w,h)=>{await size(w,h);await page.waitForTimeout(220);};
  const again=async(before,local)=>{
    await click("editionClose");await open();
    const after=await sample(local);
    check(before.first===after.first && before.last===after.last && before.picture===after.picture &&
      before.at===after.at && !after.cut,"reopen",before,after);
  };
  async function sweep(local,zoom){
    const pages=[];
    let seen=0,imageCount=0;
    for(let n=0;n<32;n++){
      const p=await sample(local);
      if(p.next)break;
      check(!p.cut && p.picture!=="cut" && p.first===seen && p.at===p.first &&
        p.last===p.first+p.shown-1,"screen",n,p,pages.at(-1));
      check(!n || Math.abs(p.image[1]-pages[0].image[1])<1 && Math.abs(p.image[0]-pages[0].image[0])<1,
        "end spacing must not rewrap the book",n,p,pages[0]);
      if(p.picture){
        imageCount++;
        if(zoom){
          await page.frameLocator("#editionStage iframe").locator("img").click();
          await $("zoomWidth").waitFor();
          const view=()=>page.evaluate(()=>{
            const box=document.getElementById("zoomViewport"),image=document.getElementById("zoomImage");
            return {width:image.width,height:image.height,window:box.clientHeight,top:box.scrollTop};
          });
          const small=await view();await click("zoomWidth");
          const big=await view();
          check(small.height<=small.window && big.width>small.width && big.height>big.window,"zoom",small,big);
          await $("zoomViewport").evaluate(box=>{box.scrollTop=box.scrollHeight;});
          check((await view()).top>0,"scroll art");
          await click("zoomWidth");
          check((await view()).top===0,"reset");
          await click("zoomClose");
          const closed=await sample(local);
          check(closed.revision===p.revision && closed.first===p.first && closed.picture==="whole","close image",p,closed);
        }
        await again(p,local);
      }
      pages.push(p);
      seen=p.last+1;
      if(p.last===p.total-1)await again(p,local);
      await click("editionScreenNext");
    }
    const tail=pages.at(-1);
    check(seen===1148 && seen===tail.total && imageCount===1 && pages.length>2 && pages.length<32,"coverage",seen,imageCount,tail);
    await click("editionScreenPrev");
    const last=await sample(local);
    check(!last.cut && last.last===seen-1,"previous section",last);
    return [tail.mode,seen,pages.length];
  }
  await resize(360,640);
  const portrait=await sweep(false,true);
  await $("editionToc").selectOption({index:1});await idle();
  await $("editionToc").selectOption({index:0});await idle();
  await resize(680,370);
  const landscape=await sweep(false,false);
  await click("editionClose");
  if(!await $("downloadBook").isVisible())await click("toggleTools");
  await click("downloadBook");await $("withLayout").check();await click("download");
  const button=$("books").getByRole("button",{name:"离线阅读",exact:true});
  await button.waitFor();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  try{
    await page.context().setOffline(true);await page.reload();
    await resize(360,640);
    await button.click();await idle();await open();
    await $("editionToc").selectOption({index:1});await idle();
    await $("editionToc").selectOption({index:0});await idle();
    const cached=await sweep(true,true);
    check(cached.join()===portrait.join(),"offline",portrait,cached);
  }finally{await page.context().setOffline(false);}
  return {artOK:true,portrait,landscape};
}
