async page=>{
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async b=>{await idle();await b.click();await idle();};
  page.setDefaultTimeout(6000);
  const errors=[];page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("家人");await $("#password").fill(FIXTURE_PASSWORD);
  await click($("#enter"));await $(".nearIssues").waitFor();
  const panel=$("#homeIssues"),log=panel.locator(".issueLog"),preview=panel.locator(".previewIssue:visible");
  for(const [width,height] of [[320,568],[390,844],[844,390],[1280,800],[390,844]]){
    await page.setViewportSize({width,height});
    await page.waitForFunction(n=>document.querySelectorAll("#homeIssues .issuePageList button").length===n,width<=720?5:8);
    check(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1 &&
      [...el.querySelectorAll("button")].every(b=>!b.getClientRects().length ||
        (b.scrollWidth<=b.clientWidth+1 && b.offsetHeight>=40))),"overflow "+width);
    check(await preview.count()===(width<=720?2:0),"wrong preview length "+width);
    check(await panel.locator("[aria-current]").getAttribute("aria-label")==="第038话","rotation lost current");
  }
  const before=await preview.allInnerTexts();
  check(before[0].includes("第022话") && before[1].includes("第012话"),"not in recent order");
  check(!await log.locator(".logEntry").count(),"eagerly rendered full history");
  await click(log.locator("summary"));await log.locator(".logEntry").first().waitFor();
  check(await log.locator(".logEntry").count()===7 && !await preview.count(),"full history mismatch");
  await click(log.locator("summary"));
  await click(preview.first());
  await page.waitForFunction(()=>document.querySelector("#comicSurface img")?.naturalWidth>0 &&
    document.querySelector("#comicIssue").innerText.includes("第022话") &&
    document.querySelector("#position").innerText.startsWith("2 / "));
  await click($("#back"));await $(".nearIssues").waitFor();
  check(await panel.locator("[aria-current]").getAttribute("aria-label")==="第022话","wrong issue restored");
  check((await preview.first().innerText()).includes("第038话"),"previous primary lost");
  check(!errors.length,errors.join(", "));
  return "nearbyOK";
}
