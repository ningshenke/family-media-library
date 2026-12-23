async page=>{
  page.setDefaultTimeout(12000);
  const $=s=>page.locator(s);
  const check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const press=async sel=>{await idle();await $(sel).click();await idle();};
  const action=async name=>$("#orgEdit").getByRole("button",{name,exact:true}).click();
  const choose=name=>$("#orgBatch").getByRole("button",{name,exact:true}).click();
  const input=$("#orgFields input");
  const errors=[],writes=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{
    if(r.method()==="PUT" && new URL(r.url()).pathname.endsWith("/me/organizer"))writes.push(r.postDataJSON().change);
  });
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await $("#enter").click();
  await $("#collection").waitFor();await press("#moreViews");await press("#openOrganizer");
  await press('[data-space="folder"]');
  await $(".orgFolder").filter({hasText:"周末"}).click();await idle();
  for(let i=0;i<2;i++)await $(".orgPick input").nth(i).check();
  await choose("加标签");
  await action("加入标签「私藏」");
  check((await $(".orgCaution").innerText()).includes("隐藏区"),"no warning");
  await action("取消加入标签「私藏」");
  check(await $(".orgCaution").isHidden() && await $("#orgSave").isDisabled(),"undo");
  await press("#orgCancel");
  check(!writes.length && await $(".orgPick input:checked").count()===2,"cancel changed selection");
  await choose("加入文件夹");
  await action("移出虚拟文件夹「周末」");
  await input.fill("行囊");await press(".orgNew");
  await action("标签");
  await input.fill("私");check(await $(".orgTarget").count()===1,"filter");
  await action("加入标签「私藏」");
  await input.fill("清单");await press(".orgNew");
  check(await $(".orgChoice").count()===4,"lost draft");
  for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    await page.waitForTimeout(100);
    check(await page.evaluate(()=>["orgEdit","orgFields","orgForm"].every(id=>{
      const e=document.getElementById(id);
      return e.scrollWidth<=e.clientWidth+1;
    })),"overflow "+width);
    await $("#orgSave").scrollIntoViewIfNeeded();
    const rect=await $("#orgSave").boundingBox();
    check(rect.y>=0 && rect.y+rect.height<=height+1,"save unreachable "+width);
  }
  await press("#orgSave");
  check(writes.length===1 && writes[0].op==="organize" && writes[0].groups.length===4 &&
    writes[0].files.length===2,"not one operation");
  check(await $("#orgEdit").isHidden() && (await $("#orgCount").innerText()).includes("107 项"),"wrong remaining count");
  await press('[data-space="hidden"]');
  check(await $(".orgCard").count()===2 && (await $("#orgGroup").innerText()).includes("私藏"),"visibility");
  await press("#orgSelect");await choose("加标签");
  await action("移出标签「私藏」");
  check((await $(".orgCaution").innerText()).includes("重新显示"),"no reveal warning");
  await page.evaluate(async()=>{
    const path="/me/organizer?page=0",{owner,revision}=await api(path);
    await api(path,"PUT",{owner,revision,change:{op:"layout",layout:"list"}});
  });
  await press("#orgSave");
  check(await $("#orgEdit").isVisible() && (await $("#orgError").innerText()).includes("刷新") &&
    await $(".orgChoice").count()===1,"stale edit did not preserve the draft");
  await press("#orgCancel");await press("#orgRefresh");
  check(await $(".orgCard").count()===2,"stale removal exposed hidden files");
  await press("#orgClose");
  check(!errors.length,errors.join(","));
  return {batchMembershipOK:true};
}
