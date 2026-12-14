async page=>{
  const id=n=>page.locator("#"+n);
  const dialog=id("seriesDialog");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async locator=>{await idle();await locator.click({timeout:5000});};
  const btn=(name,scope=dialog)=>scope.getByRole("button",{name,exact:true});
  const tile=n=>dialog.locator(".seriesTiles button").filter({hasText:"第"+String(n).padStart(3,"0")+"话"});
  const check=(ok,message)=>{if (!ok) throw Error(message);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const waitPlan=()=>page.waitForFunction(()=>document.getElementById("seriesTask").hidden &&
    document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:25000});
  const base=new URL(page.url()).origin;
  let stage="online";
  async function login(name) {
    await id("name").fill(name);
    await id("password").fill(FIXTURE_PASSWORD);
    await id("enter").click();
    await id("collection").waitFor({timeout:6000});
    await idle();
  }
  try {
    await page.setViewportSize({width:390,height:844});
    await login("馆员");
    const ids=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters.map(c=>c.book));
    await click(page.locator('[data-view="library"]').first());
    await click(page.locator("#books .seriesVolume .issuePicker"));
    await click(page.locator("#issueBrowser a"));
    await dialog.waitFor({timeout:6000});
    await idle();
    stage="selection";
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    for(const [width,height] of [[320,568],[844,390],[1180,760],[390,844]]) {
      await page.setViewportSize({width,height});
      check(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth && d.querySelector(".seriesTiles").clientHeight>40 &&
        d.querySelector(".primary").getBoundingClientRect().right<=innerWidth),"Overflow at "+width);
    }
    await click(tile(1));
    await click(tile(3));
    await click(btn("25–26"));
    await click(tile(25));
    check((await dialog.getByRole("status").innerText()).includes("3 项"),"Selection lost across ranges");
    let first=0;
    const fail="**/books/"+ids[3]+"/comic/1";
    await page.route("**/books/"+ids[3]+"/comic/0",r=>{first++;return r.continue();});
    await page.route(fail,r=>r.abort());
    stage="interruption";
    await click(btn("下载所选"));
    await btn("继续下载",id("seriesTask")).waitFor({timeout:10000});
    check(await page.evaluate(async()=> (await list("books",owner)).length===1 &&
      (await list("jobs",owner))[0].assetCursor===1),"Unfinished issue leaked or prefix lost");
    await page.goto(base+"/");
    await id("collection").waitFor();await idle();
    await click(page.locator('[data-view="library"]').first());
    await click(page.locator("#books .seriesVolume .issuePicker"));
    const copies=page.locator('#issueBrowser [data-kind="local"]');
    await click(page.locator("#issueBrowser .issueRefine"));
    await copies.filter({hasText:"1"}).waitFor({timeout:5000});
    await click(copies);
    check(await page.locator(".issueTiles [data-index]").count()===1 &&
      !!await page.locator('.issueTiles [data-number="1"]').count(),"In-flight issue marked downloaded");
    await page.unroute(fail);
    stage="resume";
    await page.goto(base+"/offline/");
    await click(btn("继续下载",id("seriesTask")));
    await waitPlan();
    check(first===1,"Resumed by re-fetching verified bytes");
    check(await page.evaluate(async()=> (await list("books",owner)).length===3),"Wrong initial count");
    stage="complete series";
    await click(id("seriesCatalog"));
    await dialog.waitFor();
    check(await tile(1).isDisabled(),"Already downloaded issue not recognized");
    await click(btn("选本组"));
    check((await dialog.getByRole("status").innerText()).includes("22 项"),"Group selection included a different range");
    await click(btn("整套全选"));
    check((await dialog.getByRole("status").innerText()).includes("24 项"),"Cover or issues missing");
    let release,started;
    const blocked=new Promise(resolve=>{started=resolve;});
    const gate=new Promise(resolve=>{release=resolve;});
    const hold="**/books/"+ids[4]+"/comic/0";
    await page.route(hold,async r=>{started();await gate;await r.abort().catch(()=>{});});
    await click(btn("下载所选"));
    await blocked;
    await click(btn("暂停下载",id("seriesTask")));
    await btn("继续下载",id("seriesTask")).waitFor({timeout:5000});
    release();
    await page.unroute(hold);
    await click(btn("继续下载",id("seriesTask")));
    await waitPlan();
    check(await page.evaluate(async()=> (await list("books",owner)).length===27 &&
      !(await list("jobs",owner)).length),"Missing files after bulk download");
    stage="online device badges";
    await page.goto(base+"/");
    await id("collection").waitFor();await idle();
    await click(page.locator('[data-view="library"]').first());
    await click(page.locator("#books .seriesVolume .issuePicker"));
    await click(page.locator("#issueBrowser .issueRefine"));
    await copies.filter({hasText:"26"}).waitFor({timeout:5000});
    await click(copies);
    // Preview placeholders can have their own SVG. Check the download badge of every issue.
    const downloaded=page.locator(".issueTiles [data-index]");
    check(await downloaded.count()===24 &&
      await downloaded.evaluateAll(items=>items.every(item=>
        item.querySelector("small:not([hidden]) svg") && item.getAttribute("aria-label").includes("本机已下载"))) &&
      await page.locator('.issueTiles [data-number="2"]').count()===1,
      "Missing published PDF or comic copies");
    await page.goto(base+"/offline/");await id("books").locator(".seriesCard").waitFor();await idle();
    stage="offline reload";
    await page.context().setOffline(true);
    await page.reload();
    await click(btn("离线选话",id("books")));
    await click(tile(1));
    await id("comicSurface").locator("img").waitFor({timeout:5000});
    await page.setViewportSize({width:320,height:568});
    const inspect=async type=>{
      await idle();
      const before=await id("position").textContent();
      await page.mouse.click(160,285);
      await id("comicDock").waitFor({state:"hidden",timeout:1700});
      check(!await id("back").isVisible() && await id("position").textContent()===before,"offline focus turned page");
      await page.mouse.click(160,285);
      await id("comicDock").waitFor({timeout:1700});
      await page.mouse.dblclick(185,230);
      const copy=id("comicZoomArea").locator(type);
      await copy.waitFor({timeout:3000});
      await page.waitForFunction(type=>{
        const frame=document.querySelector("#comicZoomArea "+type);
        if(type==="img")return frame?.naturalWidth>0;
        return frame?.width>document.querySelector("#pdfScroll canvas").width &&
          frame.getContext("2d").getImageData(frame.width/2,frame.height/2,1,1).data[3]===255;
      },type,{timeout:4500});
      await click(id("comicClose"));
      check(await id("position").textContent()===before,"offline zoom turned the page");
    };
    await inspect("img");
    await click(id("comicSeek"));
    await btn("第 3 页",id("stripPageDialog")).locator("canvas").waitFor({timeout:6000});
    await click(btn("第 3 页",id("stripPageDialog")));
    await page.waitForFunction(()=>document.getElementById("position").textContent.startsWith("3 / "));
    check(!await id("comicOptions").isVisible(),"Tools blocked the new image");
    await idle();
    check(await id("next").innerText()==="下一话","Next chapter not available at "+await id("position").innerText());
    await click(id("next"));
    await id("pdfScroll").locator("canvas").first().waitFor({timeout:5000});
    await idle();
    check(!await id("pdfZoom").isVisible(),"PDF controls should collapse");
    check(await id("pdfZoom").inputValue()==="page","Downloaded PDF did not fit the page");
    await page.waitForFunction(()=>!document.getElementById("pdfStatus").textContent,null,{timeout:5000});
    check(await id("pdfScroll").evaluate(el=>{
      const paper=el.querySelector("canvas").getBoundingClientRect();
      return el.scrollHeight===el.clientHeight && paper.top>=document.getElementById("back").getBoundingClientRect().bottom &&
        paper.bottom<=document.getElementById("next").getBoundingClientRect().top;
    }),"Offline page is clipped");
    await inspect("canvas");
    await click(id("seriesTools"));
    check(await id("pdfZoom").isVisible(),"Missing original zoom");
    await click(id("seriesTools"));
    check(await id("pdfScroll").locator("canvas").first().evaluate(el=>{
      const pixel=el.getContext("2d").getImageData(el.width/2,el.height/2,1,1).data;
      return el.width>2 && pixel[3]===255 && pixel[0]<180;
    }),"Stored PDF content missing");
    await click(id("seriesTools"));await click(id("comicPick"));
    await btn("第 2 页",id("stripPageDialog")).locator("canvas").waitFor({timeout:6000});
    await id("stripNumber").fill("2");
    await page.keyboard.press("Enter");
    await page.waitForFunction(()=>document.getElementById("position").textContent.startsWith("2 / "));
    await click(id("seriesChapters"));
    await click(tile(1));
    await click(id("prev"));
    await click(id("seriesChapters"));
    await click(tile(3));
    await click(id("next"));
    await click(id("next"));
    await click(id("back"));
    await idle();
    stage="competing position";
    const token=await page.evaluate(()=>localStorage.getItem("reader.session"));
    const remote=await page.request.put(base+"/api/v1/books/"+ids[3]+"/progress",{
      headers:{Authorization:"Bearer "+token},data:{page:1,offset:0,revision:0}});
    check(remote.ok(),"Failed to seed conflicting position");
    await page.context().setOffline(false);
    const conflict=id("books").getByRole("button",{name:/处理冲突/});
    await conflict.waitFor({timeout:15000});
    const trail=id("books").locator(".localTrail");
    if(await trail.locator(".trailToggle").getAttribute("aria-expanded")!=="true")
      await click(trail.locator(".trailToggle"));
    const collision=trail.locator('.trailEntry[data-sync=conflict][data-number="3"]');
    await collision.waitFor();
    check((await collision.innerText()).includes("待核对"),"missing conflict marker on logged issue");
    await click(collision);
    await btn("使用本机位置",id("conflicts")).waitFor();
    const choices=await id("conflicts").innerText();
    check(choices.includes("第 3 页") && choices.includes("第 2 页"),"both versions should be visible before choosing");
    await click(btn("使用本机位置",id("conflicts")));
    await idle();
    await click(id("resolveBack"));
    await idle();
    check(await page.evaluate(async()=>!(await list("positions",owner)).some(p=>p.dirty || p.conflict)),"Unresolved position");
    stage="switch account";
    await click(id("signOut"));
    await idle();
    await page.goto(base+"/");
    await login("读者");
    await click(page.locator('[data-view="library"]').first());
    await click(page.locator("#books .seriesVolume .issuePicker"));
    await click(page.locator("#issueBrowser .issueRefine"));
    await copies.filter({hasText:"0"}).waitFor({timeout:5000});
    await click(copies);
    check(!await page.locator(".issueTiles [data-index]").count(),"Member saw another account's downloads");
    await page.goto(base+"/offline/");
    await idle();
    check(!await page.locator(".seriesCard").count() && await id("seriesTask").isHidden() &&
      await page.evaluate(async()=>!!owner && !(await list("books",owner)).length),"Cached series belongs to another account");
    check(!errors.length,errors.join(" / "));
    return {offlineSeries:true};
  } catch(e) {
    const state=await page.evaluate(()=>["message","status","seriesTask","pdfStatus"].map(n=>
      document.getElementById(n)?.textContent?.slice(0,120)).join(" ")).catch(()=>"");
    throw Error(stage+" "+state+" "+errors.join(", ").slice(0,130)+" "+e.message.slice(0,300));
  }
}
