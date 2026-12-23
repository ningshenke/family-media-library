async page=>{
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const base=new URL(page.url()).origin;
  await page.setViewportSize({width:390,height:844});
  await page.fill("#name","sample");await page.fill("#password",FIXTURE_PASSWORD);
  await page.click("#enter");await page.waitForSelector("#collection");
  await page.goto(base+"/offline/");await idle();
  await page.waitForSelector("#manageSpace:enabled");
  await page.context().setOffline(true);
  await page.evaluate(async()=>{
    await transaction(["jobs"],"readwrite",s=>{
      for(let i=1;i<=5000;i++)s.jobs.add({owner,id:"task"+i,title:"未完"+String(i).padStart(5,"0"),
        format:"txt",gen:String(i),bytes:0});
    });
  });
  const rounds=[];
  for(let k=0;k<3;k++){
    rounds.push(await page.evaluate(async()=>{
      const d=$("spaceDialog"),q=$("spaceQuery");
      const start=performance.now();
      $("manageSpace").click();
      while(!d.open && document.body.hasAttribute("aria-busy"))await new Promise(requestAnimationFrame);
      if(!d.open)throw Error("not open");
      if(!d.offsetHeight)throw Error("missing dialog");
      const opened=performance.now();
      const count=$("spaceList").childElementCount;
      const t=performance.now();
      q.value="未完05000";
      q.dispatchEvent(new Event("input"));
      if(!d.offsetHeight)throw Error("missing search");
      const end=performance.now();
      if(!$("spaceList").innerText.includes("未完05000") || $("spaceList").querySelectorAll("label:not([hidden])").length!==1)throw Error("query");
      return [count,Math.round(opened-start),Math.round(end-t)];
    }));
    await page.click("#closeSpace");await idle();
    await page.waitForFunction(()=>!$("spaceList").childElementCount);
  }
  return rounds;
}
