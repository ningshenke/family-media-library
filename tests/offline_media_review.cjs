async page=>{
  const $=name=>page.locator("#"+name);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click();await idle();};
  const press=name=>click($(name));
  const base=new URL(page.url()).origin;
  const errors=[],reads=[],plays=[];
  page.setDefaultTimeout(9500);
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    const path=new URL(r.url()).pathname;
    if(/\/offline\/media\/audio\/[^/]+$/.test(path))reads.push([path.split("/").pop(),r.headers().range || r.method()]);
    if(/\/videos\/[^/]+\/play$/.test(path))plays.push(path);
  });
  await page.setViewportSize({width:390,height:844});
  await $("name").fill("sample");await $("password").fill(FIXTURE_PASSWORD);await press("enter");
  await $("collection").waitFor();
  await page.goto(base+"/offline/");await idle();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  const hide=hidden=>page.evaluate(async hidden=>{
    const path="/me/organizer",data=await call(path);
    const group=data.groups.find(g=>g.name==="暂存").id;
    await call(path,"PUT",{owner,revision:data.revision,change:{op:"hideTag",group,hidden}});
  },hidden);
  const state=()=>page.evaluate(async()=>Object.fromEntries((await mediaStore.rows("items",owner))
    .map(m=>[m.title,{id:m.id,bytes:m.bytes,size:m.size,gen:m.generation,failed:m.failed}])));
  const pick=name=>$("mediaMatches").getByRole("checkbox",{name:new RegExp("^"+name+"(?: ·|$)")}).check();
  const select=async name=>{
    const val=await $("copyScope").evaluate((e,n)=>Array.from(e.options).find(o=>o.text.startsWith(n))?.value,name);
    check(val!==undefined,"no scope "+name);
    await $("copyScope").selectOption(val);await idle();
  };
  const row=title=>$("mediaSaved").locator("li").filter({has:page.getByText(title,{exact:true})});
  const wait=async message=>{
    await page.waitForFunction(message=>!offlineMedia.busy() && document.querySelector("#mediaPause").hidden &&
      document.querySelector("#mediaStatus").textContent.includes(message),message);
    await idle();
  };
  await press("mediaOpen");await click($("mediaSearch").getByRole("button"));
  await pick("潮声");await $("mediaKind").selectOption("audiobook");await pick("第一章");await pick("第二章");
  await $("mediaKind").selectOption("video");await pick("山河纪行");
  await hide(true);await press("mediaDownload");await wait("3 项已隐藏");
  const held=await state(),song=held["潮声"];
  check(Object.keys(held).length===4 && held["第二章"].bytes>0,"preserve choice and finish visible item "+JSON.stringify(held)+await $("mediaStatus").textContent());
  check(plays.length===0 && !reads.some(([id])=>id!==held["第二章"].id),"fetched hidden selections "+JSON.stringify([reads,plays]));
  check(Object.values(held).filter(m=>m.bytes===0 && !m.failed).length===3,"unexpected partial state");
  await $("mediaStatus").filter({hasText:"3 项已隐藏"}).waitFor();
  check(!await row("潮声").count() && !await $("mediaResumeAll").isVisible(),"hidden queue shown");
  await press("mediaBack");
  await page.context().setOffline(true);await page.reload();await $("copyScope").waitFor();await idle();
  const concealed=async()=>{
    const text=await $("mediaJobs").textContent()+await $("books").textContent();
    check(!["潮声","第一章","山河纪行"].some(s=>text.includes(s)),"normal downloads exposed hidden files");
  };
  await concealed();await select("隐藏区");
  check((await $("mediaJobs").textContent()).includes("潮声"),"no paused task in hidden scope");
  const query=$("taskQuery"),kind=$("taskKind"),stateFilter=$("taskState");
  await stateFilter.selectOption("unavailable");await kind.selectOption("music");await query.fill("潮声");
  check(await $("mediaJobs").locator(".card").count()===1 && !await $("taskQueue").isVisible() &&
    !await $("mediaJobs").getByRole("button",{name:"继续下载"}).count(),"hidden task actionable");
  await select("全部可见");await concealed();
  check(!await query.inputValue() && !await kind.inputValue() && !await stateFilter.inputValue(),
    "leaked hidden search into normal view");
  await page.context().setOffline(false);await hide(false);await page.reload();await $("copyScope").waitFor();await idle();
  await select("路上");await press("mediaOpen");await row("潮声").waitFor();
  check(!await row("第一章").count(),"unrelated partial visible in folder");
  const copies="**/me/organizer/copies*",chunk="**/offline/media/audio/"+song.id;
  // Drop the next full group sync immediately after the one-file decision.
  let failedRefresh=false,blocked=false;
  await page.route(copies,r=>{
    if(blocked && r.request().postDataJSON().items.length>1){
      failedRefresh=true;return r.fulfill({status:503,json:{}});
    }
    return r.continue();
  });
  await page.route(chunk,async route=>{
    if(!blocked && route.request().headers().range?.startsWith("bytes=2097152-")){
      blocked=true;await hide(true);
    }
    await route.continue();
  });
  await click(row("潮声").getByRole("button",{name:"继续下载"}));await wait("1 项已隐藏");
  await page.waitForFunction(()=>!document.querySelector("#copyWarning").hidden);
  check(failedRefresh && !await row("潮声").count(),"last hidden decision lost on refresh error");
  const partial=(await state())["潮声"];
  check(blocked && partial.bytes===2097152 && partial.gen===song.gen,"final chunk committed after hide");
  await page.unroute(chunk);await page.unroute(copies);
  await page.context().setOffline(true);await press("mediaBack");await select("全部可见");
  await page.reload();await $("copyScope").waitFor();await idle();
  check(!(await $("mediaJobs").textContent()).includes("潮声"),"hidden partial exposed offline");
  await page.context().setOffline(false);await hide(false);await press("mediaOpen");await press("mediaSync");
  await row("潮声").waitFor();reads.length=0;
  await page.route(copies,r=>r.fulfill({status:503,json:{}}));
  await click(row("潮声").getByRole("button",{name:"继续下载"}));await wait("项未完成");
  check(!reads.length && (await state())["潮声"].bytes===partial.bytes,"unverified resume");
  await page.unroute(copies);
  await press("mediaResumeAll");
  await $("mediaStatus").filter({hasText:"所选影音已下载"}).waitFor();
  const final=await state(),ranges=reads.filter(([id,r])=>id===song.id && r!=="HEAD");
  check(ranges.length===1 && ranges[0][1].startsWith("bytes=2097152-"),"repeated verified bytes");
  check(Object.values(final).every(m=>m.size>0 && m.size===m.bytes) && final["潮声"].gen===song.gen,"missing final copy");
  check(plays.length===1 && !reads.some(([id])=>id===held["第二章"].id),"repeated or missing transfers");
  await press("mediaBack");await page.context().setOffline(true);await page.reload();await $("copyScope").waitFor();await idle();
  const chapter=$("books").locator('.mediaSet[data-kind="audiobook"] .primary');
  check((await chapter.getAttribute("title"))?.includes("第一章"),"missing default play target");
  await $("localQuery").fill("路上");
  check((await chapter.getAttribute("title"))?.includes("第二章"),"wrong folder play target");
  await $("localQuery").fill("暂存");
  check((await chapter.getAttribute("title"))?.includes("第一章"),"stale tag play target");
  await $("localQuery").fill("");
  await select("路上");await press("mediaOpen");await row("潮声").waitFor();
  for(const width of [320,390,1240]){
    await page.setViewportSize({width,height:765});
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"overflow "+width);
  }
  check(!await row("第一章").count() && !await row("山河纪行").count(),"folder lost");
  await click(row("潮声").locator(".filePlay"));
  await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.readyState>=2);
  check(!errors.length,errors.join(", "));
  return {mediaReviewOK:true};
}