async page=>{
  const $=s=>page.locator(s),errors=[];
  const base=new URL(page.url()).origin;
  page.on("pageerror",e=>errors.push(e.message));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const press=async s=>{await idle();await $(s).first().click();await idle();};
  const save=async name=>{
    await $('#orgFields input[aria-label="名称"]').fill(name);
    await press("#orgSave");await $("#orgSave").waitFor({state:"hidden"});
  };
  const choose=async id=>{await idle();await $("#runSelect").selectOption(id);await idle();};
  const fill=async(missing,count)=>{
    await press("#savedRun .fillReadingRun");
    const rows=$("#groupDownload .batchRows label");
    await rows.first().waitFor();
    check((await rows.allInnerTexts()).map(s=>s.trim()).join("|")===missing,"unexpected preview "+await rows.allInnerTexts());
    await press("#groupDownload .batchMain");
    await page.waitForFunction(n=>$("groupTask").hidden && $("savedRun").textContent.includes("本机可读 "+n+" 本"),count);
  };
  const read=async(id,index,book)=>{
    await choose(id);await press("#savedRun .runHeading button");
    await press("#runPicker .runItems button:nth-child("+index+")");
    await $("#text").waitFor();
    check(await page.evaluate(()=>current.title)===book,"wrong book");
    await press("#back");await $("#savedRun").waitFor();
  };
  let stage="login";
  page.setDefaultTimeout(7500);
  try{
    await page.setViewportSize({width:360,height:780});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
    await press("#enter");await press("#moreViews");await press("#openOrganizer");
    stage="save recent";
    await press(".orgResumeRun");await press(".orgNameRun");await save("出门");
    stage="save tag";
    await press('[data-space="tag"]');await press(".orgFolder");
    await $("#orgOrder").selectOption("reverse");await idle();
    await press("#orgGroup .orgPlay");await press(".orgNameRun");await save("夜读");
    await press('[data-space="all"]');await press(".orgNamedRuns");
    stage="rename";
    const cards=$(".namedReadingRow");
    check(await cards.count()===2 && (await cards.first().innerText()).includes("小记3"),"reverse order");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
      await page.setViewportSize({width,height});
      check(await cards.last().evaluate(r=>r.scrollWidth<=r.clientWidth+1 &&
        r.closest("dialog").scrollWidth<=r.closest("dialog").clientWidth+1),"overflow "+width);
    }
    await cards.last().getByText("重命名").click();await save("旅途");
    await press(".orgNamedRuns");
    stage="open named";
    await $(".namedRead").filter({hasText:"旅途"}).click();await idle();
    await press("#comicIssue");await press("#orgReading .orgReadingItems button:nth-child(3)");
    check(await page.evaluate(()=>reading.book.title==="小记3" && readingList.current().item.index===2),"online jump");
    await press("#back");
    const [night,trip]=await page.evaluate(async()=>(await api("/me/organizer/reading/lists")).lists);
    check(trip.name==="旅途" && trip.start===2 && night.start===0,"rename and move");
    stage="fill";
    await page.goto(base+"/offline/");await $("#runSelect").waitFor();await idle();
    await choose(night.id);await fill("1 · 小记3|2 · 小记2|3 · 小记1",3);
    const before=await page.evaluate(async()=>(await list("books",owner)).map(b=>b.gen));
    await choose(trip.id);await fill("4 · 小记47|5 · 第3话",5);
    const after=await page.evaluate(async()=>(await list("books",owner)).map(b=>b.gen));
    check(after.length===5 && before.every(g=>after.includes(g)),"overlap replaced");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    stage="cold offline";
    await page.context().setOffline(true);await page.reload();
    await $("#runSelect").waitFor();
    check(await $("#runSelect").inputValue()===trip.id,"last selection");
    await read(night.id,2,"小记2");await read(trip.id,4,"小记47");
    await page.reload();await $("#runSelect").waitFor();await idle();
    check((await $("#runSelect option").allInnerTexts()).filter(s=>s.includes("待同步")).length===2,"two pending");
    stage="reconnect";
    await page.context().setOffline(false);
    await page.waitForFunction(()=>$("runSelect") && !/待同步|核对位置/.test($("runSelect").textContent));
    const positions=await page.evaluate(async()=>(await call("/me/organizer/reading/lists")).lists.map(r=>r.start));
    check(positions.join()==="1,3","independent positions "+positions);
    stage="simultaneous change";
    await page.evaluate(async()=>{
      const path="/me/organizer/reading/lists",r=await call(path+"?copies=true");
      const {id,revision,list}=r.lists[0];
      await call(path,"POST",{owner:r.owner,change:{op:"advance",id,revision,index:2,book:list.items[2][0]}});
    });
    await page.context().setOffline(true);
    await read(night.id,3,"小记1");
    await read(night.id,1,"小记3");
    await page.context().setOffline(false);
    await $("#savedRun").getByText("用本机位置").waitFor();
    const positionsNow=()=>page.evaluate(async()=>(await call("/me/organizer/reading/lists")).lists.map(r=>r.start).join());
    check(await positionsNow()==="2,3","conflict overwrote remote");
    await choose(trip.id);
    check((await $("#savedRun .runHeading").innerText()).includes("小记47") &&
      !await $("#savedRun").getByText("用本机位置").count(),"conflict crossed lists");
    await choose(night.id);
    await $("#savedRun").getByText("用另一台的位置").click();await idle();
    check((await $("#savedRun .runHeading").innerText()).includes("小记1"),"wrong remote");
    await read(night.id,2,"小记2");await press("#sync");
    check(await positionsNow()==="1,3","choice dropped list identity");
    check(errors.length===0,errors.join(";"));
    return "namedPass";
  }catch(e){
    const info=await page.evaluate(()=>["orgError","orgFields","orgNote","message","savedRun","groupDownload"].map(s=>
      document.getElementById(s)?.textContent?.trim().slice(0,130)));
    throw Error(stage+" "+JSON.stringify(info)+" "+errors.join(";")+" "+e.message);
  }
}
