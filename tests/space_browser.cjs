async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click({timeout:5200});await idle();};
  const press=s=>click(id(s));
  const state=s=>click(id("spaceState").locator('[data-state="'+s+'"]'));
  const list=id("spaceList"),rows=list.locator("label:visible");
  const check=(pass,what)=>{if(!pass)throw Error(what);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const open=async()=>{await press("manageSpace");await id("spaceDialog").waitFor({timeout:4600});};
  let stage="book range";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("馆员");await id("password").fill(FIXTURE_PASSWORD);
    await press("enter");await id("collection").waitFor();await page.goto(base+"/offline/");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));await idle();
    const add=async last=>{
      await press("catalog");
      await id("catalogBook").selectOption({label:"青山渡"},{timeout:5000});await idle();
      await id("first").fill("1",{timeout:3500});await id("last").fill(String(last));
      await press("download");
    };
    await add(4);
    await id("books").locator(".bookDownload").waitFor({timeout:8000});
    const book=await page.evaluate(async()=>{const b=(await list("books",owner))[0];return {id:b.id,gen:b.gen};});
    let batches=0;
    await page.route("**/offline/pages",route=>++batches===2?route.abort():route.continue());
    await add(120);
    await page.waitForFunction(async()=>(await list("jobs",owner)).some(j=>j.failed && j.cursor===64),null,{timeout:12000});
    stage="audio";
    await press("mediaOpen");await click(id("mediaSearch").getByRole("button"));
    await id("mediaMatches").getByRole("checkbox",{name:/潮声/}).check({timeout:4200});
    await page.route("**/api/v1/offline/media/audio/*",route=>
      route.request().headers().range?.startsWith("bytes=2097152-")?route.abort():route.continue());
    await press("mediaDownload");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("未完成"),null,{timeout:12000});
    await press("mediaBack");
    stage="second tab";
    const second=await page.context().newPage();
    await second.goto(base+"/offline/");
    await second.waitForFunction(()=>!!owner && !document.body.hasAttribute("aria-busy"));
    await page.bringToFront();
    await page.context().setOffline(true);await page.reload();
    await id("books").locator(".bookDownload").waitFor({timeout:7000});await idle();
    stage="filters";
    await open();
    check(await rows.count()===3,"old book, unfinished range and song");
    check((await rows.first().innerText()).includes("2.0 MiB"),"partial size");
    check(await id("spaceToggle").isDisabled(),"bulk selection would abandon a task");
    await state("protected");
    check(await rows.count()===1 && await rows.locator("input").isDisabled(),"old copy unprotected");
    await state("partial");
    check(await rows.count()===2,"partial filter");
    await id("spaceQuery").fill("港湾");
    check(await rows.count()===1 && (await rows.innerText()).includes("潮声"),"album search");
    await press("spaceToggle");
    await id("spaceQuery").fill("青山");
    check((await id("spaceInfo").innerText()).includes("1 项在筛选范围外"),"hidden selection");
    await id("spaceType").selectOption("book");
    await press("spaceToggle");
    await state("selected");
    check(await rows.count()===2 && !await id("spaceQuery").inputValue(),"review across filters");
    for(const [width,height] of [[320,568],[844,390],[1366,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await page.evaluate(()=>["spaceDialog","spaceState","spaceList"].every(n=>{
        const e=document.getElementById(n);return e.scrollWidth<=e.clientWidth+1;
      })),"overflow "+width);
    }
    // Playwright CLI pauses multitab sessions at native modal prompts. Capture
    // this one decision inside the fixture. downloads_browser covers native dialogs.
    const confirmRemoval=async accept=>{
      await page.evaluate(answer=>{
        const original=window.confirm;
        window.confirm=text=>{
          window.confirm=original;
          window.capturedQuestion=text;
          return !!answer && text.startsWith("从这台设备移除所选");
        };
      },accept);
      await press("spaceRemove");
      return page.evaluate(()=>window.capturedQuestion);
    };
    const prompt=await confirmRemoval(false);
    check(prompt.includes("放弃 2 项") && await id("spaceDialog").isVisible(),"cancel");
    await click(rows.filter({hasText:"青山渡"}).locator("input"));
    check(await rows.count()===1,"review was not updated");
    stage="another tab";
    await second.evaluate(()=>new Promise(resolve=>{
      downloadShelf.duringTransfer(owner,"media",()=>new Promise(done=>{window.endTransfer=done;resolve(true);}));
    }));
    await confirmRemoval(true);
    check((await id("message").innerText()).includes("已移除 0 项"),"in-use audio not skipped");
    await second.evaluate(()=>window.endTransfer());await second.close();
    stage="stale state";
    await open();await state("partial");await press("spaceToggle");
    await page.evaluate(async()=>{
      const job=(await list("jobs",owner))[0];
      const p={page:64,text:"新页",bytes:6,sha256:sha256("新页")};
      if(!await stagePages(job,[p]))throw Error("stale book fixture");
      const m=(await mediaStore.rows("items",owner))[0];
      await mediaStore.append(m,new Blob([new Uint8Array([1,2,3])]));
    });
    await confirmRemoval(true);
    check((await id("message").innerText()).includes("已移除 0 项"),"stale rows deleted");
    stage="discard";
    await open();await state("partial");await press("spaceToggle");
    await confirmRemoval(true);
    check((await id("message").innerText()).includes("已移除 2 项"),"did not discard partial tasks");
    await page.reload();await id("books").locator(".bookDownload").waitFor({timeout:5000});await idle();
    check(await page.evaluate(async b=>{
      const old=await one("books",owner,b.id),pages=await list("pages",owner,b.id);
      return old.gen===b.gen && pages.length===4 && pages.every(p=>p.gen===b.gen) &&
        !(await list("jobs",owner)).length && !(await mediaStore.rows("items",owner)).length &&
        !(await mediaStore.rows("parts",owner)).length;
    },book),"old copy or leftover chunks");
    await click(id("books").getByRole("button",{name:"打开《青山渡》"}));
    await page.waitForFunction(()=>current && activePage?.number===0,null,{timeout:5300});
    check(!errors.length,errors.join(" "));
    return "cleanupOK";
  }catch(e){
    const body=await page.locator("body").innerText();
    throw Error(stage+" "+e.message.slice(0,330)+" "+errors.join(" ")+" "+body.slice(0,320));
  }
}
