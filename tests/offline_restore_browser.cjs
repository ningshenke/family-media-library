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
    const dialog=id("localRestore"),list=id("restoreRows");
    const wait=()=>page.waitForFunction(()=>!document.querySelector("#localRestore").hasAttribute("aria-busy"));
    const act=async name=>{await press(name);await wait();};
    const show=async name=>{
      await press("restoreLocalNotes");
      await id("restoreFile").setInputFiles(FIXTURE_DIRECTORY+"/"+name);
      await act("restorePreview");
      await id("restoreResults").waitFor({timeout:5000});
    };
    const pending=async()=>page.evaluate(async()=>{
      const b=(await list("books",owner)).find(b=>b.title==="秋日");
      return [localBookmarks.rows(b).length,b.reviewState?.body];
    });
    const row=mode=>list.locator('[data-mode="'+mode+'"]');
    await select("文件夹 · 山水");
    await page.setViewportSize({width:320,height:568});
    stage="bad archive";
    await press("restoreLocalNotes");
    await click(id("restorePaste").locator("summary"));
    const paste=async data=>{
      await id("restoreRaw").fill(JSON.stringify(data));
      await act("restorePreview");
    };
    await paste({version:99});
    check((await id("restoreStatus").textContent()).includes("v1"),"wrong archive accepted");
    const key=await page.evaluate(async()=>(await list("books",owner)).find(b=>b.title==="秋日").id);
    const valid={book:key,page:0,offset:0,quote:"x",endOffset:1,color:"blue"};
    await paste({format:"reader-rs.annotations",version:1,offsetUnit:"unicode-scalar",endExclusive:true,
      items:[valid,{...valid,color:"red"},{...valid,page:9000},{...valid,page:2},{...valid,page:2,note:"duplicate"}]});
    check(await row("skip").count()===5 && !await list.locator("input").count(),"invalid or conflicting input");
    await act("restoreClose");
    stage="two windows";
    await show("race.json");
    check(await row("replace").count()===1 && await row("add").count()===1,"wrong replacement scope");
    await act("restoreNew");
    const replacement=row("replace").locator("input");
    check(!await replacement.isChecked(),"bulk replacement");
    await replacement.check();
    await page.evaluate(()=>{window.confirm=()=>false;});
    await act("restoreApply");
    check((await pending()).join()==="0,旧书评","cancel wrote a record");
    const other=await page.context().newPage();
    try{
      await other.goto(base+"/offline/");
      await other.locator("#localNotes").click({timeout:6000});
      const entry=other.locator('#personalNotes .entry[data-kind="review"] .resultButton');
      await entry.click({timeout:6000});
      await other.locator("#copyReviewBody").fill("另一窗口");
      await other.locator("#copyReviewSave").click();
      await other.locator("#copyReview").waitFor({state:"hidden"});
      await other.locator("#personalNotes").getByText("另一窗口",{exact:false}).first().waitFor({timeout:3500});
    }finally{await other.close();}
    await page.evaluate(()=>{window.confirm=()=>true;});
    await act("restoreApply");
    check((await pending()).join()==="0,另一窗口" &&
      (await id("restoreStatus").textContent()).includes("本组未写入"),"partial or stale update");
    await act("restoreClose");
    stage="file and scope";
    await show("all.json");
    check((await id("restorePage").textContent())==="1 / 3","missing batches");
    for(let i=1;i<=3;i++){
      stage="batch "+i;
      const text=await list.innerText();
      check(!text.includes("夜渡") && !text.includes("冬雪"),"title outside selected scope");
      if(i===3)check(await row("skip").count()===2,"ineligible records");
      for(const [width,height] of [[320,568],[844,390],[1250,820]]){
        await page.setViewportSize({width,height});
        check(await dialog.evaluate(d=>document.documentElement.scrollWidth<=innerWidth &&
          d.scrollWidth<=d.clientWidth && d.getBoundingClientRect().bottom<=innerHeight),"overflow "+width);
      }
      await act("restoreNew");
      check(!await row("replace").locator("input:checked").count(),"bulk selected a replacement");
      for(const field of await row("replace").locator("input").all())await field.check();
      await act("restoreApply");
      const done=await id("restoreStatus").innerText();
      check(done.includes("已恢复") && await row("same").count()===(i===3?6:20),"restore count "+done);
      check(await id("restoreApply").isDisabled(),"repeat apply");
      if(i<3)await act("restoreNext");
    }
    await act("restoreClose");
    check(!await id("restoreRaw").inputValue() && !await list.textContent(),"retained archive");
    stage="reopen";
    await page.reload();await idle();await press("localNotes");await select("文件夹 · 山水");
    check((await pending()).join()==="42,原书评🌙","cold restart");
    await click(id("noteKind").locator('[data-kind="highlight"]'));
    check(await rows.count()===1 && (await rows.innerText()).includes("🌙"),"missing scalar highlight");
    await click(id("noteKind").locator('[data-kind=""]'));
    await filter("接页🌙");
    check(await rows.count()===1,"cross page missing");
    await click(rows.locator(".resultButton"));await id("reader").waitFor({timeout:5000});
    await press("back");await filter("");
    await select("隐藏区");
    await show("all.json");await act("restoreNext");await act("restoreNext");
    check(await row("add").count()===1 && (await row("add").textContent()).includes("夜渡书评"),"hidden scope");
    await act("restoreClose");await press("notesBack");
    stage="reconnect";
    await page.context().setOffline(false);
    await press("sync");await page.waitForFunction(()=>!syncing,null,{timeout:12000});
    await press("sync");
    await press("localNotes");await select("文件夹 · 山水");
    await show("all.json");
    check(await row("same").count()===20 && !await list.locator("input").count(),"reimport after sync");
    await act("restoreClose");
    check(!errors.length,errors.join(", "));
    return {localRestoreOK:true};
  }catch(e){
    const info=await page.evaluate(()=>["restoreStatus","message","noteCount","restoreSummary"].map(k=>
      document.getElementById(k)?.textContent.slice(0,90)).join(" ")).catch(()=>"");
    throw Error(stage+" "+info+" "+errors.join(", ").slice(0,130)+" "+e.message.slice(0,320));
  }
}
