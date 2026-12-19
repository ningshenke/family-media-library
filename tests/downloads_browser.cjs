async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async button=>{await idle();await button.click({timeout:6500});};
  const press=s=>click(id(s));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const button=(el,name)=>el.getByRole("button",{name,exact:true});
  const shelf=id("books"),shown=shelf.locator(":scope > .localBook:visible");
  const local=name=>shelf.locator(":scope > .localBook").filter({hasText:name});
  const type=key=>click(id("localTypes").locator('[data-type="'+key+'"]'));
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  async function login(name){
    await id("name").fill(name);await id("password").fill(FIXTURE_PASSWORD);
    await press("enter");await id("collection").waitFor();
    await page.goto(base+"/offline/");
    await idle();
  }
  let stage="add books";
  try{
    await page.setViewportSize({width:390,height:844});
    await login("馆员");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    for(const name of ["林间手记","山间小路"]){
      await press("catalog");
      await id("catalogBook").selectOption({label:name});
      await press("download");
      await local(name).waitFor({timeout:7500});
    }
    await press("seriesCatalog");
    const dialog=id("seriesDialog");
    for(const n of [1,2])await click(dialog.locator(".seriesTiles button").filter({hasText:"第00"+n+"话"}));
    await click(button(dialog,"下载所选"));
    await page.waitForFunction(()=>document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:25000});
    stage="download audio and video";
    await press("mediaOpen");
    await click(id("mediaSearch").getByRole("button"));
    async function pick(label){
      await id("mediaMatches").getByRole("checkbox",{name:new RegExp("^"+label+"(?: ·|$)")}).check();
    }
    await pick("潮声");
    await id("mediaKind").selectOption("audiobook");await pick("第一章");
    await id("mediaKind").selectOption("video");await pick("山河纪行");
    const ranges=[];
    await page.route("**/api/v1/offline/media/audio/*",async route=>{
      const range=route.request().headers().range;
      if(range?.startsWith("bytes=2097152-")){
        ranges.push(range);
        if(ranges.length===1)return route.abort();
      }
      return route.continue();
    });
    await press("mediaDownload");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("未完成"),null,{timeout:12000});
    await press("mediaBack");await idle();
    stage="resume";
    check((await id("disk").innerText()).includes("含未完成 2.0 MiB"),"missing partial bytes");
    await page.reload();
    await button(id("mediaJobs"),"重试下载").waitFor({timeout:5500});
    await press("taskSwitch");
    check(!await id("taskRows").isVisible() && (await id("taskSwitch").innerText()).includes("1 项失败"),
      "collapsed queue hid the failure");
    await press("taskSwitch");
    check((await id("mediaJobs").innerText()).includes("连接中断"),"failure cause not retained");
    await click(button(id("mediaJobs"),"重试下载"));
    await local("潮声").waitFor({timeout:7000});await idle();
    check(ranges.length===2 && ranges[0]===ranges[1],"did not resume the interrupted chunk");
    check(await shown.count()===6,"unexpected collection");
    stage="offline shelf";
    await page.context().setOffline(true);await page.reload();
    await local("潮声").waitFor({timeout:7500});await idle();
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
        document.getElementById("localTypes").scrollWidth<=document.getElementById("localTypes").clientWidth &&
        [...document.querySelectorAll(".localBook")].every(b=>b.scrollWidth<=b.clientWidth+1)),"overflow at "+width);
    }
    await id("localQuery").fill("山");
    check(await shown.count()===3,"book, film and audio collection search");
    await type("video");check(await shown.count()===1,"movie filter");
    await id("localQuery").fill("");await type("all");
    await id("localOrder").selectOption("size");
    check((await shown.first().innerText()).includes("潮声"),"largest first");
    stage="offline play";
    await click(button(local("山河纪行"),"离线播放"));
    await page.waitForFunction(()=>document.querySelector("#mediaNow video")?.videoWidth>0);
    await id("mediaNow").locator("video").evaluate(v=>{v.pause();v.currentTime=6;});
    await page.waitForFunction(async()=>(await mediaStore.rows("points",owner)).some(p=>p.kind==="video" && p.dirty && p.positionMs>5000));
    await press("mediaBack");await idle();
    await id("localOrder").selectOption("recent");
    check((await shown.first().innerText()).includes("山河纪行"),"recent activity");
    stage="space";
    await press("manageSpace");await id("spaceDialog").waitFor();
    const line=name=>id("spaceList").locator("label").filter({hasText:name});
    check(await line("山河纪行").locator("input").isDisabled(),"dirty position selectable");
    check(await id("spaceList").locator("label").count()===7,"issues not listed");
    await id("spaceType").selectOption("book");
    await press("spaceToggle");
    check((await id("spaceSelected").innerText()).includes("2 项"),"category selection");
    // Playwright CLI yields control to its caller on a native modal. Reply
    // once in the fixture page so the same run checks what was actually kept.
    async function remove(accept,count){
      await page.evaluate(({accept,count})=>{
        const original=window.confirm;
        window.removalPrompt=false;
        window.confirm=message=>{
          window.confirm=original;
          window.removalPrompt=message.startsWith("从这台设备移除所选 "+count+" 项下载") &&
            message.endsWith("服务器原件会保留。");
          return accept && window.removalPrompt;
        };
      },{accept,count});
      await press("spaceRemove");await idle();
      check(await page.evaluate(()=>window.removalPrompt),"unexpected removal prompt");
    }
    await remove(false,2);
    check(await id("spaceDialog").isVisible() && await local("林间手记").count()===1,"cancel changed downloads");
    await page.evaluate(async()=>{
      const book=(await list("books",owner)).find(b=>b.title==="山间小路");
      await saveLocalPosition(owner,book.id,0,4);
    });
    await id("spaceType").selectOption("music");
    await press("spaceToggle");
    await remove(true,3);
    check((await id("message").innerText()).includes("已移除 2 项"),"late draft was not protected");
    await page.reload();await local("山间小路").waitFor();await idle();
    check(await shown.count()===4 && !await local("潮声").count() &&
      !await local("林间手记").count(),"unexpected rows after cleanup");
    check(await page.evaluate(async()=>{
      const point=(await list("positions",owner)).find(p=>p.offset===4);
      return point?.dirty && (await mediaStore.rows("points",owner)).some(p=>p.kind==="video" && p.dirty);
    }),"unsynced data lost");
    stage="reconnect";
    await page.context().setOffline(false);
    await id("localFlags").waitFor({state:"hidden",timeout:14000});
    check(await page.evaluate(async()=>!(await list("positions",owner)).some(p=>p.dirty) &&
      !(await mediaStore.rows("points",owner)).some(p=>p.dirty)),"sync status cleared before drafts");
    await press("signOut");await idle();
    check(!await shown.count() && !await id("spaceList").locator("label").count(),"sign-out content");
    await page.goto(base+"/");await login("读者");
    check(!await shown.count() && (await id("disk").innerText()).includes("0 B"),"downloads crossed accounts");
    check(!errors.length,errors.join(", "));
    return {localDownloads:true};
  }catch(e){
    const info=await page.evaluate(()=>["message","mediaStatus","disk","localEmpty"].map(id=>
      document.getElementById(id)?.textContent.slice(0,120)).join(" ")).catch(()=>"");
    throw Error(stage+" "+info+" "+errors.join(", ").slice(0,110)+" "+e.message.slice(0,300));
  }finally{await page.context().setOffline(false);}
}
