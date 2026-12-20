async page=>{
  const base=new URL(page.url()).origin;
  const $=s=>page.locator(s);
  const check=(v,m)=>{if(!v)throw Error(m);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(9000);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const press=async s=>{await idle();await $(s).click();await idle();};
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await $("#collection").waitFor();
  const [first,last]=await page.evaluate(async()=>(await api("/comic-series"))
    .find(g=>g.folder.endsWith("/远山")).chapters.map(c=>c.book));
  await page.goto(base+"/offline/?series=1&book="+last);
  await $("#seriesDialog .seriesTiles button").first().waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await $("#seriesDialog").getByRole("button",{name:"整套全选",exact:true}).click();
  await $("#seriesDialog").getByRole("button",{name:"下载所选",exact:true}).click();
  await page.waitForFunction(()=>document.getElementById("seriesTask").hidden &&
    document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:30000});
  await idle();
  const books=()=>page.evaluate(async()=>(await list("books",owner))
    .map(b=>({id:b.id,gen:b.gen,series:b.series})).sort((a,b)=>a.id.localeCompare(b.id)));
  const before=await books();
  check(before.length===2 && before.every(b=>b.series?.title==="远山"),"initial series "+before.length);
  await page.evaluate(async id=>saveLocalPosition(owner,id,1,0,{imageY:4200}),last);
  const pending=()=>page.evaluate(async id=>one("positions",owner,id),last);
  const draft=await pending();
  check(draft.dirty && draft.imageY===4200,"fixture pending position");
  await page.goto(base+"/");
  await $("#collection").waitFor();await press("#moreViews");await press("#openOrganizer");
  const folder=async()=>{
    await press('[data-space="folder"]');await press(".orgFolder");
  };
  await folder();
  await press(".orgComic");await press("#orgSave");
  await page.waitForFunction(()=>!document.querySelector("#organizer[aria-busy],#orgEdit[open]"));
  const offline=async()=>{
    await page.context().setOffline(true);
    await page.goto(base+"/offline/");
    await $("#books .localBook").first().waitFor();
    await idle();
  };
  await offline();
  const after=await books();
  check(!after.some(b=>b.series) && !await $("#books .seriesCard").count(),"cancelled collection still on offline shelf");
  check(after.length===2 && after.every((b,i)=>b.gen===before[i].gen),"lost download");
  check(JSON.stringify(draft)===JSON.stringify(await pending()),"pending position changed");
  await page.context().setOffline(false);
  await page.evaluate(()=>synchronize());
  check(!(await pending()).dirty,"position not sent");
  // Simulate another client, leaving this tab's downloads untouched.
  const change=edit=>page.evaluate(async edit=>{
    const path="/me/organizer?space=all&page=0&order=series";
    const {owner,revision,groups}=await call(path);
    await call(path,"PUT",{owner,revision,change:{group:groups[0].id,...edit}});
  },edit);
  await change({op:"comicFolder",enabled:true});
  await page.evaluate(()=>synchronize());
  check((await books()).find(b=>b.id===first).series.number===1,"regroup");
  // Hold a real response for the intermediate name while the next sync
  // updates the same two books and preferences from a later revision.
  await change({op:"rename",name:"山路"});
  await page.evaluate(async()=>{
    const snapshot=await list("books",owner);
    let release,ready;
    const hold=new Promise(resolve=>release=resolve),loaded=new Promise(resolve=>ready=resolve);
    const send=async(...args)=>{
      const result=await call(...args);
      ready(result);
      await hold;
      return result;
    };
    const pending=copyGroups.refresh(owner,send,snapshot,[],true);
    const response=await loaded;
    if(response.items[0].series.title!=="山路")throw Error("wrong delayed response");
    window.finishOldOrder=async()=>{
      release();
      await pending;
      await offlineSeries.reconcile(snapshot,response,()=>true);
      return (await copyGroups.read(owner)).items[0].series.title;
    };
  });
  await change({op:"moveIssue",item:last,position:1});
  await change({op:"rename",name:"渡口"});
  await page.evaluate(()=>synchronize());
  const ordered=await books();
  check(ordered.every(b=>b.series.title==="渡口" && b.series.number===(b.id===last?1:2)),"remote move");
  check(await page.evaluate(async([last,first])=>localComicLink(
    await one("books",owner,last),await one("books",owner,first)),[last,first]),"offline direction");
  check(await page.evaluate(()=>window.finishOldOrder())==="渡口","late preference replaced newer title");
  check(JSON.stringify(await books())===JSON.stringify(ordered),"late directory replaced newer order");
  await page.evaluate(async first=>{
    const path="/me/organizer?page=0";
    const {owner,revision}=await call(path);
    await call(path,"PUT",{owner,revision,change:{op:"hide",hidden:true,files:[{kind:"books",id:first}]}});
    await synchronize();
  },first);
  check(!await $("#books").innerText().then(s=>s.includes("散篇2")),"hidden item visible");
  await offline();
  check((await $("#books").innerText()).includes("渡口") && !(await $("#books").innerText()).includes("散篇2"),
    "cold start lost remote grouping or hidden scope");
  const final=await books();
  check(final.length===2 && final.every((b,i)=>b.gen===before[i].gen),"changed generation");
  check((await pending()).imageY===4200,"position after regroup");
  check(!errors.length,errors.join(","));
  return {offlineOrderOK:true};
}
