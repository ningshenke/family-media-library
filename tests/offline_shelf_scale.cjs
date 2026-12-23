async page=>{
  const base=new URL(page.url()).origin;
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.setViewportSize({width:390,height:844});
  await page.fill("#name","sample");await page.fill("#password",FIXTURE_PASSWORD);
  await page.click("#enter");await page.waitForSelector("#collection");
  await page.goto(base+"/offline/");await idle();
  await page.waitForSelector("#manageSpace:enabled");
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await page.context().setOffline(true);
  // Metadata only. The separate shelf workflow downloads actual content.
  await page.evaluate(async()=>{
    await transaction(["books"],"readwrite",s=>{
      for(let i=1;i<=2000;i++){
        const id="book"+String(i).padStart(4,"0");
        s.books.add({owner,id,title:"青山"+id,format:"txt",gen:id,plan:{first:0,count:4},
          navigation:{count:4,units:[40,90,63,42]},bytes:900,downloaded:0});
      }
    });
    const db=await read(indexedDB.open("family-offline-media",1));
    try{
      await transaction(["items"],"readwrite",s=>{
        for(let i=1;i<=1000;i++){
          const id="film"+String(i).padStart(4,"0");
          s.items.add({owner,id,key:"video/"+id,kind:"video",work:id,title:"电影"+id,
            bytes:20000,size:20000,generation:id,downloaded:0});
        }
      },Promise.resolve(db));
    }finally{db.close();}
  });
  const rounds=[];
  for(let i=0;i<3;i++){
    await page.reload();
    await page.waitForSelector("#books > .localBook");
    await idle();
    rounds.push(await page.evaluate(()=>{
      const books=$("books"),query=$("localQuery");
      const rows=books.children.length;
      if(!books.offsetHeight || !$("disk").textContent.includes("3000"))throw Error($("disk").textContent);
      const loaded=Math.round(performance.now());
      const time=action=>{
        const t=performance.now();
        action();
        if(!books.offsetHeight)throw Error("empty");
        return Math.round(performance.now()-t);
      };
      const switchView=time(()=>$("localViews").querySelector('[data-layout=grid]').click());
      const search=time(()=>{
        query.value="青山book2000";
        query.dispatchEvent(new Event("input"));
      });
      const hits=Array.from(books.children).filter(el=>!el.hidden);
      if(hits.length!==1 || !hits[0].textContent.includes(query.value))throw Error("search all pages");
      $("localViews").querySelector('[data-layout=details]').click();
      return [rows,loaded,switchView,search];
    }));
  }
  const jump=page.locator("#shelfPage");
  if(await jump.count()){
    if(rounds.some(([n])=>n!==24))throw Error("excess cards");
    await page.fill("#localQuery","");
    if(await jump.locator("option").count()!==125)throw Error("range count");
    await jump.selectOption("124");
    if(!await page.isDisabled("#shelfNext"))throw Error("last range");
    await page.selectOption("#localOrder","size");
    if(await jump.inputValue()!=="0" || await page.locator("#books > .localMedia").count()!==24)throw Error("size order");
    await page.click('#localTypes [data-type="video"]');
    await jump.selectOption("41");
    if(await page.locator("#books > .localMedia").count()!==16)throw Error("filtered range");
    await page.fill("#localQuery","film1000");
    if(!await jump.isHidden() || await page.locator("#books > .localMedia").count()!==1)throw Error("film search");
  }
  return {shelfMeasured:rounds};
}
