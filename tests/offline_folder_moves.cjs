async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const $=s=>page.locator(s),id=s=>$("#"+s);
  const check=(v,msg)=>{if(!v)throw Error(msg);};
  page.setDefaultTimeout(13000);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click(id(s));
  const pending=n=>page.waitForFunction(n=>copyVisibility.pending()===n,n);
  const cold=async()=>{await page.reload();await id("memberOpen").waitFor();await idle();};
  const offline=flag=>page.context().setOffline(flag);
  const rows=id("transferRows");
  const open=async(label="随身")=>{
    await press("memberOpen");
    await click($('#memberTabs [data-kind="folder"]'));
    await id("memberGroup").selectOption({label});
    await press("memberMove");
  };
  const count=async (source,to,expected,received)=>{
    const result=await page.evaluate(async ([source,to])=>{
      const d=await copyGroups.read(owner),key=name=>d.groups.find(g=>g.name===name)?.id;
      return [source,to,"收藏"].map(n=>d.items.filter(f=>f.groups.includes(key(n))).length)
        .concat(d.items.filter(f=>f.hidden).length);
    },[source,to]);
    check(result.join()===[expected,received,5,1].join(),"memberships "+result);
  };
  async function layout(){
    for(const [width,height] of [[320,568],[844,390],[1280,800],[360,740]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r(true))));
      check(await id("memberDialog").evaluate(d=>d.scrollWidth<=d.clientWidth+1),"overflow "+width);
      await id("transferSave").scrollIntoViewIfNeeded();
      check(await id("transferSave").evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
      }),"unreachable button "+width);
    }
  }
  const mark=async word=>rows.locator("label").filter({hasText:word}).locator("input").check();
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
    const original=await page.evaluate(async()=>{
      const s=await call("/me/organizer"),ids=Object.fromEntries(s.groups.map(g=>[g.name,g.id]));
      await call("/me/organizer","PUT",{owner,revision:s.revision,change:{op:"hideTag",group:ids["出游"],hidden:true}});
      return ids;
    });
    await press("sync");
    await count("随身","夜航",5,1);
    const other=await page.request.post(base+"/api/v1/auth/login",{data:{name:"sample",password:FIXTURE_PASSWORD}});
    const headers={Authorization:"Bearer "+(await other.json()).token};
    async function remote(change){
      const url=base+"/api/v1/me/organizer";
      const {owner,revision}=await (await page.request.get(url,{headers})).json();
      const response=await page.request.put(url,{headers,data:{owner,revision,change}});
      check(response.ok(),"remote "+response.status());
    }
    stage="selection";
    await offline(true);await cold();await open();
    check(await rows.locator("input").count()===4 && !(await rows.innerText()).includes("潮声"),"hidden leak");
    await id("transferFind").fill("林间");await press("transferAll");
    await id("transferFind").fill("");
    await id("transferScope").selectOption("hidden");await mark("潮声");
    await id("transferScope").selectOption("chosen");
    check(await rows.locator("input:checked").count()===2,"selection lost");
    await layout();await press("transferSave");
    const into=id("transferInto");
    check(!(await into.innerText()).includes("手工合集") && !(await into.innerText()).includes("随身"),"invalid destination");
    await into.selectOption({label:"夜航"});
    const preview=await id("transferPreview").innerText();
    check(preview.includes("已有 1 项") && preview.includes("1 项仍隐藏"),"preview "+preview);
    await layout();await press("transferBack");
    await id("transferScope").selectOption("visible");await press("transferAll");await press("transferSave");
    check((await id("transferSave").innerText()).includes("5 项"),"hidden selection lost");
    await press("transferSave");await pending(1);await cold();await count("随身","夜航",0,5);
    stage="undo";
    await open();
    await click($("#transferPending button"));
    await pending(0);await count("随身","夜航",5,1);
    stage="replace folder on another client";
    await open();await mark("林间手记");await press("transferSave");
    await into.selectOption({label:"空文件夹"});await press("transferSave");await pending(1);
    await remote({op:"remove",group:original["空文件夹"]});
    await remote({op:"create",category:"folder",name:"空文件夹"});
    const conflict=async()=>{
      await offline(false);
      await page.waitForFunction(()=>$("visibilityOpen").textContent==="核对分组设置");
      await press("visibilityOpen");
      await page.evaluate(()=>{window.confirm=()=>true;});
    };
    await conflict();
    check(await id("visibilitySave").isDisabled() && (await id("visibilityRows").innerText()).includes("整批移动暂停"),"stale transfer");
    await press("visibilityDiscard");await pending(0);await count("随身","空文件夹",5,0);
    stage="lost response";
    await offline(true);await open();
    await press("transferAll");await id("transferScope").selectOption("hidden");await press("transferAll");
    await press("transferSave");await into.selectOption({label:"夜航"});await press("transferSave");
    await pending(1);
    let writes=0;
    await page.route("**/organizer/copies",async r=>{
      if(r.request().method()==="PUT" && ++writes===1){await r.fetch();return r.abort();}
      return r.continue();
    });
    const aborted=page.waitForEvent("requestfailed",{predicate:r=>r.method()==="PUT" && r.url().endsWith("/organizer/copies")});
    await offline(false);await aborted;await cold();await pending(0);
    check(writes===1,"replayed transfer");await count("随身","夜航",0,5);
    stage="new destination and rename collision";
    await offline(true);await open("夜航");await mark("影视");await press("transferSave");
    await into.selectOption("");await id("transferNew").fill("收藏");
    check(await id("transferSave").isDisabled(),"accepted duplicate name");
    await id("transferNew").fill("散步");await press("transferSave");await pending(1);
    await cold();await count("夜航","散步",4,1);
    await remote({op:"create",category:"folder",name:"散步"});
    await conflict();
    await $("#visibilityRows .retryName").fill("归途");
    await press("visibilitySave");await pending(0);await idle();
    await count("夜航","归途",4,1);await count("归途","散步",1,0);
    check(writes===2,"unexpected write count "+writes);
    check(!errors.length,errors.join(" "));
    return "folderMovesOK";
  }catch(e){throw Error(stage+" "+e.message+" "+errors.join(" "));}
}
