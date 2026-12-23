async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const $=s=>page.locator(s),id=s=>$("#"+s);
  const check=(v,msg)=>{if(!v)throw Error(msg);};
  page.setDefaultTimeout(12000);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const click=async el=>{await idle();await el.click();await idle();};
  const press=s=>click(id(s));
  const gallery=id("copyGallery");
  const tile=name=>$(".copyTile").filter({has:page.locator("strong",{hasText:name})});
  const face=name=>tile(name).locator(".copyFace");
  const title=name=>face(name).textContent();
  const art=async name=>{
    const image=face(name).locator("img");
    await image.waitFor();
    check(await image.evaluate(i=>i.naturalWidth>0 && i.naturalHeight>0),"decode "+name);
    return image.getAttribute("src");
  };
  const restart=async()=>{await page.reload();await id("copyBrowse").waitFor();await idle();};
  const enter=async name=>{await press("copyBrowse");await press("copyEditMode");await click(tile(name));};
  const mode=name=>click($('#copyCoverModes [data-mode="'+name+'"]'));
  const pick=name=>click($(".copyChoice").filter({hasText:name}));
  const queue=n=>page.waitForFunction(n=>copyVisibility.pending()===n,n);
  const confirm=()=>page.evaluate(()=>{
    const prev=window.confirm;window.confirm=q=>{window.confirm=prev;return q.startsWith("确认");};
  });
  let stage="download";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await id("collection").waitFor();await press("moreViews");await press("openOrganizer");
    await click($('[data-space="folder"]'));
    await click($(".orgFolder").filter({hasText:"随身"}).first());
    await click($("#orgGroup .orgDownload"));await $("#groupDownload[open]").waitFor();
    await click(page.getByRole("button",{name:"开始下载",exact:true}));
    await page.waitForFunction(()=>$("groupTask").hidden && $("message").textContent.includes("分组下载完成"),null,{timeout:45000});
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await press("sync");
    const remote=await page.request.post(base+"/api/v1/auth/login",{data:{name:"sample",password:FIXTURE_PASSWORD}});
    const headers={Authorization:"Bearer "+(await remote.json()).token},url=base+"/api/v1/me/organizer";
    const race=async name=>{
      const data=await (await page.request.get(url,{headers})).json();
      const group=data.groups.find(g=>g.name==="随身").id;
      const {kind,id}=data.files.find(f=>f.title===name);
      const response=await page.request.put(url,{headers,data:{owner:data.owner,revision:data.revision,
        change:{op:"groupCover",group,mode:"pick",file:{kind,id}}}});
      check(response.ok(),"remote edit");
      await page.context().setOffline(false);
      await page.waitForFunction(()=>$("visibilityOpen").textContent==="核对分组设置",null,{timeout:15000});
      await press("visibilityOpen");
      const info=await $("#visibilityRows").innerText();
      check(info.includes("本机指定「山河纪行」") && info.includes("服务器指定「"+name+"」"),info);
      await confirm();
    };
    stage="cold offline";
    await page.context().setOffline(true);await restart();
    await enter("随身");
    const sheet=id("copyCoverDialog");
    check(await $(".copyChoice").count()===5 && await $(".copyChoice[aria-pressed=true]").filter({hasText:"潮声"}).count(),"initial");
    check(await $(".copyChoice").filter({hasText:"远行"}).filter({hasText:"漫画"}).count()===1,"comic label");
    check(await id("copyCoverSave").isDisabled(),"unchanged");
    await art("随身");
    await pick("山河纪行");
    await page.evaluate(()=>renderShelf());
    check(await sheet.isVisible() && await $(".copyChoice[aria-pressed=true]").filter({hasText:"山河纪行"}).count(),
      "editor lost during offline refresh");
    stage="sizes";
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await gallery.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1),"gallery "+width);
      check(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1),"picker "+width);
      check(await id("copyCoverSave").evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),"footer "+width);
    }
    stage="another tab changes the group";
    await page.evaluate(async()=>{
      const data=await copyGroups.read(owner);
      const group=data.groups.find(g=>g.name==="随身");
      await copyGroups.cover(owner,data.stamp,group.id,"icon");
      await followGroups();
    });
    check(!await sheet.isVisible() && !await title("随身"),"stale editor");
    await click(tile("随身"));await press("copyCoverUndo");await queue(0);
    check(await title("随身")==="潮声","second tab undo");
    stage="save and undo";
    await click(tile("随身"));await pick("山河纪行");
    await press("copyCoverSave");await queue(1);
    check(await title("随身")==="山河纪行" && (await tile("随身").textContent()).includes("待同步"),"local selection");
    await restart();await enter("随身");
    check(await $(".copyChoice[aria-pressed=true]").filter({hasText:"山河纪行"}).count(),"restart");
    await press("copyCoverUndo");await queue(0);
    check(await title("随身")==="潮声","undo");
    await click(tile("书房"));await mode("icon");await press("copyCoverSave");await queue(1);
    check(!await title("书房"),"icon");
    await click(tile("书房"));await mode("auto");await press("copyCoverSave");await queue(0);
    await click(tile("随身"));
    await id("copyCoverFind").fill("山河");
    check(await $(".copyChoice").count()===1,"search");
    await pick("山河纪行");await press("copyCoverSave");await press("copyGalleryClose");
    stage="use server";
    await race("林间手记");await press("visibilityDiscard");await queue(0);
    await press("copyBrowse");check(await title("随身")==="林间手记","discard");
    await press("copyGalleryClose");
    stage="keep device";
    await page.context().setOffline(true);
    await enter("随身");await pick("山河纪行");await press("copyCoverSave");await press("copyGalleryClose");
    await race("潮声");await press("visibilitySave");await queue(0);
    await press("copyBrowse");check(await title("随身")==="山河纪行","keep");
    await press("copyGalleryClose");
    stage="unknown selection";
    await page.context().setOffline(true);await enter("静读");
    check((await sheet.innerText()).includes("原指定文件") && !(await sheet.innerText()).includes("青鸟"),"private choice");
    await mode("auto");await press("copyCoverSave");
    await click(tile("旅途"));await mode("icon");await press("copyCoverSave");await queue(2);
    await press("copyGalleryClose");
    stage="lost response";
    let writes=0;
    await page.route("**/me/organizer/copies",async route=>{
      if(route.request().method()!=="PUT")return route.continue();
      const response=await route.fetch();
      if(response.ok())writes++;
      await route.abort();
    });
    await page.context().setOffline(false);
    await id("copyWarning").waitFor({timeout:15000});
    check(writes===1,"missing server commit");
    await press("sync");await queue(0);
    check(writes===1,"duplicate write");
    await press("copyBrowse");check(!await title("旅途") && await title("静读")==="林间手记","reconciled");
    await press("copyGalleryClose");
    await press("signOut");
    check(!await $(".copyChoice,.copyTile").count() && !(await sheet.textContent()).includes("潮声"),"sign-out");
    check(!errors.length,errors.join(","));
    return {editCoversOK:true};
  }catch(e){throw Error(stage+" "+e.message+" "+errors.join(","));}
}
