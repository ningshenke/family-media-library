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
  // This measures rendering only. No fabricated pages, pictures or reading positions.
  await page.evaluate(()=>transaction(["books"],"readwrite",s=>{
    const total=2000;
    for(let n=1;n<=total;n++){
      const id="issue"+String(n).padStart(4,"0"),label="第"+n+"话";
      s.books.add({owner,id,title:label,format:"cbz",gen:id,plan:{first:0,count:2},bytes:700,
        series:{key:"sample",title:"木兰川",label,order:n-1,number:n,pages:2,total,distinct:total,unique:true}});
    }
  }));
  const rounds=[];
  for(let i=0;i<3;i++){
    await page.reload();await page.waitForSelector("#books .seriesCard");await idle();
    rounds.push(await page.evaluate(async()=>{
      const box=document.querySelector("#books .seriesCard details");
      if(box.querySelector(".card"))throw Error("unopened cards");
      const ready=new Promise(resolve=>box.addEventListener("toggle",()=>resolve(),{once:true}));
      const t=performance.now();
      box.open=true;await ready;
      if(!box.offsetHeight || !box.querySelector(".card"))throw Error("empty");
      return [box.querySelectorAll(".card").length,Math.round(performance.now()-t)];
    }));
  }
  const search=page.locator(".issueQuery");
  if(await search.count()){
    if(rounds.some(([n])=>n!==12))throw Error("unbounded issue list");
    await search.fill("第２０００话");
    const rows=page.locator("#books .seriesCard details > .card");
    if(await rows.count()!==1 || !(await rows.innerText()).includes("第2000话"))throw Error("missing last issue");
  }
  return {issuesMeasured:rounds};
}
