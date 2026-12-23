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
  // Only the records that the shelf reads. No fabricated downloaded payload.
  await page.evaluate(async()=>{
    await transaction(["jobs"],"readwrite",s=>{
      for(let i=1;i<=2500;i++){
        const id="task"+String(i).padStart(4,"0");
        s.jobs.add({owner,id,title:"青山"+id,format:"txt",gen:id,plan:{count:4},cursor:0,bytes:0,failed:i%5===0});
      }
    });
    const db=await read(indexedDB.open("family-offline-media",1));
    try{
      await transaction(["items"],"readwrite",s=>{
        for(let i=1;i<=2500;i++){
          const id="song"+String(i).padStart(4,"0");
          s.items.add({owner,id,key:"music/"+id,kind:"music",work:"album",title:"归来"+id,
            collection:"风声",bytes:0,size:null,generation:id,queueIndex:i,failed:i%5===0});
        }
      },Promise.resolve(db));
    }finally{db.close();}
  });
  const rounds=[];
  for(let i=0;i<3;i++){
    await page.reload();
    await page.waitForFunction(()=>document.getElementById("taskSwitch").textContent.includes("5000"));
    await idle();
    rounds.push(await page.evaluate(()=>{
      const area=$("taskRows"),text=$("taskSwitch").textContent;
      if(!text.includes("1000 项失败") || !area.offsetHeight)throw Error(text);
      return [area.querySelectorAll(".card").length,Math.round(performance.now())];
    }));
  }
  if(await page.locator("#taskQuery").count()){
    if(rounds.some(([rows])=>rows!==24))throw Error("rendered entire task list");
    const query=page.locator("#taskQuery");
    const pager=page.locator("#taskPage"),cards=page.locator("#taskRows .card");
    if(await pager.locator("option").count()!==209)throw Error("missing pages");
    await pager.selectOption("208");
    if(await cards.count()!==8 || !await page.isDisabled("#taskNext"))throw Error("last page");
    await page.click("#taskPrev");
    if(await cards.count()!==24 || await pager.inputValue()!=="207")throw Error("previous page");
    await page.click("#taskNext");
    if(await cards.count()!==8)throw Error("next page");
    await page.selectOption("#taskKind","music");
    await page.selectOption("#taskState","failed");
    if(await pager.locator("option").count()!==21 || await pager.inputValue()!=="0")throw Error("filtered pages");
    await query.fill("风声");
    if(await pager.locator("option").count()!==21)throw Error("album");
    await query.fill("归来");
    await query.pressSequentially("song2500");
    if(!await query.evaluate(el=>el===document.activeElement && el.value==="归来song2500"))throw Error("interrupted input");
    await page.waitForSelector("#mediaJobs .card");
    if(await page.locator("#taskRows .card").count()!==1)throw Error("incomplete task search");
  }
  return {tasksMeasured:rounds};
}
