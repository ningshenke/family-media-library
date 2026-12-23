async page=>{
  const $=s=>page.locator(s),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const base=new URL(page.url()).origin;
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy]"));
  const press=async s=>{await idle();await $(s).first().click();await idle();};
  const dialog=$("#groupDownload"),rows=dialog.locator(".batchRows label");
  const fill="#savedRun .fillReadingRun",start="#groupDownload .batchMain";
  const copies=()=>page.evaluate(async()=>(await list("books",owner)).map(b=>[b.id,b.gen,b.plan.count]));
  const done=n=>page.waitForFunction(n=>$("groupTask").hidden &&
    $("savedRun").textContent.includes("本机可读 "+n+" 本"),n);
  const open=async()=>{await press(fill);await rows.first().waitFor();};
  let stage="login",release;
  page.setDefaultTimeout(8000);
  try{
    await page.setViewportSize({width:360,height:780});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
    await press("#enter");await $("#collection").waitFor();
    const ids=await page.evaluate(async()=>(await api("/me/organizer/reading")).list.items.map(x=>x[0]));
    stage="prepare one whole book and one excerpt";
    for(const i of [0,3]){
      await page.goto(base+"/offline/?book="+ids[i]);
      await $("#download").waitFor();await idle();
      if(i===3){
        await press("#pickByPage");await $("#first").fill("3");await $("#last").fill("3");
      }
      await press("#download");
      await page.waitForFunction(name=>document.querySelector("#message").textContent.includes("已下载《"+name+"》") &&
        document.querySelector("#books").textContent.includes(name),i===0?"小记1":"小记47");
    }
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    const firstCopies=await copies();
    check(firstCopies.length===2 && firstCopies.find(b=>b[0]===ids[0])?.[2]===2,
      "copies "+JSON.stringify(firstCopies.map(b=>[ids.indexOf(b[0]),b[2]])));
    await done(1);
    const before=await copies(),whole=before.find(b=>b[0]===ids[0]);
    check(before.find(b=>b[0]===ids[3])[2]===1,"excerpt");
    stage="preview";
    await press("#savedRun .runHeading button");
    await press("#runPicker .fillReadingRun");await rows.first().waitFor();
    check(await rows.count()===4 && (await rows.allInnerTexts()).map(t=>t.trim()).join("|")==="2 · 小记2|3 · 小记3|4 · 小记47|5 · 第3话",
      "wrong gaps "+(await rows.allInnerTexts()).join());
    check((await dialog.innerText()).includes("补全选章"),"missing excerpt hint");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
      await page.setViewportSize({width,height});
      check(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().height<=innerHeight),"overflow "+width);
    }
    stage="stale confirmation";
    await page.evaluate(async()=>{
      const path="/me/organizer/reading",r=await call(path);
      await call(path,"POST",{owner,revision:r.revision,change:{op:"advance",index:0,book:r.list.items[0][0]}});
    });
    await press(start);
    await dialog.getByRole("alert").getByText(/变化/).first().waitFor();
    check(await page.evaluate(async()=>!await groupDownloads.current(owner)),"stale batch saved");
    await press('#groupDownload [aria-label="关闭下载预览"]');
    await press("#sync");await open();
    await rows.nth(1).locator("input").uncheck();
    check((await dialog.innerText()).includes("待下载 3 项"),"individual checkbox");
    stage="interrupt partial expansion";
    const gate=new Promise(r=>release=r);
    let seen=false;
    const received=[];
    await page.route("**/books/*/offline/pages",async route=>{
      const req=route.request(),id=req.url().split("/").at(-3);
      received.push(id);
      if(id===ids[3] && !seen){
        seen=true;
        check(req.postDataJSON().known?.[2],"excerpt bytes not reused");
        await gate;return route.abort().catch(()=>{});
      }
      await route.continue();
    });
    const waiting=page.waitForRequest(req=>req.url().endsWith("/"+ids[3]+"/offline/pages"));
    await press(start);await waiting;
    await $("#groupTask").getByText("暂停本批").click();
    release();
    await $("#groupTask").getByText("继续本批").waitFor();
    const saved=await page.evaluate(async()=>groupDownloads.current(owner));
    check(saved.done===1 && saved.items.map(m=>m.number).join()==="4,5" &&
      !JSON.stringify(saved).includes("小记"),"resume task order or privacy");
    check((await copies()).find(b=>b[0]===ids[3])[2]===1,"old copy overwritten while interrupted");
    stage="resume";
    // Reopen the shelf itself, without the single-book picker query.
    await page.goto(base+"/offline/");await idle();
    await $("#groupTask").getByText("继续本批").click();
    await done(4);
    check(!received.includes(ids[0]) && !received.includes(ids[2]),"excluded file was requested");
    check((await copies()).some(b=>b.join()===whole.join()),"whole copy replaced");
    await open();check(await rows.count()===1 && (await rows.innerText()).includes("3 · 小记3"),"only remaining book");
    await press(start);await done(5);
    check(!await $(fill).count(),"fill still offered");
    stage="offline cold launch";
    await page.context().setOffline(true);
    await page.reload();await press("#savedRun .runHeading button");
    check(await $("#runPicker .runItems button:enabled").count()===5,"incomplete list");
    await press("#runPicker .runItems button:nth-child(4)");
    await $("#text").waitFor();
    check(await page.evaluate(()=>current.title==="小记47" && current.plan.count>1 &&
      offlineOffset===100 && $("text").textContent.includes("青石板")),"lost reading position");
    check(!errors.length,errors.join(";"));
    return "filledRun";
  }catch(e){
    const state=await page.evaluate(()=>["books","message","savedRun","groupDownload","groupTask"].map(id=>
      document.getElementById(id)?.textContent?.trim().slice(0,190)));
    const extra=await page.evaluate(async()=>typeof copyGroups==="undefined" || !owner ? "" :
      (await list("books",owner)).map(b=>[b.title,b.plan.count,localGroups.view().entry(b)?.hidden]));
    throw Error(stage+" "+JSON.stringify(extra)+" "+JSON.stringify(state)+" "+errors.join(";")+" "+e.message);
  }finally{release?.();}
}
