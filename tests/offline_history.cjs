async page=>{
  const $=s=>page.locator(s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click();await idle();};
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const card=$("#books .seriesCard"),log=card.locator(".localTrail");
  const entry=n=>log.locator('.trailEntry[data-number="'+n+'"]');
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  let stage="login";
  page.setDefaultTimeout(7000);
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);await click($("#enter"));
    await $("#collection").waitFor();
    const id=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters[1].book);
    await page.goto(new URL(page.url()).origin+"/offline/");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    async function downloaded(count){
      await page.waitForFunction(()=>document.querySelector("#message").textContent.startsWith("已下载《"));
      const actual=await page.evaluate(async id=>{
        const b=await one("books",owner,id),job=await one("jobs",owner,id);
        return [b?.plan.count,Boolean(job)];
      },id);
      check(actual[0]===count && !actual[1],"new range not committed");
    }
    stage="partial first chapter";
    await click($("#catalog"));
    await $("#catalogBook").selectOption({value:id});await idle();
    await $("#first").fill("1");await $("#last").fill("2");
    await click($("#download"));
    await downloaded(2);
    stage="series download";
    await click($("#seriesCatalog"));
    const modal=$("#seriesDialog"),tiles=modal.locator(".seriesTiles button");
    await click(modal.getByRole("button",{name:"整套全选"}));
    await click(tiles.filter({hasText:"第001话"}));
    await click(tiles.filter({hasText:"第006话"}).first());
    await click(modal.getByRole("button",{name:"下载所选"}));
    await page.waitForFunction(()=>document.querySelector("#message").textContent.includes("漫画已下载"),null,{timeout:50000});
    await page.context().setOffline(true);await page.reload();
    stage="offline shelf";
    await log.waitFor();await idle();
    check(!await log.locator(".trailEntry").count(),"created rows before expansion");
    check((await card.locator(".seriesPoint").innerText()).includes("第018话"),"wrong primary issue");
    check((await log.locator(".trailToggle").innerText()).includes("第 1 话缺页"),"missing issue not named");
    await click(log.locator(".trailToggle"));
    check(await log.locator(".trailEntry").first().getAttribute("data-number")==="1","missing issue buried");
    check(await log.locator(".trailEntry").count()===12,"expected 12 at first");
    await click(log.locator(".trailMore"));
    check(await log.locator(".trailEntry").count()===17 && !await entry(18).count(),"incomplete or duplicate history");
    check((await entry(6).innerText()).includes("· 2") && await entry(6).count()===1,"missing copy number");
    check((await entry(6).innerText()).split("下篇").length===2,"duplicated title");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
        [...el.querySelectorAll(".localTrail button:not([hidden])")].every(b=>b.offsetHeight>=44 &&
          b.scrollWidth<=b.clientWidth+1)),"overflow at "+width);
    }
    stage="missing saved page";
    check((await entry(1).innerText()).includes("原页未下载"),"missing range warning");
    await click(entry(1));
    check((await $("#message").innerText()).includes("原页未下载") && await $("#shelf").isVisible(),"silent fallback");
    const intact=()=>page.evaluate(async id=>{
      const p=await one("positions",owner,id);
      return p.page===2 && p.revision===1 && !p.dirty;
    },id);
    check(await intact(),"missing page overwrote saved point");
    stage="offline PDF";
    await click(entry(6));
    await $("#pdfScroll canvas").first().waitFor();
    check((await $("#position").innerText()).startsWith("2 / 2"),"wrong PDF anchor");
    await click($("#back"));await entry(1).waitFor();
    stage="repair";
    await page.context().setOffline(false);
    await click($("#sync"));
    await click(entry(1));
    check(await $("#catalogBook").inputValue()===id,"wrong download target");
    await $("#first").fill("1");await $("#last").fill("3");
    await click($("#download"));
    await downloaded(3);
    await page.context().setOffline(true);await page.reload();await log.waitFor();
    await click(log.locator(".trailToggle"));
    await click(log.locator(".trailMore"));
    check(!(await entry(1).innerText()).includes("未下载"),"warning retained after repair");
    await click(entry(1));
    await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0 &&
      document.querySelector("#position").innerText.startsWith("3 / 3"));
    check(await intact(),"repair changed stored point");
    check(!errors.length,errors.join(", "));
    return "offlineHistoryOK";
  }catch(e){throw Error(stage+" "+e.message.slice(0,200)+" "+errors.join(", ").slice(0,110)+" "+
    (await $("#message").innerText({timeout:900}).catch(()=>"")).slice(0,100));}
  finally{await page.context().setOffline(false);}
}
