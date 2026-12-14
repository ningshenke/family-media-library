async page=>{
  page.setDefaultTimeout(8500);
  const el=id=>page.locator("#"+id),home=el("homeIssues");
  const hint=el("homeCopyHint"),batch=home.locator(".homeBatch"),manual=home.locator(".homeDownload");
  const ready=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const check=(ok,text)=>{if(!ok)throw Error(text);};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const login=async name=>{
    await el("name").fill(name);await el("password").fill(FIXTURE_PASSWORD);
    await el("enter").click();await home.waitFor();await ready();
  };
  await page.setViewportSize({width:390,height:844});
  await login("馆员");
  const plans=await page.evaluate(()=>{
    const probe=rows=>comicLocalWindow(rows.map(([number,id,complete=false])=>({
      number,id,complete,available:true
    })),"a").ahead.map(c=>c.id).join();
    return [
      probe([[null,"cover"],[38,"a"],[40,"b"]]),
      probe([[38,"a",true],[39,"b"],[39,"c"]]),
      probe([[38,"a",true],[39,"b"],[40,"c"],[41,"b"]]),
      probe([[38,"a",true],[39,"b"],[40,"c",true],[41,"d"]]),
      probe([[38,"a",true],[39,"b",true]]),
    ];
  });
  check(JSON.stringify(plans)===JSON.stringify(["a","","","b",""]),"unsafe interval "+JSON.stringify(plans));
  const loaded=()=>page.waitForFunction(()=>{
    const line=document.getElementById("homeCopyHint");
    return line && !line.textContent.includes("正在查看");
  });
  const dialog=el("seriesDialog"),count=dialog.locator("[role=status]");
  const shelf=async()=>{
    await page.goto(new URL("/",page.url()).href);
    await loaded();await ready();
  };
  const range=name=>dialog.getByRole("button",{name,exact:true});
  const chosen=()=>dialog.locator('.seriesTiles button[aria-pressed=true]').allTextContents();
  const selected=async list=>check((await chosen()).join()===list.map(n=>"第0"+n+"话").join(),"wrong selection "+await chosen());
  const download=async()=>{
    await range("下载所选").click();
    await page.waitForFunction(()=>document.getElementById("seriesTask").hidden &&
      document.getElementById("message").textContent.includes("漫画已下载"),null,{timeout:35000});
  };
  const badges=()=>home.locator(".issuePageList .copyBadge").count();
  const input=home.getByRole("textbox",{name:"指定话号"});
  await loaded();
  for(const [width,height] of [[320,568],[390,844],[844,390],[960,740],[1366,870]]){
    await page.setViewportSize({width,height});await page.waitForTimeout(140);
    check(await input.isVisible() && await manual.isVisible() && await batch.isVisible(),"hidden at "+width);
    check(await home.evaluate(panel=>{
      const rect=panel.getBoundingClientRect();
      return document.documentElement.scrollWidth<=innerWidth && [...panel.querySelectorAll(".homeJump,.homeJump button,.homeDownload,.homeBatch")].every(el=>{
        const r=el.getBoundingClientRect();
        return r.left>=rect.left-1 && r.right<=rect.right+1 && r.height>=40 && el.scrollWidth<=el.clientWidth+1;
      });
    }),"overflow "+width);
  }
  await page.setViewportSize({width:390,height:844});
  check(await batch.innerText()==="预选 46–50 话" && !await badges(),"first range");
  await input.fill("错");await input.press("Enter");
  check(await input.evaluate(n=>!n.validity.valid),"accepted invalid input");
  await input.fill("");await input.blur();
  const link=await batch.getAttribute("value");
  await batch.click();await dialog.waitFor();await ready();
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
  check((await count.innerText()).startsWith("已选 5 项 · 第 46–50 话"),"missing cross-range summary");
  await selected([46,47,48]);
  await range("49–72").click();await selected([49,50]);
  await dialog.locator(".seriesTiles button").filter({hasText:"第049话"}).click();
  await selected([50]);
  await download();
  await shelf();
  check((await hint.innerText()).includes("第 46–48 话已下载") && await badges()===3,"frontier after skip");
  check(await batch.innerText()==="预选 49 话","did not stop at existing complete copy");
  await page.goto(new URL(link,page.url()).href);await dialog.waitFor();
  check((await count.innerText()).startsWith("已选 0 项") && await range("下载所选").isDisabled() &&
    (await dialog.innerText()).includes("请重新选择"),"stale link changed selection");
  await shelf();
  await batch.click();await dialog.waitFor();
  await selected([49]);await download();
  await shelf();
  check((await hint.innerText()).includes("第 46–50 话已下载") && await batch.innerText()==="预选 51–55 话","gap not filled");
  await page.locator(".issueSettings").click();await page.locator(".issueArtToggle").click();
  check(await badges()===3 && await home.locator(".issuePageList.illustrated").count()===0,"numeric badges");
  await home.locator(".issueToggle").click();await ready();
  check(!await input.isVisible() && await home.locator(".jumpToIssue").isVisible() && await batch.isVisible(),"folded shortcuts");
  await el("logout").evaluate(b=>b.click());await el("enter").waitFor();await ready();
  check(!await home.locator(".homeCopies,.homeJump,.copyBadge").count(),"private nodes after logout");
  await login("新成员");await loaded();
  check(!await badges() && await batch.innerText()==="预选 46–50 话" && !(await hint.innerText()).includes("已下载"),
    "another member inherited local copies");
  check(link!==await batch.getAttribute("value"),"shared selection key");
  await page.goto(new URL(link,page.url()).href);await dialog.waitFor();
  check((await count.innerText()).startsWith("已选 0 项") && await range("下载所选").isDisabled(),"accepted another member's suggestion");
  await shelf();
  await input.fill("第１３６话");await home.locator(".homeJump button").click();
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0);
  await el("back").click();await home.waitFor();await ready();await loaded();
  check(await batch.innerText()==="预选 136 话","last issue wrapped");
  check(!errors.length,errors.join("; "));
  return {copiesOK:true};
}
