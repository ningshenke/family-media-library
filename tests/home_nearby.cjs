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
    const wide=await panel.evaluate(el=>el.clientWidth>=700);
    check(await preview.count()===(wide?4:2),"wrong preview length "+width);
    check(await preview.evaluateAll(buttons=>buttons.every(b=>{
      const r=b.getBoundingClientRect(),meter=b.querySelector("progress");
      return r.width>120 && meter?.value>0 && meter.value<1 && r.top===buttons[0].getBoundingClientRect().top;
    })),"clipped history meter or line break "+width);
    check(await panel.locator("[aria-current]").getAttribute("aria-label")==="第038话","rotation lost current");
  }
  // The history row shares the home artwork setting, but must not fetch
  // the whole log. Check the pixels displayed against the actual book.
  const art=preview.first().locator(".issueArt img");
  await art.waitFor({timeout:7000});
  check(await preview.first().evaluate(async b=>{
    const pic=b.querySelector("img");
    if(!pic?.naturalWidth || !pic.src.startsWith("blob:"))return false;
    const saved=library.find(x=>x.id===b.dataset.book);
    const response=await fetch(root+"/books/"+saved.id+"/cover",{headers:{Authorization:"Bearer "+token}});
    if(!response.ok)return false;
    const original=await createImageBitmap(await response.blob());
    try{
      if(original.width!==pic.naturalWidth || original.height!==pic.naturalHeight)return false;
      const canvas=document.createElement("canvas");
      canvas.width=original.width;canvas.height=original.height;
      const ctx=canvas.getContext("2d");
      function pixels(src){
        ctx.clearRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(src,0,0);
        return ctx.getImageData(0,0,canvas.width,canvas.height).data;
      }
      const actual=pixels(pic);
      return pixels(original).every((v,i)=>v===actual[i]);
    }finally{original.close();}
  }),"history artwork does not belong to the saved issue");
  const src=await art.getAttribute("src");
  await click($("#lastReading .issueSettings"));await click($("#readingMenu .issueArtToggle"));
  check(!await preview.locator(".issueArt").count() && (await preview.count())===2,"number-only mode");
  check(await page.evaluate(value=>{const image=new Image();image.src=value;return image.decode().then(()=>false,()=>true);},src),"history artwork retained");
  const key=await preview.first().getAttribute("data-book");
  await page.reload();await preview.first().waitFor({timeout:6000});
  check(!await preview.locator(".issueArt").count(),"opt out lost");
  const missing="**/books/"+key+"/cover**";
  await page.route(missing,r=>r.abort());
  await click($("#lastReading .issueSettings"));await click($("#readingMenu .issueArtToggle"));
  await preview.nth(1).locator(".issueArt img").waitFor({timeout:5500});
  check(!await art.count() && (await preview.first().innerText()).includes("第 22 话"),"missing art hid the label");
  await page.unroute(missing);
  const before=await preview.allInnerTexts();
  check(before[0].includes("第 22 话") && before[1].includes("第 12 话"),"not in recent order");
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
  check((await preview.first().innerText()).includes("第 38 话"),"previous primary lost");
  check(!errors.length,errors.join(", "));
  return "nearbyOK";
}
