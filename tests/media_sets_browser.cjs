async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async el=>{await idle();await el.click({timeout:6500});};
  const press=s=>click(id(s));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const cards=page.locator("#books > .localMedia:visible");
  const group=k=>page.locator('#books .mediaSet[data-kind="'+k+'"]');
  const video=group("video"),list=id("setRows"),now=id("mediaNow");
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let stage="download";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await id("collection").waitFor();await page.goto(base+"/offline/");
    await idle();await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await press("mediaOpen");
    for(const [kind,title,count] of [["music","潮声",3],["audiobook","第一章",3],["video","群山来信",6]]){
      if(kind==="music")await click(id("mediaSearch").getByRole("button"));
      else await id("mediaKind").selectOption(kind);
      await id("mediaMatches").getByText(title,{exact:false}).first().waitFor({timeout:6500});
      const choices=id("mediaMatches").getByRole("checkbox");
      check(await choices.count()===count,"catalog "+kind);
      for(const choice of await choices.all())await choice.check();
    }
    await press("mediaDownload");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("可断网播放"),null,{timeout:20000});
    stage="previous release";
    await page.evaluate(async()=>{
      const req=indexedDB.open("family-offline-media");
      const db=await new Promise(resolve=>{req.onsuccess=()=>resolve(req.result);});
      const tx=db.transaction("items","readwrite"),cur=tx.objectStore("items").openCursor();
      cur.onsuccess=()=>{const c=cur.result;if(!c)return;
        const m=c.value;if(m.kind==="video"){delete m.series;c.update(m);}c.continue();};
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=reject;});db.close();
    });
    await press("mediaBack");await idle();
    check(await cards.count()===8,"titles alone combined separate works");
    const downloads=await page.evaluate(async()=>(await mediaStore.rows("items",owner)).map(m=>m.generation));
    await press("sync");await idle();await video.waitFor({timeout:6000});
    check(await page.evaluate(async gens=>(await mediaStore.rows("items",owner)).every((m,i)=>m.generation===gens[i]),downloads),"replaced old file");
    stage="offline shelf";
    await page.context().setOffline(true);await page.reload();
    await video.waitFor({timeout:7000});await idle();
    check(await cards.count()===4 && (await video.innerText()).includes("0:07"),"work count or progress");
    await click(video.locator(".setActions button").first());
    await list.waitFor();
    check(await list.locator(".setRow").count()===5,"same-name series merged");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        [...document.querySelectorAll("#setDialog,.setRow,.localMedia,.setTools")].every(n=>n.scrollWidth<=n.clientWidth+1)),"overflow "+width);
    }
    await id("setSeason").selectOption({label:"第 2 季"});
    check(await list.locator(".setRow").count()===2,"season filter");
    await id("setQuery").fill("０２");
    check(await list.locator(".setRow").count()===1,"episode lookup");
    await press("setRecent");await press("setClose");
    stage="video";
    await click(video.locator(".primary"));
    const player=now.locator("video");
    await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.currentTime>=7);
    await player.evaluate(v=>{v.currentTime=v.duration-.35;return v.play();});
    await page.waitForFunction(()=>document.querySelector("#mediaNow > p")?.textContent.includes("第 2 集") &&
      document.querySelector("#mediaNow video")?.currentTime>0,null,{timeout:8500});
    check(await now.getByRole("button",{name:"下一集"}).count()===0,"jumped over missing episode 3");
    await player.evaluate(v=>{v.pause();v.currentTime=11;});
    await page.waitForFunction(async()=>(await mediaStore.rows("points",owner)).some(p=>p.kind==="video" && p.positionMs===11000));
    await press("mediaBack");await idle();
    check((await video.innerText()).includes("0:11"),"recent episode");
    await press("manageSpace");await id("spaceDialog").waitFor();
    check(await id("spaceList").locator("input").count()===12,"missing files");
    check(await id("spaceList").locator("input:disabled").count()===2,"separate dirty flags");
    await press("closeSpace");
    stage="audio";
    await id("localQuery").fill("纸船");
    check(await cards.count()===1,"track search");
    await click(group("music").locator(".primary"));
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.currentTime>0);
    check(await now.locator(".savedAudio h2").textContent()==="纸船","played another track");
    await press("mediaBack");await id("localQuery").fill("");await idle();
    await click(group("audiobook").locator(".setActions button").first());
    await id("setQuery").fill("第二章");
    await click(list.locator(".setRow button:first-child"));
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.currentTime>0);
    check(await now.locator(".savedAudio h2").textContent()==="第二章","wrong chapter");
    await now.locator("audio").evaluate(a=>{a.pause();a.currentTime=8;});
    await page.waitForFunction(async()=>(await mediaStore.rows("points",owner)).some(p=>p.kind==="audiobook" && p.positionMs===8000));
    await press("mediaBack");await idle();
    await page.reload();await group("audiobook").waitFor();await idle();
    check((await group("audiobook").innerText()).includes("0:08"),"lost audio progress");
    stage="reconnect";
    const elsewhere=await page.evaluate(async()=>{
      const p=(await mediaStore.rows("points",owner)).find(p=>p.kind==="video" && p.positionMs===11000);
      return {id:p.chapter,revision:p.revision,auth:sessionToken};
    });
    const response=await page.request.put(base+"/api/v1/videos/"+elsewhere.id+"/progress",{
      headers:{Authorization:"Bearer "+elsewhere.auth},
      data:{positionMs:14000,durationMs:48000,revision:elsewhere.revision}
    });
    check(response.ok(),"second device write");
    await page.context().setOffline(false);
    await press("sync");await idle();
    await click(video.getByRole("button",{name:"处理影音冲突",exact:true}));
    await id("mediaConflicts").getByRole("button",{name:"保留本机位置"}).waitFor({timeout:5000});
    const conflict=await id("mediaConflicts").innerText();
    check(conflict.includes("0:11") && conflict.includes("0:14"),"missing conflict comparison");
    await click(id("mediaConflicts").getByRole("button",{name:"保留本机位置"}));
    await page.waitForFunction(async()=>!(await mediaStore.rows("points",owner)).some(p=>p.dirty),null,{timeout:8500});
    check(!errors.length,errors.join(" "));
    return "setsOK";
  }catch(e){
    throw Error(stage+" · "+e.message+" · "+errors.join(" ")+" · "+(await page.locator("body").innerText()).slice(0,420));
  }
}
