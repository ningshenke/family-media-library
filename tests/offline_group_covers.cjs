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
  const toggle=async (mode,label)=>{
    await press("visibilityOpen");await click($('#visibilityTabs [data-mode="'+mode+'"]'));
    await $("#visibilityRows label").filter({hasText:label}).first().locator("input").check();
    await page.evaluate(()=>{
      const prev=window.confirm;
      window.confirm=q=>{window.confirm=prev;return q.includes("未下载的文件");};
    });
    await press("visibilitySave");await id("visibilityDialog").waitFor({state:"hidden"});
  };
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
    stage="cold offline";
    await page.context().setOffline(true);await restart();
    await press("copyBrowse");
    check(await $(".copyTile").count()===8 && !(await gallery.textContent()).includes("未下载分组"),"inventory");
    check(await title("随身")==="潮声" && await title("剧场")==="山河纪行","selected members");
    check(await title("慢读")==="林间手记" && !(await gallery.textContent()).includes("青鸟"),"local fallback");
    check(!await title("留白") && !await face("留白").locator("img").count(),"icon");
    for(const label of ["随身","书房","剧场","收听"]){
      await tile(label).scrollIntoViewIfNeeded();
      const source=await art(label);
      check(source.startsWith(label==="书房"?"blob:":"data:image/jpeg"),"offline artwork "+label);
    }
    await id("copyTiles").evaluate(el=>{el.scrollTop=0;});
    stage="sizes";
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await gallery.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.scrollHeight<=el.clientHeight+1),
        "overflow "+width);
      check(await $(".copyTile").evaluateAll(cards=>cards.every(card=>{
        const box=card.getBoundingClientRect(),label=card.querySelector("small").getBoundingClientRect();
        return label.bottom<=box.bottom && label.right<=box.right &&
          card.querySelector(".copyFace").getBoundingClientRect().top>=box.top;
      })),"cropped cover or label "+width);
      check(await id("copyShowAll").evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),"footer "+width);
    }
    await click($('#copyCategories [data-kind="tag"]'));
    check(await $(".copyTile").count()===3,"tags");
    await click($('#copyCategories [data-kind="folder"]'));
    await id("copyFind").fill("剧");
    check(await $(".copyTile").count()===1,"search");
    await click(tile("剧场"));
    check(await id("copyScope").evaluate(el=>el.selectedOptions[0].text.startsWith("剧场")),"scope");
    const visible=()=>$("#books > .localBook:visible").allTextContents();
    const films=(await visible()).join("");
    check(films.includes("山河纪行") && !films.includes("潮声"),"scope filtering");
    await press("copyBrowse");await press("copyShowAll");
    stage="hide and restore";
    await toggle("tags","私藏");
    await restart();await press("copyBrowse");
    check(!await tile("私藏").count() && !/潮声|山河纪行/.test(await gallery.textContent()),"hidden leaks");
    check(await title("剧场")==="林间手记","replacement");
    await press("copyGalleryClose");
    await toggle("restore","私藏");
    await press("copyBrowse");check(await title("随身")==="潮声","restored choice");
    await press("copyGalleryClose");
    stage="move a cover while offline";
    const openMove=async()=>{
      await press("memberOpen");await click($('#memberTabs [data-kind="folder"]'));
      await id("memberGroup").selectOption({label:"剧场"});await press("memberMove");
    };
    await openMove();
    await $("#transferRows label").filter({hasText:"山河纪行"}).locator("input").check();
    await press("transferSave");
    await id("transferInto").selectOption({label:"轻装"});await press("transferSave");
    await restart();await press("copyBrowse");
    check(await title("剧场")==="林间手记","moved cover still on source");
    await press("copyGalleryClose");await openMove();
    await click($("#transferPending button"));
    await press("copyBrowse");
    check(await title("剧场")==="山河纪行","undo did not restore cover");
    await press("copyGalleryClose");
    stage="remove copy";
    await press("manageSpace");
    await $("#spaceList label").filter({hasText:"潮声"}).first().locator("input").check();
    await page.evaluate(()=>{const old=window.confirm;window.confirm=s=>{window.confirm=old;return s.includes("移除所选 1 项下载");};});
    await press("spaceRemove");
    await restart();await press("copyBrowse");
    check(!(await gallery.textContent()).includes("潮声") && await title("轻装")==="林间手记","removed copy");
    await press("copyGalleryClose");
    stage="sync and sign out";
    await page.context().setOffline(false);await press("sync");
    stage="change on another client";
    const remote=await page.request.post(base+"/api/v1/auth/login",{data:{name:"sample",password:FIXTURE_PASSWORD}});
    const headers={Authorization:"Bearer "+(await remote.json()).token},url=base+"/api/v1/me/organizer";
    const setCover=async (mode,title)=>{
      const data=await (await page.request.get(url,{headers})).json();
      const group=data.groups.find(g=>g.name==="书房").id;
      const file=title?{kind:"books",id:data.files.find(f=>f.title===title).id}:undefined;
      const response=await page.request.put(url,{headers,data:{owner:data.owner,revision:data.revision,
        change:{op:"groupCover",group,mode,file}}});
      check(response.ok(),"remote cover");
      await press("sync");await press("copyBrowse");
      check(await face("书房").textContent()===(title || ""),"sync "+mode);
      await press("copyGalleryClose");
    };
    await setCover("pick","林间手记");await setCover("icon");
    await setCover("pick","远行");
    stage="sign out";
    await press("signOut");
    check(!await $(".copyTile").count() && await id("copyBrowse").isHidden(),"sign-out");
    await page.goto(base+"/");
    await id("name").fill("second");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await id("collection").waitFor();await page.goto(base+"/offline/");await idle();
    check(await id("copyBrowse").isHidden() && !await $(".copyTile").count(),"second account");
    check(!errors.length,errors.join(","));
    return {offlineCoversOK:true};
  }catch(e){throw Error(stage+" "+e.message+" "+errors.join(","));}
}
