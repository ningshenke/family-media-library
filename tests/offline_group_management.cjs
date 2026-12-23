async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const id=s=>page.locator("#"+s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  page.setDefaultTimeout(15000);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click(id(s));
  const pending=n=>page.waitForFunction(n=>copyVisibility.pending()===n,n);
  const cold=async()=>{await page.reload();await id("memberOpen").waitFor();await idle();};
  const offline=flag=>page.context().setOffline(flag);
  const snapshot=()=>page.evaluate(async()=>{
    const d=await copyGroups.read(owner);
    return {groups:Object.fromEntries([...copyGroups.view(d).labels].map(([i,g])=>[g.name,i])),
      hidden:d.items.filter(r=>r.hidden).map(r=>r.id).sort()};
  });
  const edit=async(kind,label)=>{
    await press("memberOpen");
    await click(id("memberTabs").locator('[data-kind="'+kind+'"]'));
    check(!(await id("memberGroup").innerText()).includes("手工合集"),"manual folder editable");
    await id("memberGroup").selectOption(label?{label}:"");
  };
  const manage=async(kind,label)=>{await edit(kind,label);await press("memberManage");};
  const rename=async name=>{await id("memberRename").fill(name);await press("memberApply");};
  const drop=async()=>{
    await press("memberRemove");
    check((await id("memberRemove").innerText())==="确认移除","confirmation missing");
    await press("memberRemove");
    await id("memberDialog").waitFor({state:"hidden"});
  };
  const put=changes=>page.evaluate(async changes=>{
    const p="/me/organizer/copies",d=await copyGroups.read(owner);
    await call(p,"PUT",{owner,revision:d.revision,changes});
  },changes);
  const resolve=async keep=>{
    await page.evaluate(()=>{
      const old=window.confirm;
      window.confirm=msg=>{window.confirm=old;return msg.includes("确认");};
    });
    await press(keep?"visibilitySave":"visibilityDiscard");
  };
  let stage="setup";
  try{
    await page.setViewportSize({width:390,height:844});
    await id("name").fill("sample");await id("password").fill(FIXTURE_PASSWORD);await press("enter");
    await id("collection").waitFor();await page.goto(base+"/offline/");
    await click(page.locator("#savedRun .fillReadingRun"));
    await click(page.locator("#groupDownload .batchMain"));
    await page.waitForFunction(()=>$("groupTask").hidden && $("savedRun").textContent.includes("本机可读 5 本"));
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    const {groups}=await snapshot();
    const ids=await page.evaluate(async()=>(await call("/me/organizer/reading")).list.items.map(row=>row[0]));
    await put([{tag:groups["小品"],hidden:true},{tag:groups["额外隐藏"],hidden:true},
      {file:{kind:"books",id:ids[0]},hidden:true}]);
    await press("sync");
    check((await snapshot()).hidden.length===3,"initial hiding");
    stage="offline manage";
    await offline(true);await cold();
    await manage("folder","周末");
    for(const [width,height] of [[320,568],[844,390],[1280,780],[360,740]]){
      await page.setViewportSize({width,height});
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>r(true))));
      check(await id("memberDialog").evaluate(d=>d.scrollWidth<=d.clientWidth+1 &&
        d.querySelector("#memberApply").getBoundingClientRect().bottom<=innerHeight),"clipped editor "+width);
    }
    await rename("随身读");check((await id("memberError").innerText()).includes("同名"),"duplicate accepted");
    await rename("路上");await pending(1);
    await manage("tag","小品 · 已隐藏");
    check((await id("memberEffect").innerText()).includes("恢复显示"),"no visibility warning");
    await drop();await pending(2);await cold();
    const projected=await snapshot();
    check(projected.groups["路上"]===groups["周末"] && !projected.groups["小品"],"lost projection");
    check(projected.hidden.join()===ids.slice(0,2).sort().join(),"independent hide lost");
    check(await id("books").getByText("小记3",{exact:true}).count()>0,"book not restored");
    await edit("tag","小品 · 待移除");await press("memberSave");await pending(1);
    check((await snapshot()).hidden.length===3,"undo failed");
    stage="local only";
    await edit("tag",null);await id("memberName").fill("草稿");
    await id("memberRows").locator("input").first().check();await press("memberSave");
    await manage("tag","草稿");await rename("临时标签");await pending(3);
    await manage("tag","临时标签");await drop();await pending(1);
    stage="reply lost";
    await manage("tag","小品 · 已隐藏");await drop();await pending(2);
    let writes=0;
    await page.route("**/organizer/copies",async r=>{
      if(r.request().method()==="PUT" && ++writes===1){await r.fetch();return r.abort();}
      return r.continue();
    });
    const aborted=page.waitForEvent("requestfailed",{predicate:r=>r.method()==="PUT" && r.url().endsWith("/organizer/copies")});
    await offline(false);await aborted;await page.reload();await id("memberOpen").waitFor();
    await pending(0);await idle();
    check(writes===1 && (await snapshot()).groups["路上"]===groups["周末"],"replayed write");
    stage="stale delete and rename collision";
    await put([{rename:groups["随身读"],name:"新名"},{rename:groups["空分组"],name:"请保留"}]);
    await offline(true);
    await manage("folder","空分组");await drop();
    await manage("folder","路上");await rename("新名");await pending(2);
    await offline(false);await page.waitForFunction(()=>$("visibilityOpen").textContent==="核对分组设置");
    await press("visibilityOpen");
    const review=await id("visibilityRows").innerText();
    check(review.includes("已暂停移除") && review.includes("请保留") && review.includes("同名"),"stale deletion review");
    check(await id("visibilitySave").isDisabled(),"collision is not blocking");
    await page.locator("#visibilityRows .retryName").fill("另选");await resolve(true);await pending(0);
    const corrected=(await snapshot()).groups;
    check(corrected["请保留"]===groups["空分组"] && corrected["另选"]===groups["周末"],"stale removal replayed");
    stage="empty folder";
    await offline(true);await manage("folder","请保留");await drop();await cold();await pending(1);
    await offline(false);await pending(0);
    check(!(await snapshot()).groups["请保留"],"empty folder not removed");
    check(!errors.length,errors.join(";"));
    return "managedGroupsPass";
  }catch(e){
    const info=await page.evaluate(()=>["message","visibilityStatus","memberError","memberSummary","memberGroup","visibilityRows"]
      .map(k=>document.getElementById(k)?.textContent?.slice(0,100)));
    throw Error(stage+" "+JSON.stringify(info)+" "+errors.join(";")+" "+e.message);
  }
}
