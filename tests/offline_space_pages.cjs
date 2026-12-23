async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s));
  const cold=async()=>{await page.reload();await $("#memberOpen").waitFor();await idle();};
  const offline=flag=>page.context().setOffline(flag);
  const button=name=>$("#seriesDialog").getByRole("button",{name,exact:true});
  await page.setViewportSize({width:360,height:740});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
  await $("#collection").waitFor();
  const entries=await page.evaluate(async()=>(await api("/comic-series")).find(g=>g.folder.endsWith("/山行")).chapters);
  check(entries.length===46 && entries[2].number===4,"hidden slot");
  const last=entries.at(-1).book;
  await page.goto(base+"/offline/?series=1&book="+last);
  const tiles=$("#seriesDialog .seriesTiles button");
  await tiles.first().waitFor();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await click(button("整套全选"));
  await click(button("下载所选"));
  await page.waitForFunction(()=>$("seriesTask").hidden && $("message").textContent.includes("漫画已下载"),null,{timeout:85000});
  await idle();
  await offline(true);await cold();
  const open=async()=>{await press("#manageSpace");await $("#spaceDialog").waitFor();};
  const rows=$("#spaceList label"),selected=$("#spaceSelected"),jump=$("#spacePage");
  const count=async n=>check((await selected.innerText()).startsWith("已选 "+n+" 项"),"selected "+n);
  const confirm=async()=>page.evaluate(()=>{
    const prior=window.confirm;
    window.confirm=q=>{window.confirm=prior;return q.startsWith("从这台设备移除所选");};
  });
  await open();
  check(await rows.count()===40 && await $("#spacePrev").isDisabled(),"first page");
  for(const [width,height] of [[320,568],[844,390],[390,844],[1200,800]]){
    await page.setViewportSize({width,height});
    check(await $("#spaceDialog").evaluate(el=>{
      const box=s=>el.querySelector(s).getBoundingClientRect();
      return el.scrollWidth<=el.clientWidth+1 && box("#spaceList").height>=76 &&
        box("#spaceList").bottom<=box(".spaceEnd").top && box("#spaceRemove").bottom<=innerHeight;
    }),"layout at "+width);
  }
  await rows.first().locator("input").check();
  await press("#spaceNext");
  check(await rows.count()===6 && await $("#spaceNext").isDisabled(),"last page");
  await rows.last().locator("input").check();await count(2);
  await press("#spacePrev");
  check(await rows.first().locator("input").isChecked(),"dropped first selection");
  await press("#spaceToggle");await count(46);
  await press('#spaceState [data-state="selected"]');
  await jump.selectOption("1");
  for(let n=0;n<6;n++){
    await rows.last().locator("input").click();
    await count(45-n);
  }
  check(!await jump.isVisible() && await rows.count()===40,"empty final page");
  await count(40);
  await press('#spaceState [data-state="all"]');await press("#spaceToggle");await count(46);
  // Stop while file 2 is in flight. Control timing, not IndexedDB results.
  await page.evaluate(()=>{
    const original=eraseBook;
    let calls=0;
    eraseBook=async(...args)=>{
      if(++calls===2){
        eraseBook=original;
        await new Promise(resolve=>{window.finishFile=resolve;});
      }
      return original(...args);
    };
  });
  await confirm();await $("#spaceRemove").click();
  await page.waitForFunction(()=>!!window.finishFile);
  check((await $("#spaceProgressText").innerText()).includes("1 / 46"),"progress");
  await $("#closeSpace").click();
  check(await $("#closeSpace").isDisabled(),"stop not registered");
  await page.evaluate(()=>window.finishFile());await idle();
  check((await $("#message").innerText()).includes("剩余 44 项未处理"),"partial result");
  await cold();
  check(await page.evaluate(async()=>(await list("books",owner)).length===44),"resume after stop");
  await open();await press("#spaceToggle");await count(44);
  // Another tab saves a pending position on an off-page item after selection.
  const kept=await page.evaluate(async()=>{
    const books=await list("books",owner);
    const book=books.find(b=>b.series.number===47);
    await transaction(["positions"],"readwrite",s=>read(s.positions.put({
      owner,id:book.id,page:0,offset:0,dirty:true,stamp:"pending"
    })));
    return book.id;
  });
  await confirm();await press("#spaceRemove");
  check(await page.evaluate(async kept=>{
    const books=await list("books",owner);
    return books.length===1 && books[0].id===kept && (await one("positions",owner,kept)).dirty;
  },kept),"partial page removal lost protected copy");
  // Insert metadata only, not invented payloads or downloaded copies.
  await page.evaluate(async()=>{
    await transaction(["jobs"],"readwrite",s=>{
      for(let i=1;i<=5000;i++)s.jobs.add({owner,id:"task"+i,title:"未完"+String(i).padStart(5,"0"),
        format:"txt",gen:String(i),bytes:0});
    });
  });
  await open();
  check(await rows.count()===40 && await $("#spacePage option").count()===126,"unbounded rows");
  check(await $("#spaceToggle").isDisabled(),"bulk selection cannot include pending jobs");
  await count(0);
  await press('#spaceState [data-state="partial"]');
  await jump.selectOption("124");
  check(await rows.count()===40,"last full page");
  await $("#spaceQuery").fill("未完05000");
  check(await rows.count()===1 && !await jump.isVisible(),"search across pages");
  await press("#spaceToggle");await count(1);
  await $("#spaceQuery").fill("");
  await press("#spaceToggle");await count(5000);
  await press('#spaceState [data-state="selected"]');
  check(await rows.count()===40 && await $("#spacePage option").count()===125,"bulk selection truncated");
  await press("#closeSpace");
  await rows.first().waitFor({state:"detached"});
  check(!await $("#spacePage option").count(),"stale DOM");
  check(!errors.length,errors.join(" "));
  return "pagesOK";
}
