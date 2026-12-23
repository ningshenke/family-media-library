async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  page.setDefaultTimeout(8500);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s)),offline=flag=>page.context().setOffline(flag);
  const dialog=$("#seriesDialog");
  const button=name=>dialog.getByRole("button",{name,exact:true});
  const tap=name=>click(button(name));
  const tile=n=>dialog.locator('.seriesTiles [data-number="'+n+'"]');
  const done=()=>page.waitForFunction(()=>$("seriesTask").hidden && $("message").textContent.includes("漫画已下载"),
    null,{timeout:32000});
  const checkFit=async label=>{
    check(await dialog.evaluate(d=>{
      const grid=d.querySelector(".seriesTiles,.batchPage"),foot=d.querySelector(".batchFooter");
      return d.scrollWidth<=d.clientWidth+1 && d.scrollHeight<=d.clientHeight+1 &&
        grid.clientHeight>=46 && foot.getBoundingClientRect().bottom<=innerHeight+1 &&
        foot.scrollWidth<=foot.clientWidth+1 && grid.scrollWidth<=grid.clientWidth+1;
    }),"overflow "+label);
  };
  const label=()=>$(".batchCount").textContent();
  const range=async(a,b)=>{
    await $(".batchRange input").first().fill(a);
    await $(".batchRange input").last().fill(b);
    await tap("选范围");
  };
  let stage="setup";
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    await $("#collection").waitFor();
    const chapters=await page.evaluate(async()=>(await api("/comic-series?offline=1"))[0].chapters);
    const id=(n,format)=>chapters.find(c=>c.number===n && (!format || c.format===format)).book;
    const pick=n=>dialog.locator('[data-id="'+id(n)+'"]');
    await page.goto(base+"/offline/?series=1&book="+id(1));
    await pick(1).waitFor();
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await click(pick(1));await tap("25–48");await click(pick(30));await tap("下载所选");
    await done();await idle();
    stage="capacity and paging";
    await press("#manageSpace");await press("#budgetEdit");
    await $("#budgetUnit").selectOption("MiB");await $("#budgetAmount").fill("1");
    await press("#budgetSave");await $("#budgetDialog").waitFor({state:"hidden"});await press("#closeSpace");
    await press("#books .localMissed");await tap("批量补下载");await tap("全选");await tap("核对所选");
    const feedback=$(".batchFeedback");
    check((await feedback.innerText()).includes("额度剩余") && (await feedback.innerText()).includes("可能不足"),
      "ignored account budget "+await feedback.innerText());
    await tap("下一组");
    check(await dialog.getByRole("combobox",{name:"第 29 话的版本"}).isVisible(),"missing final page");
    await tap("待选 1 话");
    await dialog.getByRole("combobox",{name:"第 3 话的版本"}).waitFor();
    await tap("关闭");await idle();
    check(await page.evaluate(async()=>(await list("books",owner)).length===2 &&
      !(await seriesQueue.current(owner))),"review submitted by close");
    stage="offline";
    await offline(true);await page.reload();
    await press("#books .localMissed");
    await tap("批量补下载");
    check(await label()==="已选 25 / 25","selection lost on close "+await label());
    await tap("清空选择");
    check(await label()==="已选 0 / 25","wrong scope "+await label());
    await range("8","3");
    check(await label()==="已选 0 / 25","invalid range");
    await tap("全选");
    check(await label()==="已选 25 / 25","lost range");
    await tap("清空");
    await range("第２话","７");
    check(await label()==="已选 3 / 25","hidden, started, duplicate included "+await label());
    await click(tile(8));
    await tap("25–29");await click(tile(29));await tap("3–24");
    check(await label()==="已选 5 / 25" && await tile(8).getAttribute("aria-pressed")==="true","cross section lost");
    stage="sizes";
    for(const [width,height] of [[320,568],[844,390],[1180,760],[390,844]]){
      await page.setViewportSize({width,height});
      await checkFit("groups "+width);
    }
    await tap("核对所选");
    check((await $(".batchFeedback").innerText()).includes("联网") && await label()==="已选 5 / 25","offline retry");
    stage="review";
    await offline(false);await tap("核对所选");
    const choice=n=>dialog.getByRole("combobox",{name:"第 "+n+" 话的版本"});
    await choice(3).waitFor();
    check(await button("确认下载").isDisabled() && await choice(3).inputValue()==="","automatic edition");
    await choice(3).selectOption(id(3,"comic-dir"));
    check((await $(".batchFeedback").innerText()).includes("1 话大小未知"),"missing estimate");
    await choice(6).selectOption("skip");
    check(await label()==="共 4 话","skipped issue selected");
    await tap("调整选择");await tap("核对所选");
    check(await choice(3).inputValue()===id(3,"comic-dir") && await choice(6).inputValue()==="skip","edit lost");
    for(const [width,height] of [[320,568],[844,390],[390,844]]){
      await page.setViewportSize({width,height});await checkFit("review "+width);
    }
    stage="concurrent change";
    const other=await page.request.post(base+"/api/v1/auth/login",{data:{name:"sample",password:FIXTURE_PASSWORD}});
    const headers={Authorization:"Bearer "+(await other.json()).token};
    const url=base+"/api/v1/me/organizer?space=all&page=0&order=series";
    const {owner,revision}=await (await page.request.get(url,{headers})).json();
    const change={op:"hide",hidden:true,files:[{id:id(8),kind:"books"}]};
    check((await page.request.put(url,{headers,data:{owner,revision,change}})).ok(),"remote hide");
    await tap("确认下载");
    const verify=await $(".batchNotice").innerText();
    check(verify.includes("重新确认") && verify.includes("1 话") && !await choice(8).count(),"stale issue "+verify);
    check(await choice(3).inputValue()===id(3,"comic-dir") && await label()==="共 3 话","other choices lost");
    check(await page.evaluate(async()=>!(await seriesQueue.current(owner)) && (await list("books",owner)).length===2),
      "started before reconfirmation");
    stage="download";
    await tap("确认下载");await done();await idle();
    await offline(true);await page.reload();await $("#books .localMissed").waitFor();await idle();
    const actual=await page.evaluate(async()=>(await list("books",owner)).map(b=>b.id).sort());
    check(JSON.stringify(actual)===JSON.stringify([id(1),id(3,"comic-dir"),id(4),id(29),id(30)].sort()),"wrong files");
    await press("#books .localDirectoryOpen");
    await press('.directoryFilters [data-state="missing"]');await tap("批量补下载");
    await range("49","55");
    check(await label()==="已选 4 / 45","hidden and sparse range "+await label());
    await tap("返回选话");
    check(await $('.directoryFilters [data-state="missing"]').getAttribute("aria-pressed")==="true","wrong origin");
    check(!errors.length,errors.join(","));
    return "batchOK";
  }catch(e){throw Error(stage+": "+e.message+" "+errors.join(" ")+" "+(await dialog.innerText().catch(()=>"")).slice(-230));}
}
