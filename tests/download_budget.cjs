async page=>{
  const base=new URL(page.url()).origin;
  page.setDefaultTimeout(9500);
  const $=(s,p=page)=>p.locator("#"+s);
  const idle=(p=page)=>p.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const click=async(s,p=page)=>{await idle(p);await $(s,p).click();};
  const label=name=>page.getByRole("button",{name,exact:true});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(pass,msg)=>{if(!pass)throw Error(msg);};
  const sign=async name=>{
    await $("name").fill(name);await $("password").fill(FIXTURE_PASSWORD);
    await click("enter");await $("collection").waitFor();
    await page.goto(base+"/offline/");await idle();
  };
  const editor=async(p=page)=>{
    await click("manageSpace",p);await click("budgetEdit",p);
    await $("budgetDialog",p).waitFor();
  };
  const limit=async(n,p=page)=>{
    if(n){
      await $("budgetUnit",p).selectOption("MiB");await $("budgetAmount",p).fill(""+n);
      await click("budgetSave",p);
    }else await click("budgetOff",p);
    await $("budgetDialog",p).waitFor({state:"hidden"});await idle(p);await click("closeSpace",p);
  };
  const progress=pattern=>$("groupTask").filter({hasText:pattern}).waitFor();
  const total=()=>page.evaluate(async()=> (await mediaStore.rows("items",owner))[0]?.bytes);
  let stage="settings",other,release;
  try{
    await page.setViewportSize({width:390,height:844});
    await sign("sample");await editor();
    check(await $("budgetOff").isDisabled(),"default must not limit existing installs");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      for(const name of ["budgetDialog","spaceDialog"])
        check(await $(name).evaluate(el=>el.scrollWidth<=el.clientWidth+1),"overflow "+name+width);
    }
    await $("budgetAmount").fill("0");check(await $("budgetSave").isDisabled(),"accepted zero");
    await limit(1);
    stage="preflight";
    await page.goto(base+"/");await $("collection").waitFor();
    await click("moreViews");
    // Keep the first page in flight while the user switches to folders.
    let unblock,started;
    const delayed=new Promise(r=>unblock=r),loading=new Promise(r=>started=r);
    await page.route("**/api/v1/me/organizer?*",async route=>{
      started();await delayed;await route.continue();
    },{times:1});
    try{
      await click("openOrganizer");
      await Promise.race([loading,page.waitForTimeout(2500)]);
      check(await $("organizer").getAttribute("aria-busy")==="true","initial read not pending");
      await page.locator('[data-space="folder"]').click();
      await page.locator(".orgFolder").first().waitFor();
    }finally{unblock();}
    await page.locator(".orgFolder").first().click();
    await page.locator("#orgGroup .orgDownload").click();await $("groupDownload").waitFor();
    check((await $("groupDownload").innerText()).includes("预计空间不足"),"no warning");
    const ranges=[];
    let waiting;
    const gate=new Promise(r=>release=r),second=new Promise(r=>waiting=r);
    await page.route("**/api/v1/offline/media/audio/*",async route=>{
      const range=route.request().headers().range;
      if(range){
        ranges.push(range);
        if(ranges.length===2){waiting();await gate;}
      }
      await route.continue();
    });
    await label("开始下载").click();
    await progress(/超出下载上限/);
    check(!ranges.length && await total()===0,"requested unstoreable data");
    stage="live cap change";
    await editor();await limit(7);
    await page.evaluate(()=>Object.defineProperty(navigator.storage,"estimate",{
      configurable:true,value:async()=>({quota:4194304,usage:3145728})
    }));
    await label("重试未完成项").click();await progress(/可用空间还差/);
    check(!ranges.length && await total()===0,"ignored site quota");
    await page.evaluate(()=>{delete navigator.storage.estimate;});
    other=await page.context().newPage();
    await other.goto(base+"/offline/");await editor(other);
    await label("重试未完成项").click();
    await Promise.race([second,page.waitForTimeout(8500)]);
    check(ranges.length===2 && await total()===2097152,"expected saved prefix");
    await limit(2,other);
    release();
    await progress(/超出下载上限/);
    await other.close();other=null;
    check(await total()===2097152,"wrote past revised budget");
    stage="restart with partial data";
    await page.reload();await idle();await editor();
    check((await $("budgetNow").innerText()).includes("2.0 MiB") && await $("budgetAmount").inputValue()==="2","lost state");
    await limit(6);
    await label("重试未完成项").click();
    await page.waitForFunction(()=>document.getElementById("message").textContent.includes("分组下载完成"));
    check(ranges.length===4 && ranges[2]===ranges[1] && ranges[2].startsWith("bytes=2097152-"),"wrong offset "+ranges);
    const digest=await page.evaluate(async()=>{
      const [song]=await mediaStore.rows("items",owner);
      const data=await mediaStore.playback(owner,song.key);
      return sha256(new Uint8Array(await data.blob.arrayBuffer()));
    });
    stage="book cannot exceed remaining budget";
    await click("catalog");await $("catalogBook").selectOption({label:"春雨"});await click("download");
    await $("message").filter({hasText:"超出下载上限"}).waitFor();
    check(await page.evaluate(async()=>(await list("books",owner)).length===0 && (await list("jobs",owner)).length===1),"published incomplete book");
    await editor();await limit(8);await label("继续下载").first().click();
    await $("books").getByText("春雨",{exact:true}).first().waitFor();
    check(await total()===6240044,"lost complete copy");
    stage="stale settings and second member";
    await editor();other=await page.context().newPage();
    await other.goto(base+"/offline/");await editor(other);await limit(9,other);
    await click("budgetSave");await $("budgetPlan").filter({hasText:"其他窗口更新"}).waitFor();
    await other.close();other=null;
    await click("budgetBack");await click("closeSpace");
    await click("signOut");await idle();await page.goto(base+"/");await sign("second");await editor();
    check(await $("budgetOff").isDisabled() && (await $("budgetNow").innerText()).includes("已计入 0 B"),"account leakage");
    await limit(3);
    stage="simultaneous pending writes";
    other=await page.context().newPage();
    await other.goto(base+"/offline/");await idle(other);
    // Hold just the commit callback open. No placeholder file should be published.
    await page.evaluate(()=>{
      window.pendingWrite=downloadBudget.store(owner,2097152,()=>new Promise(resolve=>{
        window.abortTestWrite=()=>resolve(false);
      }));
    });
    await page.waitForFunction(()=>!!window.abortTestWrite);
    const probe=()=>other.evaluate(async()=>{
      let called=false;
      try{
        await downloadBudget.store(owner,2097152,()=>{called=true;return false;});
        return called?"allowed":"skipped";
      }catch(e){return called?"overlap":e.issue;}
    });
    check(await probe()==="limit","two tabs exceeded the limit");
    await page.evaluate(()=>{window.abortTestWrite();return window.pendingWrite;});
    check(await probe()==="allowed","failed write retained the reservation");
    await other.close();other=null;
    await editor();await limit(0);
    check(!errors.length,errors.join(","));
    return {budgetOK:true,digest};
  }catch(e){
    const report=await page.evaluate(()=>["message","groupTask","budgetPlan","budgetNow","spaceInfo","taskRows","orgTabs","orgScroll"].map(id=>
      document.getElementById(id)?.textContent?.slice(0,104)).join(" / ")).catch(()=>"");
    throw Error([stage,report,errors,String(e).slice(0,365)].join(" | "));
  }finally{release?.();await other?.close();}
}