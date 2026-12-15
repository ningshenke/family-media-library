async page=>{
  const base=new URL(page.url()).origin, $=s=>page.locator(s);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const click=async s=>{await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));await $(s).click({timeout:6500});};
  const pick=$("#filmPick"),items=$("#fpItems button"),selected=$("#fpItems [aria-pressed=true]");
  const detail=async (title,choose=false)=>{
    await page.goto(base+"/");
    await click('button[data-view="videos"]');
    await $("#videoList .filmTile").filter({hasText:title}).locator(".filmDetail").click({timeout:7000});
    await $("#filmWork .workDownload").waitFor({timeout:5000});
    if(choose){
      await click("#filmWork .chooseFirst");
      await $("#filmWork .playCut").filter({hasText:"院线版"}).click();
    }
    await click(".workDownload");
    await pick.waitFor({timeout:7500});
    await items.first().waitFor({timeout:4500});
    check(await $("#filmPickTitle").innerText()===title,"wrong work");
  };
  const waitPoint=async(id,dirty)=>{
    const end=Date.now()+8000;
    while(Date.now()<end){
      const saved=await page.evaluate(async({id,dirty})=>(await mediaStore.rows("points",owner)).some(
        p=>p.chapter===id && !!p.dirty===dirty && p.positionMs===21000),{id,dirty});
      if(saved)return;
      await page.waitForTimeout(100);
    }
    throw Error("position not "+(dirty?"saved locally":"synced"));
  };
  const local=()=>page.evaluate(async()=>(await mediaStore.rows("items",owner)).map(m=>[m.id,m.generation]));
  const confirmed=async n=>{
    await click("#fpStart");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("已下载") && !offlineMedia.busy(),null,{timeout:18000});
    check(await page.evaluate(async count=>{
      const rows=await mediaStore.rows("items",owner);
      return rows.length===count && rows.every(m=>m.size && m.bytes===m.size);
    },n),"incomplete transfer");
    await $("#shelf").waitFor({timeout:4000});
  };
  let stage="sign in";
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click("#enter");
    await $("#collection").waitFor();
    stage="series";
    await detail("群山来信");
    check(await items.count()===20 && await $("#fpRange").inputValue()==="1","wrong page");
    check((await selected.getAttribute("aria-label")).includes("第 2 季 第 23 集"),"wrong target");
    const last=await selected.getAttribute("data-id");
    const group=await page.evaluate(async id=>(await call("/videos?id="+id))[0].series.id,last);
    check(!(await local()).length,"auto transfer");
    await items.nth(3).click();
    for(const [width,height] of [[320,568],[844,390],[1280,832],[390,844]]){
      await page.setViewportSize({width,height});
      check(await pick.evaluate(d=>[d,...d.querySelectorAll(".fpBody,.fpFoot,.fpTools,#fpItems,button")].every(n=>
        n.scrollWidth<=n.clientWidth+1) && d.querySelector("#fpStart").getBoundingClientRect().bottom<=innerHeight),"overflow "+width);
    }
    await click("#fpNext");
    check(await items.count()===8 && await items.filter({hasText:"第 45 集"}).count()===2,"duplicate or gap");
    await items.filter({hasText:"特别版"}).click();
    await click("#fpSeasons button:first-child");await click("#fpAll");
    check(await selected.count()===2,"select page");
    await click("#fpAll");await items.nth(1).click();
    await click("#fpTotal");
    check(await items.count()===4,"cross season review");
    await items.filter({hasText:"第 24 集"}).click();
    check(await items.count()===3,"review removal");
    const expected=await items.evaluateAll(ns=>ns.map(n=>n.dataset.id));
    await click("#fpTotal");await click("#fpLocate");
    check(await selected.getAttribute("data-id")===last,"locate");
    stage="confirm";
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await confirmed(3);
    const initial=await local();
    check(initial.every(([id])=>expected.includes(id)),"incorrect download set");
    stage="offline";
    await page.context().setOffline(true);await page.goto(base+"/offline/");
    const groupCard='#books .mediaSet[data-kind="video"]';
    await click(groupCard+" .primary");
    await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.currentTime>=15,null,{timeout:9000});
    await $("#mediaNow video").evaluate(v=>{v.pause();v.currentTime=21;});
    await waitPoint(last,true);
    await click("#mediaBack");
    await page.context().setOffline(false);
    await click("#sync");
    await waitPoint(last,false);
    stage="existing";
    await detail("群山来信");
    check(await $("#fpItems [aria-current]").isDisabled() && await $("#fpStart").isDisabled(),"already saved selected");
    await click("#fpAll");
    check(await selected.count()===19,"reselected saved file");
    await click("#fpClear");await click("#fpClose");
    stage="versions";
    await detail("群山回响");
    check(await items.count()===2 && (await selected.innerText()).includes("导演版"),"edition selection");
    await detail("群山回响",true);
    check(await selected.count()===1 && (await selected.innerText()).includes("院线版"),"download ignored preview");
    const theatrical=await selected.getAttribute("data-id");
    await confirmed(4);
    check((await local()).some(([id])=>id===theatrical),"selected cut missing");
    stage="single";
    await detail("群山余晖");
    check(await items.count()===1 && await selected.count()===1,"single film");
    const single=await selected.getAttribute("data-id");
    stage="regroup before confirmation";
    const path="**/api/v1/videos?id="+single;
    await page.route(path,route=>route.fulfill({json:[]}));
    await click("#fpStart");
    await $("#fpHint").getByText(/分组有变/).waitFor({timeout:4500});
    check((await local()).length===4,"stale target scheduled");
    await page.unroute(path);
    stage="interrupted transfer";
    let interrupted=false;
    const file="**/api/v1/play/video/*";
    await page.route(file,route=>{
      if(route.request().method()!=="GET")return route.continue();
      interrupted=true;return route.abort("failed");
    });
    await click("#fpStart");
    await page.waitForFunction(()=>!offlineMedia.busy() && document.getElementById("mediaStatus").textContent.includes("未完成"),null,{timeout:10000});
    const pending=(await local()).find(([id])=>id===single);
    check(interrupted && pending,"missing interrupted transfer");
    await page.unroute(file);
    stage="retry";
    await detail("群山余晖");
    check((await selected.innerText()).includes("续传") && await $("#fpCompatible").isDisabled(),"partial selection");
    await confirmed(5);
    check((await local()).some(([id,g])=>id===single && pending[1]===g),"partial replaced");
    await detail("群山余晖");
    check(await items.isDisabled() && await $("#fpStart").innerText()==="查看本机下载","completed download");
    await click("#fpStart");await $("#shelf").waitFor();
    const all=await local();
    check(initial.every(([id,g])=>all.some(([i,v])=>i===id && g===v)),"overwrote previous copy");
    stage="wrong series";
    await page.goto(base+"/offline/?media=video&film="+single+"&family=series/"+group);
    await $("#fpNote").getByText(/分组有变/).waitFor({timeout:5000});
    check(!await items.count() && !await $("#fpStart").isVisible() && (await local()).length===5,"mislinked");
    check(!errors.length,errors.join(" | "));
    return "filmDownloadsOK";
  }catch(e){
    const state=await page.evaluate(()=>["filmPickTitle","fpNote","fpHint","mediaStatus","message"].map(id=>document.getElementById(id)?.textContent).filter(Boolean));
    throw Error(stage+" "+e.message+" "+errors.join(" | ")+" "+state.join(" | "));
  }finally{await page.context().setOffline(false);}
}
