async page=>{
  const base=new URL(page.url()).origin,errors=[];
  page.setDefaultTimeout(9000);
  page.on("pageerror",e=>errors.push(e.message));
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const dialog=$("#seriesDialog");
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s)),offline=flag=>page.context().setOffline(flag);
  const button=name=>dialog.getByRole("button",{name,exact:true});
  const tap=name=>click(button(name));
  const label=()=>$(".batchCount").innerText();
  const note=$(".batchDraft span");
  const tile=n=>dialog.locator('.seriesTiles [data-number="'+n+'"]');
  const option=n=>dialog.getByRole("combobox",{name:"第 "+n+" 话的版本"});
  const resume=scope=>press('#books .resumeIssueBatch[data-scope="'+scope+'"]');
  const shelf=async()=>{await page.reload();await $("#books .seriesCard").waitFor();await idle();};
  const sign=async name=>{
    await page.goto(base+"/");await $("#name").fill(name);await $("#password").fill(FIXTURE_PASSWORD);
    await press("#enter");await $("#collection").waitFor();await idle();
  };
  const done=()=>page.waitForFunction(()=>$("seriesTask").hidden && $("message").textContent.includes("漫画已下载"),
    null,{timeout:32000});
  const stored=()=>page.evaluate(async()=>[...(await seriesQueue.selections(owner)).values()].map(d=>({
    rows:d.rows.map(x=>x[0]),scope:d.owner[3],stamp:d.stamp
  })));
  const checkFit=async label=>{
    check(await dialog.evaluate(d=>{
      const foot=d.querySelector(".batchFooter");
      return d.scrollWidth<=d.clientWidth+1 && d.scrollHeight<=d.clientHeight+1 &&
        d.querySelector(".seriesTiles,.batchPage").clientHeight>=44 &&
        foot.getBoundingClientRect().bottom<=innerHeight+1 && foot.scrollWidth<=foot.clientWidth+1;
    }),"overflow "+label);
  };
  let stage="setup";
  try{
    await page.setViewportSize({width:390,height:844});
    await sign("sample");
    const chapters=await page.evaluate(async()=>(await api("/comic-series?offline=1"))[0].chapters);
    const id=(n,format)=>chapters.find(c=>c.number===n && (!format || c.format===format)).book;
    const pick=n=>dialog.locator('[data-id="'+id(n)+'"]');
    await page.goto(base+"/offline/?series=1&book="+id(1));await pick(1).waitFor();
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await click(pick(1));await tap("25–48");await click(pick(30));await tap("下载所选");
    await done();await idle();
    stage="first scope";
    await offline(true);await shelf();
    await press("#books .localDirectoryOpen");await press('.directoryFilters [data-state="missing"]');
    await tap("批量补下载");await click(tile(5));await tap("返回选话");
    await tap("漏读 26 话");await tap("批量补下载");
    check(await label()==="已选 0 / 25","scope leaked");
    for(const n of [3,4,6,8])await click(tile(n));
    await tap("25–29");await click(tile(29));
    check((await note.innerText()).includes("30 天"),"persistence label");
    await shelf();
    check((await stored()).length===2,"did not persist both scopes");
    await resume("missed");
    check(await label()==="已选 5 / 25" && await tile(29).getAttribute("aria-pressed")==="true","anchor");
    await tap("3–24");
    stage="sizes";
    for(const [width,height] of [[320,568],[844,390],[1180,760],[390,844]]){
      await page.setViewportSize({width,height});
      await checkFit("groups "+width);
    }
    stage="choices";
    await offline(false);await tap("核对所选");
    await option(3).selectOption(id(3,"comic-dir"));await option(6).selectOption("skip");
    await page.waitForFunction(()=>document.querySelector(".batchDraft span").textContent.includes("已存"));
    await shelf();await resume("missed");await tap("核对所选");
    check(await option(3).inputValue()===id(3,"comic-dir") && await option(6).inputValue()==="skip","choice lost");
    for(const [width,height] of [[320,568],[844,390],[390,844]]){
      await page.setViewportSize({width,height});await checkFit("review "+width);
    }
    stage="stale second window";
    const peer=await page.context().newPage();
    peer.setDefaultTimeout(10000);
    await peer.goto(base+"/offline/");
    await peer.locator('#books .resumeIssueBatch[data-scope="missed"]').click();
    await peer.locator(".batchRange").waitFor();
    await peer.locator('.seriesTiles [data-number="9"]').click();
    await peer.locator(".batchDraft span").filter({hasText:"已存"}).waitFor();
    await tap("确认下载");
    check((await $(".batchFeedback").innerText()).includes("其他窗口"),"stale queue created");
    await tap("清空选择");
    check((await note.innerText()).includes("其他窗口") && (await stored()).some(s=>s.rows.includes(9)),"stale clear");
    await peer.close();await tap("关闭");
    stage="account boundary";
    await press("#signOut");await sign("second");await page.goto(base+"/offline/");
    await page.waitForFunction(()=>!!owner);await idle();
    check(!(await stored()).length && !await $(".resumeIssueBatch").count(),"other account saw draft");
    await press("#signOut");await sign("sample");
    await page.evaluate(async id=>{
      const url="/me/organizer?space=all&page=0&order=series";
      const {owner,revision}=await api(url);
      await api(url,"PUT",{owner,revision,change:{op:"hide",hidden:true,files:[{id,kind:"books"}]}});
    },id(8));
    await page.goto(base+"/offline/");await $("#books .localMissed").waitFor();await idle();
    await resume("missed");
    const verify=await $(".batchFeedback").innerText();
    check(verify.includes("略过") && await label()==="已选 5 / 24","hidden candidate "+verify+" "+await label());
    check(!await tile(8).count() && await tile(9).getAttribute("aria-pressed")==="true","changed draft");
    await tap("核对所选");
    check(await option(3).inputValue()===id(3,"comic-dir") && await option(6).inputValue()==="skip","choices after change");
    stage="rollback";
    await page.evaluate(()=>{
      const put=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(v,...args){
        if(this.name==="plans" && typeof v.owner==="string"){
          IDBObjectStore.prototype.put=put;
          throw Error("queue fixture failure");
        }
        return put.call(this,v,...args);
      };
    });
    await tap("确认下载");
    check((await $(".batchFeedback").innerText()).includes("queue fixture failure") &&
      (await stored()).length===2 && await page.evaluate(async()=>!(await seriesQueue.current(owner))),"lost on failure");
    stage="submit";
    await tap("确认下载");await done();await idle();
    await offline(true);await shelf();
    const copies=await page.evaluate(async()=>(await list("books",owner)).map(b=>b.id).sort());
    check(JSON.stringify(copies)===JSON.stringify([id(1),id(3,"comic-dir"),id(4),id(9),id(29),id(30)].sort()),"wrong downloads");
    const remaining=await stored();
    check(remaining.length===1 && remaining[0].scope==="missing","other draft lost");
    await resume("missing");await tap("清空选择");await shelf();
    check(!(await stored()).length && !await $(".resumeIssueBatch:visible").count(),"clear not durable");
    stage="expiry";
    await press("#books .localDirectoryOpen");await press('.directoryFilters [data-state="missing"]');
    await tap("批量补下载");
    await page.evaluate(()=>{const now=Date.now();Date.now=()=>now-31*86400000;});
    await click(tile(5));await shelf();
    check(!(await stored()).length && !await $(".resumeIssueBatch:visible").count(),"expired choice");
    check(!errors.length,errors.join(","));
    return "draftsOK";
  }catch(e){throw Error(stage+": "+e.message+" "+errors.join(" ")+" "+(await dialog.innerText().catch(()=>"")).slice(-260));}
}
