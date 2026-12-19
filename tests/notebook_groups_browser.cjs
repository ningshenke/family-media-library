async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async el=>{await idle();await el.click({timeout:6500});await idle();};
  const press=name=>click(id(name));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const select=async label=>{await id("noteSpace").selectOption({label},{timeout:4500});await idle();};
  const all=id("personalNotes"),rows=all.locator(".entry"),books=id("noteBook");
  const filter=async text=>{await id("noteTerm").fill(text);await id("noteTerm").press("Enter");await idle();};
  const selected=async()=>id("noteSpace").evaluate(e=>e.selectedOptions[0]?.text);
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
    await page.goto(base+"/");await id("collection").waitFor();
    await page.setViewportSize({width:1250,height:845});
    stage="visible";
    await press("showNotes");
    await id("noteSpace").waitFor({timeout:6000});await idle();
    check(!(await books.textContent()).includes("夜渡") && !(await books.textContent()).includes("旧城"),"title leaked");
    await filter("夜渡");check(!await rows.count(),"hidden quote leaked");
    await filter("");
    await select("文件夹 · 山水");
    check(await rows.count()===40 && await books.locator("option").count()===2,"first page or list");
    await press("nextNotes");check(await rows.count()===43,"pagination");
    stage="cross filter";
    await select("标签 · 山水");
    await id("noteTag").fill("人物");await id("noteTag").press("Enter");await idle();
    check(await rows.count()===1 && (await all.innerText()).includes("冬雪批注"),"intersection");
    await click(rows.locator(".resultButton"));
    await id("reader").waitFor({timeout:6000});await press("back");
    await id("noteSpace").waitFor();await idle();
    check(await selected()==="标签 · 山水" && await rows.count()===1,"lost scope after opening text");
    await click(id("noteFiles").locator("summary"));await press("exportNotes");
    await id("noteExport").waitFor();
    await id("exportKind").selectOption("json");
    const record=JSON.parse(await id("exportText").inputValue());
    check(record.books.length===1 && record.books[0].title==="冬雪" &&
      record.items.length===1 && !record.bookmarks.length,"unscoped export");
    await press("closeExport");
    stage="another client hides a label before export";
    const hideTag=hidden=>page.evaluate(async hidden=>{
      const route="/me/organizer";
      const {owner,revision,groups}=await api(route);
      const group=groups.find(g=>g.category==="tag" && g.name==="山水").id;
      await api(route,"PUT",{owner,revision,change:{op:"hideTag",hidden,group}});
    },hidden);
    await hideTag(true);
    await click(id("noteFiles").locator("summary"));await press("exportNotes");
    check(!await id("noteExport").isVisible() && !await rows.count() &&
      !(await books.textContent()).includes("冬雪") && await selected()==="原分组暂无可用书籍",
      "stale export silently expanded the selection");
    await hideTag(false);
    await select("隐藏区");
    check(await rows.count()===1 && await rows.locator(".resultButton").isDisabled() &&
      (await all.innerText()).includes("恢复后打开原书"),"hidden source link");
    await page.setViewportSize({width:320,height:584});
    check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"mobile online");
    stage="offline";
    await page.goto(base+"/offline/");await id("copyScope").waitFor();await press("sync");
    await page.context().setOffline(true);await page.reload();
    await id("copyScope").waitFor();await press("localNotes");
    check(!(await books.textContent()).includes("夜渡"),"offline titles");
    await filter("夜渡");check(!await rows.count(),"offline hidden note leaked");
    await filter("");
    await select("隐藏区");
    check(await rows.count()===3 && (await all.innerText()).includes("夜渡批注") && (await all.innerText()).includes("夜渡书评"),"hidden record lost during sync");
    await select("文件夹 · 山水");
    check(await rows.count()===40 && !(await all.innerText()).includes("夜渡"),"offline grouping");
    await press("notesBack");
    await id("copyScope").selectOption({label:"旅途 · 2"});await idle();
    await press("localNotes");
    check(await selected()==="文件夹 · 旅途","initial shelf scope");
    await select("标签 · 山水");
    check(await rows.count()===3 && (await all.innerText()).includes("冬雪批注") && (await all.innerText()).includes("冬雪书评"),"offline tag");
    for(const [width,height] of [[320,568],[844,390],[1280,820]]){
      await page.setViewportSize({width,height});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"overflow "+width);
    }
    await press("notesBack");await press("signOut");
    check(!(await id("noteSpace").textContent()).includes("山水") && !await rows.count(),"retained groups");
    check(!errors.length,errors.join(", "));
    return {notebookGroupsOK:true};
  }catch(e){
    const info=await page.evaluate(()=>["message","noteCount","noteSpace"].map(k=>
      document.getElementById(k)?.textContent.slice(0,90)).join(" ")).catch(()=>"");
    throw Error(stage+" "+info+" "+errors.join(", ").slice(0,100)+" "+e.message.slice(0,340));
  }finally{await page.context().setOffline(false);}
}
