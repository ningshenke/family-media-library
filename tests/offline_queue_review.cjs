async page=>{
  const $=s=>page.locator(s);
  const check=(ok,m)=>{if(!ok)throw Error(m);};
  const errors=[],images=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(10000);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click();await idle();};
  const button=(label,where="#seriesTask")=>$(where).getByRole("button",{name:label,exact:true});
  const base=new URL(page.url()).origin;
  await page.setViewportSize({width:360,height:780});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await click($("#enter"));
  await $("#collection").waitFor();
  const ids=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters.map(c=>c.book));
  check(ids.length===5,"fixture");
  const change=edit=>page.evaluate(async edit=>{
    const path="/me/organizer?page=0&order=series",data=await call(path);
    const change=edit.op==="hide"?edit:{...edit,group:data.groups[0].id};
    await call(path,"PUT",{owner,revision:data.revision,change});
  },edit);
  const hide=(index,hidden)=>change({op:"hide",files:[{kind:"books",id:ids[index]}],hidden});
  const state=()=>page.evaluate(async()=>({
    plan:await seriesQueue.current(owner),
    jobs:(await list("jobs",owner)).map(j=>[j.id,j.gen,j.assetCursor]),
    books:(await list("books",owner)).map(b=>[b.id,b.gen,b.series?.number])
  }));
  const wait=()=>page.waitForFunction(()=>document.querySelector("#seriesTask").hidden ||
    document.querySelector("#seriesTask").innerText.includes("继续下载"),null,{timeout:20000});
  await page.goto(base+"/offline/");
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await click($("#seriesCatalog"));
  const tiles=$("#seriesDialog .seriesTiles button");
  for(let i=0;i<4;i++)await click(tiles.nth(i));
  const block="**/books/"+ids[0]+"/comic/1";
  await page.route(block,r=>r.abort());
  page.on("request",req=>{
    const row=new URL(req.url()).pathname.match(/books\/([^/]+)\/comic\/(\d+)$/);
    if(row)images.push([ids.indexOf(row[1]),Number(row[2])]);
  });
  await click(button("下载所选","#seriesDialog"));
  await button("继续下载").waitFor();
  const paused=await state();
  check(paused.jobs.length===1 && paused.jobs[0][2]===1,"missing verified prefix");
  await page.unroute(block);
  await change({op:"moveIssue",item:ids[2],position:1});
  await change({op:"rename",name:"渡口"});
  await hide(0,true);
  await page.reload();await button("继续下载").waitFor();await idle();
  images.length=0;
  await click(button("继续下载"));await wait();
  const held=await state();
  check(!images.some(([i])=>i===0 || i===4),"hidden or unselected image fetched "+JSON.stringify(images));
  check(images.filter(([i,n])=>n===0).map(([i])=>i).join(",")==="2,1,3","wrong resume order "+JSON.stringify(images));
  check(held.plan?.index===3 && held.books.length===3 && JSON.stringify(held.jobs)===JSON.stringify(paused.jobs),"hold lost");
  check((await $("#seriesTask").innerText()).includes("隐藏") && !(await $("#seriesTask").innerText()).includes("散篇1"),"hidden label");
  await hide(0,false);
  await change({op:"comicFolder",enabled:false});
  await click(button("继续下载"));await wait();
  const done=await state();
  check(!done.plan && !done.jobs.length && done.books.length===4,"unfinished");
  check(images.filter(([i])=>i===0).map(([,n])=>n).join(",")==="1,2","verified image fetched again");
  check(done.books.every(([id,,n])=>id!==ids[4] && n==null),"old series rebound or selection expanded");
  // Start a fresh queue for the last file. Hide it after the transfer has
  // already begun and check the publication boundary, not just selection.
  await change({op:"comicFolder",enabled:true});
  await click($("#seriesCatalog"));
  await click(tiles.filter({hasText:"散篇5"}));
  const tail="**/books/"+ids[4]+"/comic/2";
  let arrived,release;
  const seen=new Promise(resolve=>arrived=resolve);
  const gate=new Promise(resolve=>release=resolve);
  await page.route(tail,async r=>{arrived();await gate;await r.continue();});
  await click(button("下载所选","#seriesDialog"));
  await seen;
  await hide(4,true);
  release();
  await button("继续下载").waitFor();
  await page.unroute(tail);
  const mid=await state();
  check(mid.jobs[0][2]===3 && mid.books.length===4 && mid.plan.items[0].hold==="hidden","hidden mid-transfer was published");
  const issueCount=()=>images.filter(([i])=>i===4).length;
  check(issueCount()===3,"mid-transfer bytes");
  const endpoint="**/me/organizer/copies?comics=1";
  await page.route(endpoint,r=>r.fulfill({status:503,json:{error:{message:"稍后重试"}}}));
  await click(button("继续下载"));await wait();
  check((await state()).jobs[0][1]===mid.jobs[0][1] && issueCount()===3,"outage lost job");
  await page.unroute(endpoint);
  await click(button("继续下载"));await wait();
  for(const width of [320,390,1280]){
    await page.setViewportSize({width,height:760});
    check(await $("#seriesTask").evaluate(el=>el.offsetHeight && el.scrollWidth<=el.clientWidth+1),"held controls overflow");
  }
  await page.evaluate(()=>{window.confirm=text=>text.startsWith("结束剩余下载") && text.includes("保留");});
  await click(button("结束队列"));
  const individual=button("继续下载","#downloads");
  check(!await individual.count() && !(await $("#downloads").textContent()).includes("散篇5"),"hidden partial on shelf");
  await $("#copyScope").selectOption("hidden");await idle();
  check(await individual.isDisabled(),"hidden partial was enabled");
  // A stale tab can still hold the old action. Invoking it must not publish the staged files.
  await page.evaluate(async()=>launchDownload((await list("jobs",owner))[0]));
  await page.waitForFunction(()=>!transfers.size && document.querySelector("#message").innerText.includes("隐藏"));
  check((await state()).jobs[0][1]===mid.jobs[0][1],"ended queue discarded held bytes");
  await hide(4,false);
  await change({op:"comicFolder",enabled:false});
  await click($("#sync"));
  await click(individual);
  await page.waitForFunction(()=>document.querySelector("#message").innerText.includes("已下载《散篇5》"));
  const final=await state();
  check(!final.plan && !final.jobs.length && final.books.length===5 && issueCount()===3 &&
    final.books.find(b=>b[0]===ids[4])[2]==null,"standalone partial failed");
  // Recover an old plan with a large batch of now missing files. Changing
  // the organizer between responses must not apply a mixed snapshot.
  const requests=[];
  await page.route(endpoint,async r=>{
    const data=r.request().postDataJSON();
    requests.push(data.items.length);
    if(data.items.length===1 && data.items[0].id==="missing-256" && requests.length===2)
      await change({op:"rename",name:"新目录"});
    await r.continue();
  });
  const seenImages=images.length;
  await page.evaluate(async sample=>{
    const pending=Array.from({length:257},(_,n)=>({...sample,id:"missing-"+n}));
    await seriesQueue.start(null,pending);
  },paused.plan.items[0]);
  await button("继续下载").waitFor();
  const interrupted=await state();
  check(requests.slice(0,2).join(",")==="256,1" && interrupted.plan?.index===0 &&
    !interrupted.plan.items.some(i=>i.hold) && (await $("#seriesTask").innerText()).includes("分组已变化"),
    "mixed organizer revisions "+requests);
  await page.unroute(endpoint);
  await click(button("继续下载"));await wait();
  check((await state()).plan.items.every(i=>i.hold==="unavailable") && images.length===seenImages,
    "missing originals fetched");
  await click(button("结束队列"));
  check(!errors.length,errors.join(","));
  return {queueReviewOK:true};
}
