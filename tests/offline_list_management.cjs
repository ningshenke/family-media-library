async page=>{
  const $=s=>page.locator(s),errors=[];
  page.setDefaultTimeout(14000);
  page.on("pageerror",e=>errors.push(e.message));
  const base=new URL(page.url()).origin;
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy]"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s).first());
  const want=text=>click($("#savedRun").getByRole("button",{name:text,exact:true}));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const state=()=>page.evaluate(async()=>(await call("/me/organizer/reading/lists?copies=true")).lists);
  const offline=flag=>page.context().setOffline(flag);
  const save=async()=>{await press("#localRunEdit .saveRun");await $("#localRunEdit").waitFor({state:"hidden"});};
  const title=()=>$("#localRunEdit").getByLabel("清单名称",{exact:true});
  const pick=name=>page.waitForFunction(s=>$("runSelect")?.selectedOptions[0]?.textContent===s,name);
  const readable=()=>$("#savedRun .runHeading").innerText();
  const create=async name=>{
    await want("新建清单");await title().fill(name);
    for(const book of ["小记3","小记1","第3话"])
      await click($(".localRunChoices label").filter({hasText:book}));
    await save();await pick(name+" · 待同步");
  };
  const rename=async name=>{
    await want("管理");await title().fill(name);await save();await pick(name+" · 待同步");
  };
  const drop=async()=>{
    await want("管理");await press(".discardRun");
    check((await $("#runError").innerText()).includes("保留"),"no confirmation");
    await press(".discardRun");await $("#localRunEdit").waitFor({state:"hidden"});
  };
  let stage="login",creations=0,removals=0;
  try{
    await page.setViewportSize({width:360,height:780});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    await $("#collection").waitFor();
    await page.goto(base+"/offline/");await press("#savedRun .fillReadingRun");
    await press("#groupDownload .batchMain");
    await page.waitForFunction(()=>$("groupTask").hidden && $("savedRun").textContent.includes("本机可读 5 本"));
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    const ids=await page.evaluate(async()=>{
      const path="/me/organizer/reading",r=await call(path);
      await call(path,"POST",{owner:r.owner,revision:r.revision,change:{op:"forget"}});
      return r.list.items.map(a=>a[0]);
    });
    await press("#sync");await $("#savedRun .runHeading").waitFor({state:"hidden"});
    stage="no previous lists";
    await offline(true);await page.reload();await want("新建清单");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r(true))));
      check(await $("#localRunEdit").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        d.querySelector(".saveRun").getBoundingClientRect().bottom<=innerHeight+1 &&
        d.querySelector(".localRunChoices").clientHeight>50),"new list clipping "+width);
    }
    await press("#runForm > div:last-child button");
    await create("Trip");await rename("出发");
    await want("新建清单");await title().fill("出发");await press(".localRunChoices label");await press(".saveRun");
    check((await $("#runError").innerText()).includes("同名"),"duplicate not caught");
    await title().fill("只在本机");await save();await drop();
    await pick("出发 · 待同步");
    await want("打开清单");await press("#runPicker .runItems button:nth-child(2)");
    await $("#text").waitFor();await press("#back");await page.reload();await pick("出发 · 待同步");
    const original=await $("#runSelect").inputValue();
    check((await readable()).includes("第 2 / 3 项 · 小记1"),"cold start cursor");
    stage="committed, create reply lost";
    await page.route("**/organizer/reading/lists",async route=>{
      const r=route.request();
      if(r.method()!=="POST")return route.continue();
      const op=r.postDataJSON().change.op;
      if(op==="saveCopy" && ++creations===1){await route.fetch();return route.abort();}
      if(op==="remove")removals++;
      return route.continue();
    });
    await offline(false);await pick("出发");
    const [first]=await state();
    check(first.id===original && first.start===1 && first.list.items.map(a=>ids.indexOf(a[0])).join()==="2,0,4" &&
      creations===1,"replayed create or wrong book");
    stage="rename and reorder";
    await offline(true);await rename("返程");await want("整理清单");
    await $(".arrangeActions input").fill("1");await press(".arrangeMove");await save();
    await page.reload();await pick("返程 · 待同步");
    await offline(false);await pick("返程");
    const [renamed]=await state();
    check(renamed.id===original && renamed.start===0 && renamed.list.items[0][0]===ids[0],"rename and order");
    stage="undo and stale remove";
    await offline(true);await drop();await page.reload();await pick("返程 · 待移除");
    await want("撤销移除");await pick("返程");await offline(false);await press("#sync");
    check((await state())[0].revision===renamed.revision,"undo changed list");
    await page.evaluate(async row=>{
      const p="/me/organizer/reading/lists",d=await call(p);
      await call(p,"POST",{owner:d.owner,change:{op:"rename",id:row.id,revision:row.revision,name:"家里改过"}});
      await call(p,"POST",{owner:d.owner,change:{op:"saveCopy",name:"同名",books:[row.list.items[0][0]],book:row.list.items[0][0]}});
    },renamed);
    await offline(true);await drop();await pick("返程 · 待移除");
    await offline(false);await pick("家里改过 · 需处理");await want("知道了");
    check(removals===0 && (await state()).length===2,"deleted concurrent edit");
    stage="conflicting name";
    await page.evaluate(async()=>{
      const p="/me/organizer/reading/lists",d=await call(p+"?copies=true"),book=d.lists[0].list.items[0][0];
      await call(p,"POST",{owner:d.owner,change:{op:"saveCopy",name:"Travel",books:[book],book}});
    });
    await offline(true);await create("travel");
    await offline(false);await pick("travel · 需处理");
    check((await $(".runAlert").innerText()).includes("同名"),"missing name conflict");
    await offline(true);await rename("同名2");await offline(false);await pick("同名2");
    const extra=(await state()).find(r=>r.name==="Travel");
    await page.evaluate(async row=>{
      const p="/me/organizer/reading/lists",d=await call(p);
      await call(p,"POST",{owner:d.owner,change:{op:"remove",id:row.id,revision:row.revision}});
    },extra);
    await offline(true);await drop();await offline(false);
    await page.waitForFunction(()=>!$("runSelect").textContent.includes("同名2"));
    await $("#runSelect").selectOption(original);await idle();
    await offline(true);await drop();await page.reload();await pick("家里改过 · 待移除");
    await offline(false);await pick("同名");
    check(removals===3 && (await state()).length===1,"replayed delete");
    stage="unconfirmed creation";
    let attempts=0;
    await page.route("**/organizer/reading/lists",route=>{
      const request=route.request();
      if(request.method()==="POST" && request.postDataJSON().change.op==="saveCopy" && ++attempts===1)
        return route.abort();
      return route.continue();
    });
    await offline(true);await create("失联");
    const aborted=page.waitForEvent("requestfailed",{predicate:r=>r.method()==="POST" &&
      r.url().endsWith("/organizer/reading/lists") && r.postDataJSON().change.op==="saveCopy"});
    await offline(false);await aborted;
    // Restart after the interrupted send, before any retry timer runs.
    await page.reload();await pick("失联 · 需处理");
    check(attempts===1 && (await state()).length===1,"silently recreated missing list");
    await page.reload();await pick("失联 · 需处理");
    await want("重试同步");await pick("失联");
    check(attempts===2 && (await state()).length===2,"retry did not commit exactly once");
    await drop();await pick("同名");
    check((await state()).length===1,"failed removal after retry");
    check(!errors.length,errors.join(";"));
    return "managedListsPass";
  }catch(e){
    const info=await page.evaluate(()=>["message","savedRun","runError","runFields"].map(id=>
      document.getElementById(id)?.textContent?.trim().slice(0,155)));
    throw Error(stage+" "+JSON.stringify(info)+" "+errors.join(";")+" "+e.message);
  }
}
