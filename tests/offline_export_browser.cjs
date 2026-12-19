async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async el=>{await idle();await el.click({timeout:6500});await idle();};
  const press=name=>click(id(name));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const select=async label=>{await id("noteSpace").selectOption({label},{timeout:4500});await idle();};
  const all=id("personalNotes"),rows=all.locator(".entry");
  const filter=async text=>{await id("noteTerm").fill(text);await id("noteTerm").press("Enter");await idle();};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  let stage="download";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);
    await press("enter");await id("collection").waitFor();
    await page.goto(base+"/offline/");await idle();
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    for(const name of ["秋日","冬雪","夜渡"]){
      await press("catalog");
      await id("catalogBook").selectOption({label:name});
      await press("download");
      await id("books").getByRole("button",{name:"打开《"+name+"》",exact:true}).waitFor({timeout:6500});
    }
    stage="hide after download";
    await page.goto(base+"/");await id("collection").waitFor();
    await press("moreViews");await press("openOrganizer");
    await click(page.locator('[data-space="tag"]'));
    await click(page.locator(".orgFolder").filter({hasText:"封存"}));
    await click(id("orgGroup").getByRole("button",{name:"隐藏标签",exact:true}));
    await id("orgGroup").getByRole("button",{name:"恢复标签",exact:true}).waitFor();
    await page.waitForFunction(()=>!document.getElementById("organizer").hasAttribute("aria-busy"));
    stage="offline";
    await page.goto(base+"/offline/");await id("copyScope").waitFor();await press("sync");
    await page.context().setOffline(true);await page.reload();
    await id("copyScope").waitFor();await press("localNotes");
    const dialog=id("noteExport");
    const open=async()=>{
      await press("exportLocalNotes");await dialog.waitFor({timeout:4000});
      await id("exportKind").selectOption("json");
      return JSON.parse(await id("exportText").inputValue());
    };
    const close=async()=>{
      await press("closeExport");
      check(!await id("exportText").inputValue() && !await id("downloadNotes").getAttribute("href"),"retained file");
    };
    const save=async extension=>{
      const event=page.waitForEvent("download",{timeout:6000});
      await press("downloadNotes");
      const file=await event;
      check(file.suggestedFilename().endsWith("."+extension),"unexpected extension");
      await file.saveAs(FIXTURE_DIRECTORY+"/offline."+extension);
    };
    const data=await open();
    check(data.books.length===2 && !JSON.stringify(data).includes("夜渡"),"hidden book leaked");
    await close();
    await select("隐藏区");
    const hidden=await open();
    check(hidden.books.length===1 && hidden.books[0].title==="夜渡","hidden scope");
    await close();
    stage="refine";
    await select("标签 · 山水");
    await id("noteTerm").fill("冬雪批注");
    await press("exportLocalNotes");
    check(!await dialog.isVisible() && (await id("message").textContent()).includes("查找"),"unsubmitted filter");
    await filter("冬雪批注");
    const scoped=await open();
    check(scoped.items.length===1 && !scoped.bookmarks.length && scoped.books.length===1 &&
      !scoped.books[0].review && scoped.books[0].title==="冬雪","scope expanded");
    await close();
    await filter("");
    await select("文件夹 · 山水");
    stage="pending review";
    await click(id("noteKind").locator('[data-kind="review"]'));
    await click(rows.locator(".resultButton"));
    await id("copyReviewBody").fill("离线手记 🌙 <本机>");
    await press("copyReviewSave");
    await id("copyReview").waitFor({state:"hidden"});
    await click(id("noteKind").locator('[data-kind=""]'));
    check(await rows.count()===40 && await id("nextNotes").isVisible(),"fixture needs pagination");
    stage="save";
    const full=await open();
    check(full.bookmarks.length===42 && full.items.length===1 && full.books.length===1 &&
        full.books[0].review.body==="离线手记 🌙 <本机>" &&
        (await id("exportHint").textContent()).includes("含 1 条"),"pending record or later page missing");
    for(const [width,height] of [[320,568],[844,390],[1280,820]]){
      await page.setViewportSize({width,height});
      check(await dialog.evaluate(e=>document.documentElement.scrollWidth<=innerWidth &&
        e.scrollWidth<=e.clientWidth && e.getBoundingClientRect().bottom<=innerHeight),"overflow "+width);
    }
    await save("json");
    await id("exportKind").selectOption("md");
    await save("md");
    await close();
    stage="clear review";
    await click(id("noteKind").locator('[data-kind="review"]'));
    await click(rows.locator(".resultButton"));
    await id("copyReviewBody").fill("");
    await page.evaluate(()=>{window.confirm=()=>true;});
    await press("copyReviewSave");
    await id("copyReview").waitFor({state:"hidden",timeout:4000});
    await press("exportLocalNotes");
    check(!await dialog.isVisible() && (await id("message").textContent()).includes("没有可导出"),"exported tombstone");
    check(!errors.length,errors.join(", "));
    return {offlineExportOK:true};
  }catch(e){
    const info=await page.evaluate(()=>["message","noteCount","noteSpace"].map(k=>
      document.getElementById(k)?.textContent.slice(0,90)).join(" ")).catch(()=>"");
    throw Error(stage+" "+info+" "+errors.join(", ").slice(0,100)+" "+e.message.slice(0,340));
  }
  // The fixture browser closes while still offline. Reconnecting would
  // deliberately send the pending review deletion to its original account.
}
