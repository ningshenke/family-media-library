async page=>{
  const $=s=>page.locator(s),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const press=async s=>{await idle();await $(s).first().click();await idle();};
  const open=()=>press("#savedRun .runHeading button");
  const at=async title=>{
    await idle();
    await page.waitForFunction(t=>current?.title===t && readingList.attached(),title);
  };
  const rows="#runPicker .runItems button";
  const select=i=>press(rows+":nth-child("+i+")");
  const want=async name=>{await idle();await page.getByRole("button",{name,exact:true}).first().click();await idle();};
  const offline=v=>page.context().setOffline(v);
  let stage="login";
  page.setDefaultTimeout(7000);
  try{
    await page.setViewportSize({width:360,height:780});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    await press("#moreViews");await press("#openOrganizer");await press('[data-space="folder"]');
    await $(".orgFolder").filter({hasText:"周末"}).first().click();
    stage="download";
    await press("#orgGroup .orgDownload");await $("#groupDownload[open]").waitFor();
    await want("开始下载");
    await page.waitForFunction(()=>document.querySelector("#message")?.textContent.includes("分组下载完成"));
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    // The completion notice precedes the final async shelf refresh.
    await page.waitForFunction(()=>document.querySelector("#groupTask").hidden &&
      document.querySelector("#savedRun").textContent.includes("本机可读 4 本"));
    stage="offline";
    await offline(true);await page.reload();await $("#savedRun").waitFor();
    stage="hidden tag";
    async function toggleTag(tab){
      await press("#visibilityOpen");
      await $("#visibilityTabs").getByRole("button",{name:tab,exact:true}).click();
      await $("#visibilityRows .visibilityRow").filter({hasText:"小品"}).locator("input:enabled").first().check();
      await page.evaluate(()=>{
        const original=window.confirm;
        window.confirm=msg=>{window.confirm=original;return msg.includes("未下载的文件");};
      });
      await press("#visibilitySave");
    }
    await toggleTag("标签");
    check(!(await $("#savedRun").innerText()).includes("小记1"),"hidden on shelf");
    await open();
    check(!/小记[13]/.test(await $("#runPicker").innerText()) &&
      await $(rows).nth(0).isDisabled() && await $(rows).nth(2).isDisabled(),"hidden in picker");
    await press("#runPicker .runHeading button");
    await toggleTag("恢复");
    await open();
    check(await $(rows).count()===5 && await $(rows).nth(1).isDisabled(),"lost gap");
    check(!(await $("#runPicker").innerText()).includes("小记2"),"missing title exposed");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[360,780]]){
      await page.setViewportSize({width,height});
      check(await $("#runPicker").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        d.getBoundingClientRect().height<=innerHeight && document.documentElement.scrollWidth<=innerWidth),"overflow "+width);
    }
    stage="first";
    await select(1);await at("小记1");
    await page.keyboard.press("ArrowRight");await $("#runPicker[open]").waitFor();
    check(await page.evaluate(()=>current.title==="小记1"),"jumped over missing copy");
    await select(3);await at("小记3");
    stage="switch";
    await press("#openChapters");await press("#runChapters");await select(4);
    await at("小记47");
    check(await page.evaluate(()=>offlineOffset===100 && $("text").textContent.includes("青石板")),"lost position");
    await page.reload();await open();
    check(await $(rows).nth(3).getAttribute("aria-current")==="true","restart lost offline choice");
    await press("#runPicker .runHeading button");
    stage="reconnect";
    await offline(false);
    await page.waitForFunction(()=>!document.querySelector("#savedRun").textContent.includes("等待同步"));
    const remote=()=>page.evaluate(async()=>(await call("/me/organizer/reading")).list.start);
    check(await remote()===3,"did not advance");
    // A second device updates the very same list after the local snapshot.
    await page.evaluate(async()=>{
      const path="/me/organizer/reading",r=await call(path);
      await call(path,"POST",{owner,revision:r.revision,change:{op:"advance",index:2,book:r.list.items[2][0]}});
    });
    stage="comic";
    await offline(true);await open();await select(5);await at("第3话");
    check(await page.evaluate(()=>activePage.number===1 && $("next").disabled && $("readStrip").hidden),"comic page/edge");
    await press("#seriesChapters");await press("#runPicker .runHeading button");
    await press("#back");await offline(false);
    stage="conflict";
    await $("#savedRun").getByText("用本机位置").waitFor();
    check(await remote()===2,"overwrote other device");
    await want("用本机位置");
    check(await remote()===4,"explicit local decision lost");
    stage="keep other device";
    await page.evaluate(async()=>{
      const path="/me/organizer/reading",r=await call(path);
      await call(path,"POST",{owner,revision:r.revision,change:{op:"advance",index:3,book:r.list.items[3][0]}});
    });
    await offline(true);await open();await select(1);await at("小记1");
    await press("#back");await offline(false);
    await $("#savedRun").getByText("用另一台的位置").waitFor();
    await want("用另一台的位置");
    check(await remote()===3 && (await $("#savedRun").innerText()).includes("小记47"),"remote decision lost");
    stage="remote clear";
    await page.evaluate(async()=>{
      const path="/me/organizer/reading",r=await call(path);
      await call(path,"POST",{owner,revision:r.revision,change:{op:"forget"}});
    });
    await press("#sync");
    check(await page.evaluate(async()=>!(await readingList.shelfState(owner)).rows.length) &&
      (await $("#savedRun").innerText()).trim()==="新建清单" &&
      await $("#savedRun .newRun").isVisible(),"server clear ignored or create action lost");
    check(!errors.length,errors.join(";"));
    return "offlineRunPass";
  }catch(e){
    const state=await page.evaluate(()=>["message","savedRun","runPicker","title","position"].map(id=>
      document.getElementById(id)?.textContent?.trim().slice(0,120)));
    throw Error(stage+" "+JSON.stringify(state)+" "+errors.join(";")+" "+e.message);
  }finally{await offline(false);}
}
