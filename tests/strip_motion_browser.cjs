async page=>{
  const base=new URL(page.url()).origin, el=id=>page.locator("#"+id);
  const check=(ok,why)=>{if(!ok)throw Error(why);};
  const click=async id=>{
    await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await el(id).click({timeout:6200});
  };
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const panel=el("stripAutoDialog"),bar=el("stripAutoBar");
  const surface=(i,p)=>page.locator('#stripPages [data-issue="'+i+'"][data-page="'+p+'"]');
  const stopped=()=>bar.waitFor({state:"hidden",timeout:10000});
  const start=async(cross=false)=>{
    await click("stripAuto");
    await panel.waitFor({timeout:3500});
    await el("stripSpeed").press("End");
    if(cross)await el("stripCross").check();
    await click("stripAutoStart");
    await bar.waitFor({timeout:3500});
  };
  async function move(i,p,ratio){
    const target=surface(i,p);
    await target.waitFor({timeout:6500});
    await target.evaluate((n,f)=>{
      const v=document.getElementById("stripView"),r=n.getBoundingClientRect();
      v.scrollTop+=r.top-v.getBoundingClientRect().top+r.height*f;
    },ratio);
    await page.waitForTimeout(490);
  }
  const open=async n=>{
    await page.locator('[data-view="library"]').first().click();
    await page.locator("#books .seriesVolume .issuePicker").first().click();
    await page.locator(".issueModes").getByRole("radio",{name:"连读"}).check();
    await page.locator('.issueTiles [data-number="'+n+'"]').click();
    await el("stripView").waitFor();
    await page.waitForFunction(()=>!document.getElementById("stripRange").disabled);
  };
  let stage="start";
  try{
    await page.setViewportSize({width:390,height:844});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await click("enter");
    await el("collection").waitFor();
    const ids=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters.map(c=>c.book));
    const info=index=>page.evaluate(id=>api("/books/"+id),ids[index]);
    await open(1);
    stage="layout";
    await click("stripAuto");
    for(const [width,height] of [[320,568],[844,390],[1280,768],[390,844]]){
      await page.setViewportSize({width,height});
      check(await panel.evaluate(d=>d.clientWidth>=260 && d.scrollWidth<=d.clientWidth+1 &&
        document.querySelector("#strip header").scrollWidth<=innerWidth+1),"overflow "+width);
    }
    await page.keyboard.press("Escape");await panel.waitFor({state:"hidden"});
    check((await info(0)).revision===1,"viewing options wrote progress");
    stage="continuous checkpoints";
    await start();
    const before=await el("stripView").evaluate(v=>v.scrollTop);
    await page.waitForTimeout(1050);
    const delta=await el("stripView").evaluate(v=>v.scrollTop)-before;
    check(delta>100 && delta<350,"incorrect speed "+delta);
    await click("stripSlower");
    check((await el("stripPace").innerText()).includes("6 秒"),"speed change");
    await page.waitForTimeout(4800);
    const live=await info(0);
    check(live.revision>1 && live.revision<5 && (live.page>0 || live.imageY>1800) && await bar.isVisible(),"unbounded or missing periodic write "+live.revision);
    await el("stripView").click({position:{x:165,y:213}});
    await stopped();await page.waitForTimeout(480);
    const paused=await info(0);
    check(await el("stripAuto").isVisible() && (paused.page>live.page || paused.imageY>live.imageY),"pause lost movement");
    await click("stripBack");await open(1);
    check(!await bar.isVisible(),"unexpected restart");
    const restored=await surface(0,paused.page+1).evaluate(n=>{
      const box=document.getElementById("stripView").getBoundingClientRect(),r=n.getBoundingClientRect();
      return (box.top-r.top)/r.height;
    });
    check(Math.abs(restored-paused.imageY/10000)<.004,"reopened at wrong position");
    await click("stripAuto");
    check(await el("stripSpeed").inputValue()==="8","speed lost");
    await click("stripAutoClose");
    stage="slow and failed page";
    const missing="**/books/"+ids[0]+"/comic/4";
    let held;
    await page.route(missing,route=>{held=route;});
    await click("stripCount");await el("stripNumber").fill("4");await el("stripNumber").press("Enter");
    await surface(0,4).waitFor({timeout:3500});
    await start(true);await page.waitForTimeout(2450);
    const margin=await surface(0,4).evaluate(n=>n.getBoundingClientRect().bottom-innerHeight);
    check(held && margin>=-1 && margin<=4 && await bar.isVisible(),"read beyond pending page "+margin);
    await held.abort("failed");await stopped();await el("stripRetry").waitFor({timeout:4200});
    check((await info(0)).page===3 && (await info(1)).revision===0,"visited unavailable surface");
    await page.unroute(missing);
    await click("stripRetry");await surface(0,5).waitFor({timeout:4500});
    check(!await bar.isVisible(),"retry restarted motion");
    stage="this issue only";
    await click("stripCount");await el("stripNumber").fill("5");await el("stripNumber").press("Enter");
    await move(0,5,.18);
    await start();await stopped();
    check((await info(1)).revision===0 && (await el("stripMessage").innerText()).includes("本话"),"visited next issue");
    stage="automatic crossing";
    await start(true);await stopped();
    check((await info(1)).imageY>1000 && (await info(2)).revision===0,"jumped over gap");
    check((await el("stripMessage").innerText()).includes("手动选话"),"missing gap decision");
    check(await el("stripNextIssue").isDisabled() && !await el("stripPages").locator('[data-issue="2"]').count() &&
      (await el("stripTail").textContent()).includes("缺第 3 话"),"scroll or prefetch crossed a gap");
    await click("stripBack");await open(4);
    stage="duplicate";
    await start(true);await stopped();
    check((await info(3)).revision===0 && (await info(4)).revision===0,"ambiguous successor");
    check(await el("stripNextIssue").isDisabled() && await el("stripPrevIssue").isDisabled() &&
      (await el("stripTail").textContent()).includes("第 5 话有多份"),"manual strip crossed an ambiguous edge");
    stage="stale reader";
    await move(2,1,0);
    await page.evaluate(async id=>{
      const path="/books/"+id,b=await api(path);
      await api(path+"/progress","PUT",{page:0,imageY:7800,revision:b.revision});
    },ids[2]);
    await start();await stopped();
    await el("stripMessage").getByText(/进度未保存/).waitFor({timeout:4000});
    check((await info(2)).imageY===7800,"conflicting write");
    await click("stripBack");
    const crossed=await info(0);
    check(crossed.page===4 && crossed.imageY>9000,"last checkpoint before crossing");
    stage="offline";
    await page.goto(base+"/offline/");
    await click("seriesCatalog");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    for(const n of [1,4])await el("seriesDialog").locator(".seriesTiles button").filter({hasText:"第00"+n+"话"}).click();
    await el("seriesDialog").getByRole("button",{name:"下载所选",exact:true}).click();
    await page.waitForFunction(()=>document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:26000});
    await page.context().setOffline(true);await page.reload();
    await el("books").getByRole("button",{name:"离线选话",exact:true}).click({timeout:7500});
    await el("seriesDialog").locator('button[data-number="1"]').click({timeout:4000});
    await surface(0,5).waitFor({timeout:6500});
    await move(0,5,.1);await start(true);await stopped();
    check((await el("stripMessage").innerText()).includes("第 2 话未下载"),"download boundary");
    const local=await page.evaluate(async ids=>Promise.all(ids.map(id=>one("positions",owner,id))),ids);
    check(local[0].dirty && local[0].page===4 && local[0].imageY>2000 && !local[2].dirty,"offline progress");
    stage="timer";
    await move(0,5,.12);
    await page.clock.install();
    await click("stripAuto");await el("stripTimer").selectOption("5");
    await click("stripAutoStart");await bar.waitFor({timeout:3000});
    await page.clock.fastForward(300100);await stopped();
    check((await el("stripMessage").innerText()).includes("定时结束"),"sleep timer");
    await click("stripBack");
    stage="reconnect";
    await page.context().setOffline(false);
    await click("sync");
    await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    const synced=await page.evaluate(async id=>one("positions",owner,id),ids[0]);
    check(!synced.dirty && Math.abs(synced.imageY-1200)<125 && synced.revision>crossed.revision,"wrong reconnect position");
    check(!errors.length,errors.join(" | "));
    return "motionOK";
  }catch(e){
    const state=await page.evaluate(()=>["stripTitle","stripIssue","stripCount","stripMessage","stripPace","message"].map(id=>document.getElementById(id)?.textContent));
    throw Error(stage+" "+e.message+" "+errors.join(" | ")+" "+JSON.stringify(state));
  }finally{await page.context().setOffline(false);}
}
