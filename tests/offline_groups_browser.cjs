async page=>{
  const base=new URL(page.url()).origin;
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async button=>{await idle();await button.click({timeout:6500});};
  const press=s=>click(id(s));
  const check=(ok,message)=>{if(!ok)throw Error(message);};
  const button=(el,name)=>el.getByRole("button",{name,exact:true});
  const shelf=id("books"),shown=shelf.locator(":scope > .localBook:visible");
  const local=name=>shelf.locator(":scope > .localBook").filter({hasText:name});
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  async function login(name){
    await id("name").fill(name);await id("password").fill(FIXTURE_PASSWORD);
    await press("enter");await id("collection").waitFor();
    await page.goto(base+"/offline/");
    await idle();
  }
  let stage="add books";
  try{
    await page.setViewportSize({width:390,height:844});
    await login("sample");
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    for(const name of ["林间手记","山间小路"]){
      await press("catalog");
      await id("catalogBook").selectOption({label:name});
      await press("download");
      await local(name).waitFor({timeout:7500});
    }
    await press("seriesCatalog");
    const dialog=id("seriesDialog");
    for(const n of [1,2])await click(dialog.locator(".seriesTiles button").filter({hasText:"第00"+n+"话"}));
    await click(button(dialog,"下载所选"));
    await page.waitForFunction(()=>document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:25000});
    stage="download audio and video";
    await press("mediaOpen");
    await click(id("mediaSearch").getByRole("button"));
    async function pick(label){
      await id("mediaMatches").getByRole("checkbox",{name:new RegExp("^"+label+"(?: ·|$)")}).check();
    }
    await pick("潮声");
    await id("mediaKind").selectOption("audiobook");await pick("第一章");await pick("第二章");
    await id("mediaKind").selectOption("video");await pick("山河纪行");
    await press("mediaDownload");
    await page.waitForFunction(()=>document.getElementById("mediaStatus").textContent.includes("所选影音已下载"),null,{timeout:24000});
    await press("mediaBack");await idle();
    const scope=id("copyScope");
    const select=async text=>{
      const value=await scope.evaluate((e,text)=>Array.from(e.options).find(o=>o.text.startsWith(text))?.value,text);
      check(value!==undefined,"missing group "+text);
      await scope.selectOption(value);await idle();
    };
    stage="check group names and cached copies";
    await scope.waitFor({timeout:6000});
    check(!(await scope.innerText()).includes("未下载分组"),"uncached group");
    check(await page.evaluate(async()=>{
      const items=(await copyGroups.read(owner)).items;
      return items.length===8 && !items.some(row=>row.hidden);
    }),"8 ready files");
    stage="device layouts";
    const choice=layout=>id("localViews").locator('[data-layout="'+layout+'"]');
    const view=async layout=>{
      await click(choice(layout));
      check(await choice(layout).getAttribute("aria-pressed")==="true" &&
        await shelf.getAttribute("data-layout")===layout,"layout "+layout);
    };
    const fits=async()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth);
    check(await choice("details").getAttribute("aria-pressed")==="true","default details");
    await view("grid");
    for(const width of [320,390,1120]){
      await page.setViewportSize({width,height:800});
      const columns=await shown.evaluateAll(nodes=>new Set(nodes.map(n=>n.getBoundingClientRect().left)).size);
      check(columns>=(width===320?2:width===390?3:5) && await fits(),"grid columns "+width);
    }
    await page.setViewportSize({width:390,height:844});
    const novel=local("林间手记"),toggle=novel.locator(".compactMore");
    await toggle.focus();await page.keyboard.press("Enter");
    check(await toggle.getAttribute("aria-expanded")==="true" && await novel.locator(".primary").first().isVisible(),
      "inline details");
    check(await novel.evaluate(card=>card.querySelector(".compactMore").getBoundingClientRect().bottom<=
      card.querySelector(".downloadArt").getBoundingClientRect().top),"close button overlaps cover");
    await page.keyboard.press("Escape");
    check(await toggle.evaluate(b=>b===document.activeElement && b.getAttribute("aria-expanded")==="false"),"focus recovery");
    await view("list");
    check(await shown.evaluateAll(rows=>rows.every(r=>r.offsetHeight<=100) &&
      new Set(rows.map(r=>r.getBoundingClientRect().left)).size===1),"list not compact");
    await id("localQuery").fill("第二章");
    const target=shelf.locator(".mediaSet:visible .compactOpen");
    check((await target.getAttribute("aria-label")).includes("第二章"),"wrong search playback target");
    await view("grid");
    check(await id("localQuery").inputValue()==="第二章" && (await target.getAttribute("aria-label")).includes("第二章"),
      "selection lost on layout change");
    await click(target);
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.currentTime>.1);
    check((await id("mediaNow").locator("h2").innerText())==="第二章","played the wrong chapter");
    await press("mediaBack");await idle();
    await id("localQuery").fill("");
    await id("localOrder").selectOption("name");
    await select("随身");
    await view("list");
    check(await id("localOrder").inputValue()==="name" && await fits(),"lost order or overflow");
    check(await shown.count()===3 && !await local("山河纪行").count(),"scope at copy level");
    check((await scope.innerText()).includes("随身 · 4"),"per chapter count");
    stage="hide tag on this device";
    await page.goto(base+"/");
    await id("collection").waitFor();
    await press("moreViews");await press("openOrganizer");
    await click(page.locator('[data-space="tag"]'));
    await click(page.locator(".orgFolder").filter({hasText:"归档"}));
    await click(button(id("orgGroup"),"隐藏标签"));
    await button(id("orgGroup"),"恢复标签").waitFor();
    await page.waitForFunction(()=>!document.getElementById("organizer").hasAttribute("aria-busy"));
    stage="cold offline";
    await page.context().setOffline(true);
    await page.goto(base+"/offline/");
    await scope.waitFor({timeout:9000});await idle();
    check((await scope.innerText()).includes("隐藏区 · 3"),"tag edit not persisted before offline");
    check(!await local("山间小路").count() && !(await shelf.textContent()).includes("第002话"),"hidden book or comic leaked");
    check(await shown.count()===5,"unexpected default cards");
    check(await choice("list").getAttribute("aria-pressed")==="true","lost layout on offline start");
    stage="offline refresh keeps expanded details";
    const more=local("潮声").locator(".compactMore");
    await click(more);await idle();
    await press("sync");await idle();
    check(await more.getAttribute("aria-expanded")==="true","reconnect collapsed current download");
    check((await id("message").innerText()).includes("重连后自动同步"),"offline sync feedback");
    await select("出游");
    check(!await shelf.locator(".openCopy").count(),"carried details across groups");
    await select("全部可见");
    for(const width of [320,390,1200]){
      await page.setViewportSize({width,height:720});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"overflow "+width);
    }
    await id("localQuery").fill("山间小路");
    check(!await shown.count(),"hidden search");
    await id("localQuery").fill("出游");check(await shown.count()===2,"search tag");
    await select("隐藏区");
    check(await shown.count()===3 && await local("山间小路").count()===1,"recover hidden copies");
    await select("随身");
    check(await shown.count()===3 && !await local("山间小路").count(),"visible group");
    const comic=shelf.locator(".seriesCard");
    check((await comic.textContent()).includes("第001话") && !(await comic.textContent()).includes("第002话"),"comic grouping");
    check(await page.evaluate(async()=>{
      const m=(await mediaStore.rows("items",owner)).find(m=>m.title==="第一章");
      const plan=await mediaStore.audioPlan({id:m.id,gen:m.generation,kind:m.kind,owner,group:localGroups.scope()});
      return plan.tracks.length===1 && plan.tracks[0].title==="第一章";
    }),"native queue escaped scope");
    stage="play one chapter without hidden neighbor";
    await click(shelf.locator('[data-kind="audiobook"] .compactOpen').filter({hasText:"第一章"}));
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.currentTime>.1);
    check(!(await id("mediaSaved").textContent()).includes("第二章"),"hidden chapter in local playback");
    await id("mediaNow").locator("audio").evaluate(a=>a.currentTime=a.duration-.25);
    await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.ended);
    await press("mediaBack");await idle();
    await select("夜航");
    check(await shown.count()===2 && await local("林间手记").count()===1,"overlap");
    stage="read and return";
    await view("grid");
    const cover=novel.locator(":scope > .downloadArt");
    await cover.scrollIntoViewIfNeeded();
    const box=await cover.boundingBox();
    await page.mouse.click(box.x+box.width/2,box.y+box.height/2);
    await id("reader").waitFor();await idle();
    await page.keyboard.press("PageDown");await idle();
    await page.waitForFunction(()=>offlineOffset>0 || activePage.number>0);
    await press("openChapters");await press("leaveBook");await idle();
    check(await shown.count()===2 && (await scope.evaluate(e=>e.selectedOptions[0].text)).startsWith("夜航"),"lost selection");
    check((await novel.locator(".compactInfo").innerText())==="待同步","missing pending position");
    await view("details");
    check(!await shelf.locator(".compactOpen:visible").count() && await novel.locator(".primary").first().isVisible(),
      "details controls not restored");
    await view("grid");
    await press("manageSpace");await id("spaceDialog").waitFor();
    stage="space by group with the server offline";
    const scopeBox=id("spaceScope"),spaceRows=id("spaceList").locator("label:visible");
    const pickSpace=async prefix=>{
      const value=await scopeBox.evaluate((el,p)=>[...el.options].find(o=>o.text.startsWith(p))?.value,prefix);
      check(value!==undefined,"missing space group "+prefix);
      await scopeBox.selectOption(value);
    };
    const checked=id("spaceList").locator("input:checked");
    check(await scopeBox.inputValue()===await scope.inputValue() && await spaceRows.count()===2,"current folder");
    check(await spaceRows.filter({hasText:"林间手记"}).locator("input").isDisabled(),"pending reading progress");
    await press("spaceToggle");
    check(await checked.count()===1 && (await id("spaceInfo").innerText()).includes("多个分组"),"shared file");
    await pickSpace("出游");
    check(await spaceRows.count()===2 && await checked.count()===1,"same movie selected twice");
    await press("spaceToggle");
    await pickSpace("随身");
    check(await spaceRows.count()===3 && !await spaceRows.filter({hasText:"第二章"}).count(),"hidden folder member");
    await click(id("spaceState").locator('[data-state="selected"]'));
    check(await spaceRows.count()===2 && await checked.count()===2,"review selection across overlapping groups");
    await page.evaluate(()=>{const ask=window.confirm;window.confirm=q=>{window.confirm=ask;window.promptText=q;return false;};});
    await press("spaceRemove");await idle();
    check((await page.evaluate(()=>window.promptText)).includes("所有分组") && await checked.count()===2,"shared warning");
    await pickSpace("全部可见");
    check(await spaceRows.count()===5 && !(await scopeBox.textContent()).includes("归档"),"visible count");
    await id("spaceQuery").fill("山间小路");
    check(!await spaceRows.count(),"hidden title in search");
    await id("spaceQuery").fill("随身");
    check(await spaceRows.count()===3,"search by folder");
    await pickSpace("隐藏区");
    check(!await checked.count() && !await id("spaceQuery").inputValue() && await spaceRows.count()===3,"hidden area");
    await press("spaceToggle");
    check(await checked.count()>0,"cannot manage hidden downloads");
    await pickSpace("全部可见");
    check(!await checked.count() && await id("spaceRemove").isDisabled(),"hidden selection escaped");
    await press("spaceToggle");
    check(!await id("spaceList").locator("label[hidden] input:checked").count(),"bulk picked hidden files");
    for(const [width,height] of [[320,568],[844,390],[390,844]]){
      await page.setViewportSize({width,height});
      check(await id("spaceDialog").evaluate(el=>{
        const box=selector=>el.querySelector(selector).getBoundingClientRect();
        return el.scrollWidth<=el.clientWidth+1 && box("#spaceList").height>=76 &&
          box("#spaceList").bottom<=box(".spaceEnd").top && box("#spaceRemove").bottom<=innerHeight;
      }),"space list or actions clipped "+width);
    }
    stage="stale selection after another organizer write";
    // A second writer can commit without a storage event reaching this tab.
    await page.evaluate(async()=>{
      const data=await copyGroups.read(owner);
      await copyGroups.update(owner,data.stamp,row=>row);
      const ask=window.confirm;
      window.confirm=()=>{window.confirm=ask;return true;};
    });
    await press("spaceRemove");await idle();
    check(!await id("spaceDialog").isVisible() && (await id("message").innerText()).includes("重新打开空间管理"),
      "stale removal was accepted");
    await press("manageSpace");await id("spaceDialog").waitFor();
    await pickSpace("全部可见");
    check(await spaceRows.count()===5 && !await checked.count(),"removed a file after a group change");
    await page.keyboard.press("Escape");
    stage="reconnect";
    await page.context().setOffline(false);
    await id("localFlags").waitFor({state:"hidden",timeout:18000});
    await press("sync");await idle();
    stage="stage visibility with server disconnected";
    await page.setViewportSize({width:390,height:844});
    await select("全部可见");
    await page.context().setOffline(true);
    const visibility=id("visibilityDialog"),toggles=id("visibilityTabs");
    const openChoices=async mode=>{
      await press("visibilityOpen");await visibility.waitFor();
      await click(button(toggles,mode));
    };
    const row=name=>id("visibilityRows").locator(".visibilityRow").filter({hasText:name});
    const mark=async name=>row(name).first().locator("input").check({timeout:4000});
    const confirmSave=async (key="visibilitySave")=>{
      await page.evaluate(()=>{
        const old=window.confirm;
        window.confirm=msg=>{
          window.confirm=old;
          return msg.includes("未下载的文件") || msg.includes("放弃这些本机更改");
        };
      });
      await press(key);await idle();
    };
    const expected=async count=>page.waitForFunction(n=>copyVisibility.pending()===n,count,{timeout:14000});
    await openChoices("文件");
    check(!await row("山间小路").count(),"hidden title in ordinary list");
    await mark("潮声");
    await mark("林间手记");
    await press("visibilitySave");await idle();await expected(2);
    check(!await local("潮声").count() && !await local("林间手记").count(),"individual visibility");
    await openChoices("标签");
    await mark("出游");await confirmSave();await expected(3);
    check(!await local("山河纪行").count(),"hidden video via tag");
    check(await page.evaluate(async()=>{
      const data=await copyGroups.read(owner);
      const rows=data.items.map(r=>({...r,hidden:false}));
      await copyGroups.holdPending(owner,rows);
      return rows.filter(r=>r.hidden).length===3;
    }),"queued transfers ignored pending file or tag");
    await page.setViewportSize({width:390,height:844});
    await page.reload();await id("visibilityOpen").waitFor();await idle();await expected(3);
    check(!await local("潮声").count() && !await local("林间手记").count() &&
      !await local("山河纪行").count(),"pending flags lost on cold restart");
    await openChoices("恢复");
    check((await row("潮声").innerText()).includes("单独隐藏") &&
      (await row("潮声").innerText()).includes("出游"),"two independent causes");
    check(await row("山河纪行").locator("input").isDisabled(),"implied flag was editable");
    for(const width of [320,390,1120]){
      await page.setViewportSize({width,height:720});
      check(await visibility.evaluate(d=>d.scrollWidth<=d.clientWidth && d.getBoundingClientRect().right<=innerWidth),
        "visibility overflow "+width);
    }
    await page.setViewportSize({width:390,height:844});
    await mark("潮声");
    await press("visibilitySave");await idle();await expected(2);
    check(!await local("潮声").count(),"restored past hidden tag");
    stage="lost successful visibility response";
    const endpoint="**/me/organizer/copies";
    let saved=0;
    await page.route(endpoint,async route=>{
      if(route.request().method()!=="PUT")return route.continue();
      const response=await route.fetch();
      if(response.ok())saved++;
      await route.abort();
    },{times:1});
    await page.context().setOffline(false);
    await id("copyWarning").waitFor({timeout:11000});
    check(saved===1,"lost write did not reach server");
    await press("sync");await idle();await expected(0);
    check(!await local("潮声").count() && !await local("林间手记").count(),"acknowledgement lost");
    const state=()=>page.evaluate(async()=>{
      const shelf=await call("/me/organizer");
      const file=shelf.files.find(f=>f.title==="林间手记");
      return [file.hidden,shelf.groups.find(g=>g.name==="出游").hidden];
    });
    check((await state()).every(Boolean),"server flags missing");
    stage="concurrent member edit and explicit conflict choices";
    const race=async()=>{
      await page.context().setOffline(true);
      await openChoices("恢复");
      await mark("标签 · 出游");await mark("林间手记");await confirmSave();await expected(2);
      check(await local("潮声").count() && await local("林间手记").count(),"restore projection");
      await page.route(endpoint,async route=>{
        const {owner,revision}=route.request().postDataJSON();
        await route.fetch({url:base+"/api/v1/me/organizer?page=0",method:"PUT",
          postData:{owner,revision,change:{op:"layout",layout:"list"}}});
        await route.continue();
      },{times:1});
      await page.context().setOffline(false);
      await page.waitForFunction(()=>document.getElementById("visibilityOpen").textContent==="核对隐藏设置",
        null,{timeout:14000});
      check((await state()).every(Boolean),"overwrote concurrent revision");
      await press("visibilityOpen");await visibility.waitFor();
      check((await id("visibilityRows").innerText()).includes("服务器隐藏"),"missing server comparison");
    };
    await race();
    await confirmSave("visibilityDiscard");await expected(0);
    check(!await local("潮声").count() && !await local("林间手记").count(),"discarded projection still visible");
    await race();
    await confirmSave();await expected(0);
    check(!(await state()).some(Boolean),"explicit reapply failed");
    check(!await local("山间小路").count(),"unrelated hidden tag lost");
    stage="offline membership across groups";
    await page.context().setOffline(true);
    const group=id("memberGroup"),name=id("memberName"),rows=id("memberRows");
    const file=title=>rows.locator("label").filter({hasText:title}).locator("input");
    const editGroup=async(kind,label)=>{
      await press("memberOpen");await id("memberDialog").waitFor();
      await click(id("memberTabs").locator('[data-kind="'+kind+'"]'));
      await group.selectOption(label?{label}:"");
    };
    const commit=async(confirm=false)=>{
      if(confirm){
        await page.evaluate(()=>{const old=window.confirm;window.confirm=msg=>{
          window.confirm=old;return msg.includes("隐藏标签") || msg.includes("筛选外");
        };});
      }
      await press("memberSave");await idle();
      check(!await id("memberDialog").isVisible(),"group edit was not saved");
    };
    await editGroup("folder");
    check(!await file("山间小路").count(),"hidden download in ordinary group editor");
    await name.fill("夜航");
    await file("林间手记").check();
    check(await id("memberSave").isDisabled(),"duplicate name allowed");
    await name.fill("初稿");
    await file("潮声").check();
    for(const width of [320,390,1120]){
      await page.setViewportSize({width,height:740});
      check(await id("memberDialog").evaluate(d=>d.scrollWidth<=d.clientWidth && d.getBoundingClientRect().right<=innerWidth),
        "group editor overflow "+width);
    }
    await page.setViewportSize({width:390,height:844});
    await commit();await expected(3);
    await select("初稿");
    const draftID=await scope.inputValue();
    await editGroup("folder","初稿");await press("memberManage");
    await id("memberRename").fill("通勤路线");await press("memberApply");await idle();
    await expected(3);
    check(await scope.inputValue()===draftID && await shown.count()===2 &&
      (await scope.innerText()).includes("通勤路线"),"mixed book and music rename lost selection");
    await select("通勤路线");
    check(await shown.count()===2 && await novel.count()===1,"created folder projection");
    const stable=await scope.inputValue();
    await editGroup("folder","夜航");
    check(await file("林间手记").isChecked(),"membership not selected");
    await file("林间手记").uncheck();
    await commit();await expected(4);
    check(await shown.count()===2 && await scope.inputValue()===stable,"removed from wrong group");
    await select("夜航");
    check(!await novel.count() && await local("山河纪行").count()===1,"removed member still shown");
    await editGroup("folder","夜航");await press("memberManage");
    await press("memberRemove");await press("memberRemove");await idle();await expected(4);
    check(!(await scope.innerText()).includes("夜航"),"removed video folder stayed in scope");
    await editGroup("folder","夜航 · 待移除");await commit();await expected(4);
    await select("夜航");
    check(!await novel.count() && await local("山河纪行").count()===1,"folder undo lost staged membership");
    await editGroup("folder","空文件夹");
    await id("memberFind").fill("第一章");
    await press("memberAll");
    await commit();await expected(5);
    await editGroup("tag");
    await name.fill("散步");await file("林间手记").check();
    await commit();await expected(7);
    await editGroup("tag","归档 · 已隐藏");
    await file("山河纪行").check();await commit(true);await expected(8);
    await select("全部可见");
    check(!await local("山河纪行").count(),"hidden tag failed to mask new member");
    await editGroup("tag","归档 · 已隐藏");
    await id("memberSubset").selectOption("hidden");
    await file("山河纪行").uncheck();await commit(true);await expected(7);
    check(await local("山河纪行").count()===1,"local undo lost original visibility");
    await page.reload();await id("memberOpen").waitFor();await idle();
    await select("空文件夹");check(await shown.count()===1 && await local("第一章").count(),"empty group edit lost");
    await select("散步");check(await shown.count()===1 && await novel.count(),"new tag lost");
    await select("通勤路线");
    check(await scope.inputValue()===stable && await shown.count()===2,"offline group ID changed");
    stage="missing acknowledgement for creation";
    let creations=0;
    await page.route(endpoint,async route=>{
      const response=await route.fetch();
      if(response.ok())creations++;
      await route.abort();
    },{times:1});
    await page.context().setOffline(false);
    await id("copyWarning").waitFor({timeout:11000});
    check(creations===1,"server did not accept new group");
    await press("sync");await idle();await expected(0);
    check(await scope.inputValue()===stable,"group ID changed after retry");
    check(await page.evaluate(async stable=>{
      const data=await call("/me/organizer");
      const created=data.groups.filter(g=>g.name==="通勤路线");
      const note=await call("/me/notebook/books?space="+stable);
      const book=data.files.find(f=>f.title==="林间手记");
      const labels=data.groups.filter(g=>book.groups.includes(g.id)).map(g=>g.name).sort();
      return created.length===1 && String(created[0].id)===stable &&
        note.books.length===1 && note.books[0].id===book.id &&
        labels.join("/")===["随身","通勤路线","散步"].sort().join("/");
    },stable),"server membership, note scope or duplicate creation");
    stage="membership conflict on remote group rename";
    await page.context().setOffline(true);
    await editGroup("folder","通勤路线");await file("潮声").uncheck();await commit();
    await expected(1);
    await page.route(endpoint,async route=>{
      const {owner,revision}=route.request().postDataJSON();
      await route.fetch({url:base+"/api/v1/me/organizer?page=0",method:"PUT",
        postData:{owner,revision,change:{op:"rename",group:Number(stable),name:"早班车"}}});
      await route.continue();
    },{times:1});
    await page.context().setOffline(false);
    await page.waitForFunction(()=>document.getElementById("visibilityOpen").textContent==="核对分组设置");
    await press("visibilityOpen");await visibility.waitFor();
    check((await id("visibilityRows").innerText()).includes("早班车"),"rename not shown");
    await page.evaluate(()=>{window.confirm=m=>m.includes("本机选择同步");});
    await press("visibilitySave");await idle();await expected(0);
    await select("早班车");
    check(await shown.count()===1 && await novel.count() && await scope.inputValue()===stable,"wrong group after rebase");
    stage="new folder has same name as another device";
    await page.context().setOffline(true);
    await editGroup("folder");
    await name.fill("散步日");await file("潮声").check();await commit();await expected(2);
    await select("散步日");
    const draftId=await scope.inputValue();
    await page.route(endpoint,async route=>{
      const {owner,revision}=route.request().postDataJSON();
      await route.fetch({url:base+"/api/v1/me/organizer?page=0",method:"PUT",
        postData:{owner,revision,change:{op:"create",category:"folder",name:"散步日"}}});
      await route.continue();
    },{times:1});
    await page.context().setOffline(false);
    await page.waitForFunction(()=>document.getElementById("visibilityOpen").textContent==="核对分组设置");
    await press("visibilityOpen");await visibility.waitFor();
    check(await id("visibilitySave").isDisabled(),"same-name collision would overwrite");
    await visibility.locator(".retryName").fill("河边散步");
    await press("visibilitySave");await idle();await expected(0);
    await select("河边散步");
    check(await scope.inputValue()===draftId && await local("潮声").count()===1,"renamed file mapping lost");
    check(await page.evaluate(async stable=>{
      const data=await call("/me/organizer");
      const song=data.files.find(f=>f.title==="潮声");
      const other=data.groups.find(g=>g.name==="散步日");
      return other && song.groups.includes(Number(stable)) && !song.groups.includes(other.id);
    },draftId),"merged into the other device's new group");
    stage="remove one local copy from overlapping tags";
    await press("manageSpace");await id("spaceDialog").waitFor();
    await pickSpace("河边散步");
    check(await spaceRows.count()===1,"tag usage");
    await press("spaceToggle");
    await page.evaluate(()=>{const ask=window.confirm;window.confirm=q=>{window.confirm=ask;return q.includes("所有分组");};});
    await press("spaceRemove");await idle();
    check(!await id("spaceDialog").isVisible() && !await local("潮声").count(),"remove shared download");
    await select("全部可见");
    check(!await local("潮声").count() && await local("林间手记").count()===1,"overlap or extra removal");
    stage="sign out after visibility sync";
    await press("signOut");await idle();
    check(!await scope.locator("option").count() && !await shown.count(),"sign out");
    await page.goto(base+"/");await login("second");
    check(!await scopeBox.locator("option").count(),"space groups survived account switch");
    check(!await shown.count() && !await scope.isVisible() && !(await scope.textContent()).includes("随身"),"other account");
    check(await choice("details").getAttribute("aria-pressed")==="true","other account inherited layout");
    check(!errors.length,errors.join(","));
    return {copyGroupsOK:true};
  }catch(e){
    const info=await page.evaluate(()=>["message","mediaStatus","copyScope","orgMessage","copyWarning"].map(k=>
      document.getElementById(k)?.innerText?.slice(0,125)).join(" ")).catch(()=>"");
    throw Error(stage+" "+info+" "+errors.join(", ").slice(0,180)+" "+e.message.slice(0,340));
  }finally{await page.context().setOffline(false);}
}
