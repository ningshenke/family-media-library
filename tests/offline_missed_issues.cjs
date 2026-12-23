async page=>{
  const base=new URL(page.url()).origin,errors=[];
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  page.setDefaultTimeout(8500);
  page.on("pageerror",e=>errors.push(e.message));
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async l=>{await idle();await l.click();await idle();};
  const press=s=>click($(s));
  const offline=flag=>page.context().setOffline(flag);
  const dialog=$("#seriesDialog"),directory=".localDirectory .seriesTiles ";
  const tile=n=>$(directory+'[data-number="'+n+'"]');
  const hint=$(".directoryFind [role=status]");
  const button=name=>dialog.getByRole("button",{name,exact:true});
  const download=async()=>{
    await click(button("下载所选"));
    await page.waitForFunction(()=>$("seriesTask").hidden && $("message").textContent.includes("漫画已下载"),null,{timeout:30000});
    await idle();
  };
  const shelf=async()=>{
    await page.reload();
    await $("#books .localDirectoryOpen").waitFor();
    await idle();
  };
  const checkFit=async label=>{
    check(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth && d.scrollHeight<=d.clientHeight+1 &&
      d.querySelector(".seriesTiles").clientHeight>=44 &&
      d.querySelector(".directoryFind").getBoundingClientRect().bottom<=innerHeight+1),
      "directory overflow "+label);
  };
  let stage="setup";
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    await $("#collection").waitFor();
    const entries=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters);
    const id=n=>entries.find(c=>c.number===n).book;
    const pick=n=>dialog.locator('[data-id="'+id(n)+'"]');
    await page.goto(base+"/offline/?series=1&book="+id(1));
    await pick(1).waitFor();
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await click(pick(1));await click(pick(7));
    await download();
    stage="cold offline";
    await offline(true);await shelf();
    const summary=$("#books .localMissed");
    check(await summary.textContent()==="漏读 3 话","unexpected gaps");
    await click(summary);
    check(await button("漏读 3 话").getAttribute("aria-pressed")==="true","shortcut");
    const numbers=()=>$(directory+"button").evaluateAll(list=>list.map(x=>+x.dataset.number).join(","));
    check(await numbers()==="1,3,6","reading marks / duplicate / cover");
    check((await tile(1).textContent()).includes("已下载") && await tile(3).getAttribute("data-remote")==="","local / remote");
    stage="sizes";
    for(const [width,height] of [[320,568],[844,390],[1180,760],[390,844]]){
      await page.setViewportSize({width,height});
      await checkFit("groups "+width);
    }
    await click(tile(6));
    check((await hint.innerText()).includes("联网"),"offline repair");
    await click(button("未下载 7 话"));
    check(await numbers()==="3,4,5,6,8,9,11","nonexistent, duplicate or hidden entry");
    check((await tile(5).innerText()).includes("已读") && (await tile(4).innerText()).includes("在读"),"marks");
    await click(button("本机 2 话"));
    check(await numbers()==="1,7","remote entered local list");
    const input=$(".directoryFind input");
    await input.fill("10");await input.press("Enter");
    check((await hint.innerText()).includes("本机没有"),"invented issue");
    await input.fill("6");await input.press("Enter");
    await $(directory+'[data-number="6"]:focus').waitFor();
    stage="duplicates";
    await offline(false);
    await page.goto(base+"/offline/");await $("#books .localMissed").waitFor();
    await click(summary);await click(tile(3));
    check(await button("下载所选").isDisabled() && (await dialog.innerText()).includes("有多份"),"picked ambiguous copy");
    const formats=await dialog.locator(".seriesTiles button").filter({hasText:"第003话"}).allTextContents();
    check(formats.some(s=>s.includes("PDF · 2 页")) && formats.some(s=>s.includes("图片 · 3 页")),"copy details");
    await click(button("关闭"));
    stage="stale catalog";
    const intercept="**/comic-series?offline=1";
    await page.route(intercept,async route=>{
      const response=await route.fetch(),json=await response.json();
      json[0].chapters.find(c=>c.number===6).book="0".repeat(64);
      await route.fulfill({response,json});
    });
    await click(summary);await click(tile(6));
    check((await hint.innerText()).includes("请先同步"),"accepted changed file");
    await page.unroute(intercept);
    stage="fill exact copy";
    await click(tile(6));
    const verify=await dialog.locator('.seriesTiles [aria-pressed=true]').evaluateAll(a=>a.map(b=>b.dataset.id));
    check(verify.length===1 && verify[0]===id(6),"incorrect suggestion "+JSON.stringify(verify)+" "+(await dialog.innerText()).slice(-190));
    await download();
    await offline(true);await shelf();
    check(await summary.textContent()==="漏读 3 话","download counted as reading");
    await click(summary);
    check((await tile(6).innerText()).includes("已下载"),"not local after restart");
    await click(tile(6));await $("#comicSurface img").waitFor();
    await press("#next");await press("#back");
    await shelf();
    check(await summary.textContent()==="漏读 2 话","unsent position ignored");
    await click(summary);
    check(await numbers()==="1,3","wrong remaining gaps");
    check(!errors.length,errors.join(","));
    return "missedOK";
  }catch(e){throw Error(stage+": "+e.message+" "+errors.join(" ")+" "+(await $("#message").innerText().catch(()=>"")));}
}
