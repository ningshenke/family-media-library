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
  const summary=$("#books .seriesCard details > summary"),rows=$("#books .seriesCard details > .card");
  const query=$(".issueQuery"),state=$(".issueState"),jump=$(".issuePage");
  const open=async()=>{await click(summary);await query.waitFor();};
  const preview=async()=>{await press(".issueTools button");await $("#spaceDialog").waitFor();};
  const count=async n=>check(await rows.count()===n,"expected "+n+" cards, got "+await rows.count());
  const narrow=async()=>check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.querySelectorAll(".issueTools,.issuePager:not([hidden]),dialog[open]")].every(el=>
      el.getBoundingClientRect().right<=innerWidth && el.scrollWidth<=el.clientWidth+1)),"mobile overflow");
  await open();await count(12);
  check(await jump.locator("option").count()===4,"page count");
  for(const [width,height] of [[320,568],[390,844],[844,390],[1200,800]]){
    await page.setViewportSize({width,height});await narrow();
  }
  await page.setViewportSize({width:360,height:740});
  await preview();
  check(await $("#spaceList input").count()===40,"long preview");
  await press("#spaceToggle");await press("#spaceNext");
  check(await $("#spaceList input:checked").count()===6 &&
    (await $("#spaceSelected").innerText()).startsWith("已选 46 项"),"selection across both pagers");
  await press("#closeSpace");
  await jump.selectOption("3");await count(10);
  check((await rows.last().innerText()).includes("散篇47"),"last page");
  await press("#sync");
  check(await jump.inputValue()==="3","offline retry lost the page");
  await count(10);
  await press(".issuePager:last-child button:first-child");await count(12);
  check(await jump.inputValue()==="2","footer");
  await query.fill("第３话");await count(0);
  check(await $(".issueTools button").isDisabled(),"empty batch");
  await query.fill("第２话–第６话");await count(4);
  await query.fill("散篇44");await count(1);
  await query.fill("通勤");await count(12);
  check(await jump.locator("option").count()===2,"tag lookup");
  await click(summary);await query.waitFor({state:"detached"});await count(0);
  for(const layout of ["grid","list"]){
    await press('#localViews [data-layout="'+layout+'"]');
    await press("#books .seriesCard .compactMore");await open();
    await query.fill("4-6");await count(3);await narrow();
    await click(summary);await query.waitFor({state:"detached"});
  }
  await press('#localViews [data-layout="details"]');
  // A cached shelf mark and an unsent reading position on this device.
  await page.evaluate(async()=>{
    const items=await list("books",owner);
    await transaction(["positions","books"],"readwrite",s=>{
      for(const b of items){
        if(b.series.number===6)s.positions.put({owner,id:b.id,page:0,offset:0,dirty:true,stamp:"pending"});
        if(b.series.number===7)s.books.put({...b,shelfState:{onShelf:true,mark:"finished"}});
      }
    });
  });
  await cold();
  const tag=await $("#copyScope option").filter({hasText:"通勤"}).getAttribute("value");
  await $("#copyScope").selectOption(tag);await idle();await open();
  await query.fill("21");await count(0);await query.fill("");
  await state.selectOption("finished");await count(1);
  check((await rows.first().innerText()).includes("散篇7"),"read state");
  await state.selectOption("pending");await count(1);
  check((await rows.first().innerText()).includes("散篇6"),"pending state");
  await query.fill("6至22");await query.focus();
  await page.evaluate(()=>renderShelf());
  check(await query.inputValue()==="6至22" && await state.inputValue()==="pending" &&
    await query.evaluate(el=>el===document.activeElement),"lost filter or keyboard on refresh");
  await count(1);
  await state.selectOption("");await preview();await narrow();
  const checks=$("#spaceList input");
  check(await checks.count()===15 && await checks.first().isDisabled(),"outside group or missing protection");
  check(await $("#spaceRemove").isDisabled() && !await $("#spaceScope").isVisible(),"implicit selection");
  await $("#spaceQuery").fill("18");check(await checks.count()===1,"preview exact search");
  await $("#spaceQuery").fill("");await press("#spaceToggle");
  check((await $("#spaceSelected").innerText()).startsWith("已选 14 项"),"cross-page selection");
  await page.evaluate(()=>{window.confirm=()=>false;});await press("#spaceRemove");
  check(await page.evaluate(async()=>(await list("books",owner)).length===46),"cancel");
  // Another tab advances to page two and finishes syncing after preview.
  await page.evaluate(async()=>{
    const b=(await list("books",owner)).find(x=>x.series.number===20);
    await transaction(["positions"],"readwrite",s=>read(s.positions.put({
      owner,id:b.id,page:1,offset:0,revision:2,dirty:false,stamp:"synced"
    })));
    window.confirm=q=>q.includes("山行") && q.includes("14 项") && q.includes("服务器原件");
  });
  await press("#spaceRemove");await $("#spaceDialog").waitFor({state:"hidden"});
  check((await $("#message").innerText()).includes("已移除 13 项"),"skipped results");
  await cold();
  check(await page.evaluate(async()=>{
    const books=await list("books",owner),nums=books.map(b=>b.series.number);
    const pos=async n=>one("positions",owner,books.find(b=>b.series.number===n).id);
    return nums.length===33 && nums.every(n=>n!==3 && (n<=6 || n>=20)) &&
      (await pos(6)).dirty && (await pos(20)).page===1;
  }),"wrong copies retained");
  await press("#manageSpace");
  check(await checks.count()===33 && await $("#spaceType").isVisible(),"normal space view");
  await press("#closeSpace");await open();await query.fill("第４７話");await count(1);
  await page.evaluate(async()=>{
    const b=(await list("books",owner)).find(x=>x.series.number===47);
    await transaction(["positions"],"readwrite",s=>read(s.positions.put({
      owner,id:b.id,page:0,offset:0,revision:1,dirty:false,stamp:"refreshed"
    })));
  });
  await press(".issueTools button");
  check(!await $("#spaceDialog").isVisible() && (await $("#message").innerText()).includes("重新筛选"),
    "stale selection silently reused");
  await cold();await open();await query.fill("第４７話");await count(1);
  await click(rows.getByRole("button",{name:"离线阅读",exact:true}));
  await $("#reader").waitFor();
  check(await page.evaluate(id=>current.id===id,last),"wrong issue opened");
  check(!errors.length,errors.join(" / "));
  return {issueManagerOK:true,downloaded:46,selected:14,removed:13,retained:33};
}
