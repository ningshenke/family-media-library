async page=>{
  const errors=[];
  const $=s=>page.locator(s),id=s=>$("#"+s);
  const check=(v,msg)=>{if(!v)throw Error(msg);};
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const click=async el=>{await idle();await el.click();await idle();};
  const press=s=>click(id(s));
  const restart=async()=>{await page.reload();await id("copyBrowse").waitFor();await idle();};
  let stage="download";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await id("collection").waitFor();await press("moreViews");await press("openOrganizer");
    await click($('[data-space="folder"]'));
    await click($(".orgFolder").filter({hasText:"随身"}).first());
    await click($("#orgGroup .orgDownload"));await $("#groupDownload[open]").waitFor();
    await click(page.getByRole("button",{name:"开始下载",exact:true}));
    await page.waitForFunction(()=>$("groupTask").hidden && $("message").textContent.includes("分组下载完成"),null,{timeout:45000});
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await press("sync");
    const enter=async()=>{
      await press("memberOpen");await press("memberBatchOpen");await id("memberBatch").waitFor();
    };
    const member=id("memberDialog");
    const file=name=>$("#bulkRows label").filter({hasText:name});
    const group=name=>$("#bulkRows .bulkGroup").filter({has:page.locator("strong",{hasText:name})});
    const op=async(name,action)=>click(group(name).locator("[data-op="+action+"]"));
    const pending=n=>page.waitForFunction(n=>copyVisibility.pending()===n,n);
    const step=()=>press("bulkNext");
    const checkFit=async label=>{
      check(await member.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1),label+" panel");
      check(await id("bulkNext").evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),label+" submit");
      check(await id("bulkScroll").evaluate(el=>el.clientHeight>65 && el.scrollWidth<=el.clientWidth+1),label+" rows");
    };
    const mark=async()=>{
      await id("bulkFind").fill("林间");await press("bulkAll");
      await id("bulkFind").fill("山河");await click(file("山河纪行"));
      await id("bulkFind").fill("");await id("bulkScope").selectOption("chosen");
      check(await $("#bulkRows label").count()===2 && !await file("潮声").count(),"across filters");
      await step();await op("旅途","add");await op("书房","remove");await op("收藏","add");
      await op("归档","add");await op("归档","add");await op("归档","add");
      await id("bulkFind").fill("旅途");await press("bulkTag");
      check((await id("bulkError").innerText()).includes("同名"),"duplicate tag");
      await id("bulkFind").fill("同行");await press("bulkTag");
      await id("bulkFind").fill("假日");await press("bulkFolder");
      await id("bulkScope").selectOption("chosen");
      check(await $("#bulkRows .bulkGroup").count()===6,"6 groups");
    };
    stage="cold offline";
    await page.context().setOffline(true);await restart();
    await enter();await mark();
    stage="sizes";
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      await checkFit("groups "+width);
    }
    stage="review and back";
    await step();await checkFit(stage);
    check((await id("bulkHint").innerText()).includes("11/200"),"actual queue");
    const verify=await id("bulkRows").innerText();
    check(verify.includes("加入 8 项 · 移出 1 项") && verify.includes("2 个文件将隐藏"),verify);
    check(await $(".bulkFile").count()===2,"file breakdown");
    await press("bulkBack");
    check(await $("#bulkRows .bulkGroup").count()===6,"preserve action filters");
    await page.keyboard.press("Escape");
    check(await $("#bulkRows label input:checked").count()===2,"back preserves files");
    await step();await step();await step();await pending(11);
    stage="undo after cold restart";
    await restart();await enter();await checkFit("undo");
    check(await $("#bulkRows label").count()===3,"two hidden");
    await press("bulkUndo");await press("bulkUndo");await pending(0);
    await enter();
    check(await $("#bulkRows label").count()===5 && await id("bulkHistory").isHidden(),"undo");
    await mark();await step();await step();await pending(11);
    stage="change one hidden file";
    await enter();await id("bulkScope").selectOption("hidden");
    check(await $("#bulkRows label").count()===2,"hidden search");
    await click(file("林间手记"));await step();await op("归档","remove");await step();
    check((await id("bulkRows").innerText()).includes("1 个将恢复显示"),"preview restore");
    await step();await pending(10);
    stage="lost ack";
    let writes=0,attempts=0;
    await page.route("**/me/organizer/copies",async route=>{
      if(route.request().method()!=="PUT")return route.continue();
      attempts++;
      const body=route.request().postDataJSON();
      if(body.changes.length===10 && (await route.fetch()).ok())writes++;
      await route.abort();
    });
    await page.context().setOffline(false);
    await id("copyWarning").waitFor({timeout:16000});
    check(writes===1,"one accepted write");
    await press("sync");
    check(attempts===1,"unexpected PUT retry "+attempts);
    await pending(0);
    check(attempts===1,"replayed after lost response");
    await enter();check(await id("bulkHistory").isHidden(),"stale undo");
    await press("bulkBack");await press("memberClose");
    await press("signOut");
    check(!await $("#bulkRows *").count() && await id("memberOpen").isHidden(),"sign out");
    check(!errors.length,errors.join(","));
    return {offlineBatchOK:true};
  }catch(e){throw Error(stage+" "+e.message+" "+errors.join(","));}
}
