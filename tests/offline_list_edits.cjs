async page=>{
  const $=s=>page.locator(s),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(9500);
  const base=new URL(page.url()).origin;
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy]"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s).first());
  const want=text=>click($("#savedRun").getByRole("button",{name:text,exact:true}));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const state=()=>page.evaluate(async()=>(await call("/me/organizer/reading/lists?copies=true")).lists);
  const label=()=>$("#savedRun .runHeading").innerText();
  const save=async()=>{await press("#localRunEdit .saveRun");await $("#localRunEdit").waitFor({state:"hidden"});};
  const pending=()=>page.waitForFunction(()=>$("savedRun").textContent.includes("等待同步"));
  const clean=()=>page.waitForFunction(()=>$("runSelect") && !/待同步|核对清单/.test($("runSelect").textContent));
  const offline=flag=>page.context().setOffline(flag);
  const move=async n=>{
    await want("整理清单");
    await $(".arrangeActions input").fill(String(n));await press(".arrangeMove");await save();
    await pending();
  };
  let stage="login",commits=0;
  try{
    await page.setViewportSize({width:360,height:780});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    await $("#collection").waitFor();
    const ids=await page.evaluate(async()=>(await api("/me/organizer/reading")).list.items.map(i=>i[0]));
    const order=row=>row.list.items.map(([id])=>ids.indexOf(id)).join();
    stage="download four";
    await page.goto(base+"/offline/");await $("#runSelect").waitFor();await idle();
    await press("#savedRun .fillReadingRun");
    const rows=$("#groupDownload .batchRows label");await rows.first().waitFor();
    await rows.nth(3).locator("input").uncheck();
    await press("#groupDownload .batchMain");
    await page.waitForFunction(()=>$("groupTask").hidden && $("savedRun").textContent.includes("本机可读 4 本"));
    await $("#runSelect").selectOption({label:"行囊"});await idle();
    const [original]=await state();
    check(order(original)==="0,1,3,4","fixture order");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    stage="cold offline";
    await offline(true);await page.reload();await $("#runSelect").waitFor();
    await want("整理清单");
    check((await $(".arrangeTitle strong").allTextContents()).join()==="小记1,小记2,第3话","missing item in editor");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r(true))));
      check(await $("#localRunEdit").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        d.querySelector(".saveRun").getBoundingClientRect().bottom<=innerHeight+1),"control bounds "+width);
    }
    await $(".arrangeActions input").fill("3");await press(".arrangeMove");await save();
    await pending();
    check((await label()).includes("第 4 / 4 项 · 小记1"),"skipped undownloaded slot");
    await want("加书");
    await $("#runFields input[type=search]").fill("小记3");
    await click($(".localRunChoices label").filter({hasText:"小记3"}));await save();
    await page.reload();await pending();
    check((await label()).includes("第 4 / 5 项 · 小记1"),"draft lost on restart");
    await want("打开清单");
    check(await $("#runPicker .runItems button:disabled").count()===1,"missing count");
    await press("#runPicker .runItems button:nth-child(5)");
    await $("#text").waitFor();await press("#back");await pending();
    stage="lost reply";
    await page.route("**/organizer/reading/lists",async route=>{
      const r=route.request();
      if(r.method()!=="POST" || r.postDataJSON().change.op!=="syncOrder")return route.continue();
      commits++;
      if(commits===1){await route.fetch();return route.abort();}
      return route.continue();
    });
    await offline(false);
    await clean();
    const [applied]=await state();
    check(order(applied)==="1,4,3,0,2" && applied.start===4 && commits===1,"write replay "+order(applied)+"/"+applied.start+"/"+commits);
    stage="concurrent order change";
    await page.evaluate(async()=>{
      const path="/me/organizer/reading/lists",d=await call(path),{id,revision}=d.lists[0];
      await call(path,"POST",{owner:d.owner,change:{op:"order",id,revision,order:[4,3,2,1,0]}});
    });
    await offline(true);await move(1);
    await offline(false);await $("#savedRun").getByText("核对清单",{exact:true}).waitFor();
    const [server]=await state();
    check(order(server)==="2,0,3,4,1","overwrote competing change");
    await want("核对清单");
    check(await $(".runComparison section").count()===2,"two versions");
    await $("#runFields input").fill("行囊");
    await press(".saveRun");
    check((await $("#runError").innerText()).includes("同名"),"duplicate name");
    await $("#runFields input").fill("我的行囊");await save();
    const [fork,preserved]=await state();
    check(fork.name==="我的行囊" && order(fork)==="2,1,3,4,0" && fork.start===0 &&
      preserved.revision===server.revision,"fork lost order");
    stage="remote deletion";
    await page.evaluate(async()=>{
      const path="/me/organizer/reading/lists",d=await call(path),{id,revision}=d.lists[0];
      await call(path,"POST",{owner:d.owner,change:{op:"remove",id,revision}});
    });
    await offline(true);await want("整理清单");await press(".arrangeDrop");await save();
    await offline(false);await $("#savedRun").getByText(/服务器已移除/).waitFor();
    await offline(true);await page.reload();await want("核对清单");
    check(await $(".runComparison section").count()===1,"orphan lost");
    await press("#localRunEdit #runForm > div:last-child button");
    await offline(false);await press("#sync");
    await want("核对清单");await press(".discardRun");await press(".discardRun");
    await $("#localRunEdit").waitFor({state:"hidden"});
    check(!(await $("#runSelect").innerText()).includes("我的行囊") && (await state()).length===1,"remote delete undone");
    check(!errors.length,errors.join(";"));
    return "offlineEditPass";
  }catch(e){
    const info=await page.evaluate(()=>["message","savedRun","runError","runFields"].map(id=>
      document.getElementById(id)?.textContent?.trim().slice(0,135)));
    throw Error(stage+" "+JSON.stringify(info)+" "+errors.join(";")+" "+e.message);
  }
}
