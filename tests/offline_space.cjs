async page=>{
  const base=new URL(page.url()).origin,context=page.context();
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async id=>{await idle();await page.locator("#"+id).click();await idle();};
  const reads=[],errors=[];
  const check=(condition,message)=>{if(!condition)throw Error(message);};
  page.setDefaultTimeout(10000);
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.headers().range)reads.push([new URL(r.url()).pathname.split("/").pop(),r.headers().range]);});
  await page.locator("#name").fill("sample");await page.locator("#password").fill(FIXTURE_PASSWORD);
  await click("enter");await page.locator("#collection").waitFor();
  await page.goto(base+"/offline/");await idle();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  await click("catalog");await page.locator("#catalogBook").selectOption({label:"枫桥"});
  await click("download");
  await page.locator("#books .localBook").filter({hasText:"枫桥"}).first().waitFor();
  await click("catalog");await page.locator("#catalogBook").selectOption({label:"星野"});
  await click("download");
  await page.locator("#books .localBook").filter({hasText:"星野"}).first().waitFor();
  await page.evaluate(async()=>{
    const path="/me/organizer",data=await call(path);
    await call(path,"PUT",{owner,revision:data.revision,change:{op:"hideTag",group:data.groups[0].id,hidden:true}});
  });
  await click("mediaOpen");await click("mediaSync");
  await page.locator("#mediaStatus").filter({hasText:"已同步"}).waitFor();
  await click("mediaSearch button");
  const pick=title=>page.getByRole("checkbox",{name:new RegExp("^"+title)}).check();
  await pick("溪水");await pick("松林");await pick("风铃");
  const state=()=>page.evaluate(async()=>({
    hidden:(await copyGroups.read(owner)).items.filter(m=>m.hidden).length,
    tasks:Object.fromEntries((await mediaStore.rows("items",owner)).map(m=>[m.title,{
      id:m.id,bytes:m.bytes,size:m.size,failed:m.failed,gen:m.generation
    }])),
    msg:document.querySelector("#mediaStatus").textContent
  }));
  // Fail the metadata write *after* the part was added, inside its transaction.
  const refuse=async alsoReason=>page.evaluate(alsoReason=>{
    const put=IDBObjectStore.prototype.put;
    let once=true;
    IDBObjectStore.prototype.put=function(row,...rest){
      if(this.name==="items" && ((once && row.bytes===4194304) || (alsoReason && row.failed))){
        once=false;
        throw new DOMException("fixture: write refused","QuotaExceededError");
      }
      return put.call(this,row,...rest);
    };
  },alsoReason);
  const wait=(previous="")=>page.waitForFunction(previous=>{
    const msg=document.querySelector("#mediaStatus").textContent;
    return !offlineMedia.busy() && msg!==previous && /未完成|可断网播放|不足/.test(msg);
  },previous);
  // Even the initial queue insert can fail. Keep all three selections in
  // the picker without starting requests or claiming the queue was saved.
  await page.evaluate(()=>{
    const add=IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add=function(...args){
      if(this.name==="items"){
        IDBObjectStore.prototype.add=add;
        throw new DOMException("fixture: schedule","QuotaExceededError");
      }
      return add.apply(this,args);
    };
  });
  await click("mediaDownload");await wait();
  const refused=await state();
  check(!reads.length && !Object.keys(refused.tasks).length && refused.msg.includes("无法保存") &&
    await page.locator("#mediaMatches input:checked").count()===3,"lost selection after schedule failure");
  await refuse(false);await click("mediaDownload");await wait(refused.msg);
  const first=await state(),file=first.tasks["溪水"];
  check(file?.bytes===2097152 && file.failed && first.hidden===1,"first part was not retained "+JSON.stringify(first));
  check(reads.length===2 && reads.every(r=>r[0]===file.id) &&
    !first.tasks["松林"].bytes && !first.tasks["风铃"].bytes,"downloaded later files after quota "+JSON.stringify(reads));
  check(first.msg.includes("空间不足") && first.msg.includes("2 项"),first.msg);
  await page.setViewportSize({width:320,height:720});
  await click("mediaManageSpace");
  const space=page.locator("#spaceDialog");
  await space.waitFor();
  check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth && document.querySelector("#spaceDialog").scrollWidth<=innerWidth),"horizontal overflow");
  check(await space.locator("#spaceScope option[value=hidden]").count()===1 &&
    !await space.locator("#spaceList label:visible").filter({hasText:"枫桥"}).count(),"hidden book during quota failure");
  await click("spaceToggle");
  check(await space.locator("label:has(.partialLabel) input:checked").count()===0,"bulk selection included pending transfers");
  await click("spaceToggle");
  await space.locator("#spaceList label").filter({hasText:"星野"}).locator("input").check();
  await page.evaluate(()=>{
    const original=window.confirm;
    window.confirm=message=>{
      window.confirm=original;
      return message.includes("移除所选 1 项下载") && message.includes("服务器原件会保留");
    };
  });
  await click("spaceRemove");
  check(await page.locator("#media").isVisible() && !await space.isVisible(),"lost media view");
  await context.setOffline(true);
  await page.reload();await idle();await page.locator("#mediaOpen:enabled").waitFor();
  await page.locator("#copyScope").waitFor();
  check(!await page.locator("#books .localBook").filter({hasText:"枫桥"}).count(),"hidden book leaked");
  await page.locator("#copyScope").selectOption("hidden");await idle();
  await page.locator("#books .localBook").filter({hasText:"枫桥"}).first().waitFor();
  await page.locator("#copyScope").selectOption("");await idle();
  check(!await page.locator("#books .localBook").filter({hasText:"星野"}).count(),"local removal failed");
  const cold=await state();
  check(cold.tasks["溪水"].gen===file.gen && cold.tasks["溪水"].bytes===file.bytes && cold.hidden===1,"cold recovery");
  await context.setOffline(false);await click("mediaOpen");
  await refuse(true);await click("mediaResumeAll");await wait();
  const retry=await state();
  check(retry.msg.includes("空间不足") && !retry.msg.includes("fixture") && !retry.msg.includes("2 项未完成") &&
    reads.length===3 && reads[2][1].startsWith("bytes=2097152-"),"secondary error: "+retry.msg+" "+JSON.stringify(reads));
  await page.reload();await idle();await page.locator("#mediaOpen:enabled").waitFor();
  await click("mediaOpen");
  // Running out of room for a sidecar leaves a playable file. Keep the
  // rest of the queue pending and allow a separate guide update.
  await page.evaluate(()=>{
    const put=IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put=function(row,...rest){
      if(this.name==="parts" && row.guide){
        IDBObjectStore.prototype.put=put;
        throw new DOMException("fixture: guide","QuotaExceededError");
      }
      return put.call(this,row,...rest);
    };
  });
  await click("mediaResumeAll");
  await page.locator("#mediaStatus").filter({hasText:"播放资料需要重试"}).waitFor();
  const guide=await state(),saved=guide.tasks["溪水"];
  check(guide.msg.includes("空间不足") && saved.size===saved.bytes && !saved.failed &&
    !guide.tasks["松林"].bytes && !guide.tasks["风铃"].bytes,"failed guide discarded media or continued queue");
  await page.getByRole("button",{name:"管理下载 · 溪水"}).click();
  await page.getByRole("button",{name:"更新歌词与章节"}).click();
  await page.locator("#mediaStatus").filter({hasText:"已更新"}).waitFor();
  await click("mediaResumeAll");
  await page.locator("#mediaStatus").filter({hasText:"所选影音已下载"}).waitFor();
  const done=await state();
  check(done.hidden===1 && done.tasks["溪水"].gen===file.gen && Object.values(done.tasks).every(m=>m.size===m.bytes && !m.failed),"incomplete");
  check(reads[3][1].startsWith("bytes=2097152-") && reads.at(-2)[0]===done.tasks["松林"].id &&
    reads.at(-1)[0]===done.tasks["风铃"].id,"resume order");
  const song=page.locator("#mediaSaved li").filter({hasText:"溪水"});
  await song.locator(".filePlay").click();
  await page.waitForFunction(()=>document.querySelector("#mediaNow audio")?.currentTime>0);
  await click("mediaManageSpace");await space.waitFor();
  const bit=space.locator("#spaceList label").filter({hasText:"溪水"});
  check(await bit.locator("input").isDisabled(),"active audio selectable");
  await click("closeSpace");
  check(await page.evaluate(()=>!document.querySelector("#mediaNow audio")?.paused),"playback interrupted");
  check(!errors.length,errors.join(", "));
  return {spaceOK:true};
}