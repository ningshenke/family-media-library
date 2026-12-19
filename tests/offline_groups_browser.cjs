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
    await login("sample");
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
    await id("mediaKind").selectOption("audiobook");await pick("第一章");await pick("第二章");
    await id("mediaKind").selectOption("video");await pick("山河纪行");
    await press("mediaDownload");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("所选影音已下载"),null,{timeout:24000});
    await press("mediaBack");await idle();
    const scope=id("copyScope");
    const select=async text=>{
      const value=await scope.evaluate((e,text)=>Array.from(e.options).find(o=>o.text.startsWith(text))?.value,text);
      check(value!==undefined,"missing group "+text);
      await scope.selectOption(value);await idle();
    };
    stage="check group names and cached copies";
    await scope.waitFor({timeout:6000});
    check(!(await scope.innerText()).includes("未下载分组"),"uncached group");
    check(await page.evaluate(async()=>{
      const items=(await copyGroups.read(owner)).items;
      return items.length===8 && !items.some(row=>row.hidden);
    }),"8 ready files");
    await select("随身");
    check(await shown.count()===3 && !await local("山河纪行").count(),"scope at copy level");
    check((await scope.innerText()).includes("随身 · 4"),"per chapter count");
    stage="hide tag on this device";
    await page.goto(base+"/");
    await id("collection").waitFor();
    await press("moreViews");await press("openOrganizer");
    await click(page.locator('[data-space="tag"]'));
    await click(page.locator(".orgFolder").filter({hasText:"归档"}));
    await click(button(id("orgGroup"),"隐藏标签"));
    await button(id("orgGroup"),"恢复标签").waitFor();
    await page.waitForFunction(()=>!document.getElementById("organizer").hasAttribute("aria-busy"));
    stage="cold offline";
    await page.context().setOffline(true);
    await page.goto(base+"/offline/");
    await scope.waitFor({timeout:9000});await idle();
    check((await scope.innerText()).includes("隐藏区 · 3"),"tag edit not persisted before offline");
    check(!await local("山间小路").count() && !(await shelf.textContent()).includes("第002话"),"hidden book or comic leaked");
    check(await shown.count()===5,"unexpected default cards");
    for(const width of [320,390,1200]){
      await page.setViewportSize({width,height:720});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"overflow "+width);
    }
    await id("localQuery").fill("山间小路");
    check(!await shown.count(),"hidden search");
    await id("localQuery").fill("出游");check(await shown.count()===2,"search tag");
    await select("隐藏区");
    check(await shown.count()===3 && await local("山间小路").count()===1,"recover hidden copies");
    await select("随身");
    check(await shown.count()===3 && !await local("山间小路").count(),"visible group");
    const comic=shelf.locator(".seriesCard");
    check((await comic.textContent()).includes("第001话") && !(await comic.textContent()).includes("第002话"),"comic grouping");
    check(await page.evaluate(async()=>{
      const m=(await mediaStore.rows("items",owner)).find(m=>m.title==="第一章");
      const plan=await mediaStore.audioPlan({id:m.id,gen:m.generation,kind:m.kind,owner,group:localGroups.scope()});
      return plan.tracks.length===1 && plan.tracks[0].title==="第一章";
    }),"native queue escaped scope");
    stage="play one chapter without hidden neighbor";
    await click(button(local("第一章"),"离线播放"));
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.currentTime>.1);
    check(!(await id("mediaSaved").textContent()).includes("第二章"),"hidden chapter in local playback");
    await id("mediaNow").locator("audio").evaluate(a=>a.currentTime=a.duration-.25);
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.ended);
    await press("mediaBack");await idle();
    await select("夜航");
    check(await shown.count()===2 && await local("林间手记").count()===1,"overlap");
    stage="read and return";
    await click(local("林间手记").locator(".primary").first());
    await id("reader").waitFor();await idle();
    await page.keyboard.press("PageDown");await idle();
    await page.waitForFunction(()=>offlineOffset>0 || activePage.number>0);
    await press("openChapters");await press("leaveBook");await idle();
    check(await shown.count()===2 && (await scope.evaluate(e=>e.selectedOptions[0].text)).startsWith("夜航"),"lost selection");
    await press("manageSpace");await id("spaceDialog").waitFor();
    check(await id("spaceList").locator("label").count()===8,"space omitted hidden copies");
    await page.keyboard.press("Escape");
    stage="reconnect";
    await page.context().setOffline(false);
    await id("localFlags").waitFor({state:"hidden",timeout:18000});
    await press("sync");await idle();
    await press("signOut");await idle();
    check(!await scope.locator("option").count() && !await shown.count(),"sign out");
    await page.goto(base+"/");await login("second");
    check(!await shown.count() && !await scope.isVisible() && !(await scope.textContent()).includes("随身"),"other account");
    check(!errors.length,errors.join(","));
    return {copyGroupsOK:true};
  }catch(e){
    const info=await page.evaluate(()=>["message","mediaStatus","copyScope","orgMessage","copyWarning"].map(k=>
      document.getElementById(k)?.innerText?.slice(0,125)).join(" ")).catch(()=>"");
    throw Error(stage+" "+info+" "+errors.join(", ").slice(0,180)+" "+e.message.slice(0,340));
  }finally{await page.context().setOffline(false);}
}
