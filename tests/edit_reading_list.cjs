async page=>{
  const $=s=>page.locator(s),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(8000);
  const base=new URL(page.url()).origin;
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s).first());
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const titles=()=>$(".arrangeTitle strong").allTextContents();
  const inspect=()=>page.evaluate(async()=>{
    const path="/me/organizer/reading/lists",d=await api(path);
    const {id,revision}=d.lists[0];
    return api(path,"POST",{owner:d.owner,change:{op:"inspect",id,revision}});
  });
  const open=async()=>{await press(".orgNamedRuns");await press(".orgArrangeRun");await $(".arrangeRows").waitFor();};
  let stage="login";
  try{
    await page.setViewportSize({width:360,height:780});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
    await press("#enter");await press("#moreViews");await press("#openOrganizer");
    await open();
    stage="layout";
    for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r(true))));
      check(await $("#orgEdit").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        [...d.querySelectorAll(".arrangeActions button,#orgSave,#orgCancel,.arrangeTools input")].every(el=>{
          const b=el.getBoundingClientRect();
          return b.left>=0 && b.right<=innerWidth && b.top>=0 && b.bottom<=innerHeight+1;
        })),"control bounds "+width);
    }
    stage="drag";
    const grips=$(".arrangeGrip");
    const from=await grips.first().boundingBox(),to=await grips.nth(2).boundingBox();
    await page.mouse.move(from.x+19,from.y+23);await page.mouse.down();
    await page.mouse.move(to.x+19,to.y+23,{steps:7});await page.mouse.up();
    check((await titles()).join()==="小记2,小记3,小记1,小记47,第3话","dragged "+await titles());
    await click($(".arrangeTools").getByText("撤销"));
    check(await $("#orgSave").isDisabled(),"undo left dirty order");
    await grips.first().press("ArrowDown");
    check((await titles())[1]==="小记1","keyboard");
    await press("#orgCancel");
    check((await inspect()).start===0,"cancel wrote");
    stage="number move";
    await open();
    await $(".arrangeActions input").fill("3");await press(".arrangeMove");
    await $(".arrangeTools input").fill("小记47");await press(".arrangeTools button");
    await press(".arrangeDrop");await press("#orgSave");
    const edited=await inspect();
    check(edited.start===2 && edited.titles.join()==="小记2,小记3,小记1,第3话","anchor "+JSON.stringify(edited));
    stage="append";
    await press('[aria-label="选择 小记2"]');await press('[aria-label="选择 小记4"]');
    await press("#orgBatch .orgAppendRun");await press("#orgSave");
    check((await $("#orgMessage").innerText()).includes("新增 1 项，跳过重复 1 项"),"duplicate notice");
    check(await $("#orgBatch").isHidden() && await $(".orgNamedRuns").isVisible(),"selection still blocks list");
    check((await inspect()).titles.join()==="小记2,小记3,小记1,第3话,小记4","append order");
    stage="stale confirmation";
    await open();await press(".arrangeDrop");
    await page.evaluate(async()=>{
      const path="/me/organizer/reading/lists",d=await api(path);
      const {id,revision}=d.lists[0];
      await api(path,"POST",{owner:d.owner,change:{op:"rename",id,revision,name:"假期读"}});
    });
    await press("#orgSave");
    check((await $("#orgError").innerText()).includes("已变化"),"no conflict");
    await press("#orgCancel");
    check((await inspect()).titles.length===5,"stale draft applied");
    stage="cross-page reorder";
    await press('[data-space="folder"]');
    await click($(".orgFolder").filter({hasText:"随身读"}));
    await press("#orgGroup .orgPlay");await press(".orgNameRun");
    await $('#orgFields input[aria-label="名称"]').fill("长清单");await press("#orgSave");
    await press('[data-space="all"]');await open();
    await $(".arrangeTools input").fill("52");await press(".arrangeTools button");
    const last=await $(".arrangeTitle[aria-pressed=true] strong").textContent();
    await $(".arrangeActions input").fill("1");await press(".arrangeMove");
    check((await titles())[0]===last,"cross-page preview");
    await press("#orgSave");
    const large=await inspect();
    check(large.titles.length===52 && large.titles[0]===last && large.start===1,"cross-page position");
    await press(".orgNamedRuns");
    await click($(".namedReadingRow").filter({hasText:"长清单"}).getByText("移除",{exact:true}));
    await press("#orgSave");
    stage="offline reorder";
    await page.goto(base+"/offline/");await $("#runSelect").waitFor();await idle();
    await $("#runSelect").selectOption({label:"假期读"});await idle();
    await press("#savedRun .fillReadingRun");await $("#groupDownload .batchRows label").first().waitFor();
    await press("#groupDownload .batchMain");
    await page.waitForFunction(()=>$("groupTask").hidden && $("savedRun").textContent.includes("本机可读 5 本"));
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.evaluate(async()=>{
      const path="/me/organizer/reading/lists",d=await call(path);
      const {id,revision}=d.lists[0];
      await call(path,"POST",{owner:d.owner,change:{op:"order",id,revision,order:[4,2,1,3,0]}});
    });
    await page.context().setOffline(true);await page.reload();
    await press("#savedRun .runHeading button");await press("#runPicker .runItems button:nth-child(1)");
    await $("#text").waitFor();
    check(await page.evaluate(()=>current.title)==="小记2","wrong local book");
    await press("#back");await page.context().setOffline(false);
    await $("#savedRun").getByText("用本机位置").waitFor();
    check((await $("#savedRun .runHeading").innerText()).includes("第 5 / 5 项 · 小记2"),"wrong remap");
    await click($("#savedRun").getByText("用本机位置"));
    const fresh=await page.evaluate(async()=>(await call("/me/organizer/reading/lists")).lists[0]);
    check(fresh.start===4 && fresh.title==="小记2","wrong reconciled position");
    check(!errors.length,errors.join(";"));
    return "editedRun";
  }catch(e){
    const info=await page.evaluate(()=>["orgMessage","orgError","orgFields","message","savedRun"].map(id=>
      document.getElementById(id)?.textContent?.trim().slice(0,150)));
    throw Error(stage+" "+JSON.stringify(info)+" "+errors.join(";")+" "+e.message);
  }
}
