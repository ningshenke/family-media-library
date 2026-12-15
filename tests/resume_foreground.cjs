async page => {
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForFunction(()=>document.querySelector("#lastReading .currentIssue")?.innerText.includes("第 4 话"),null,{timeout:8000});
  await idle();
  if(!await id("homeResume").evaluate(n=>n.firstElementChild.id==="homeReading"))throw Error("reading not promoted");
  await page.setViewportSize({width:1280,height:820});
  // The leading row includes the current book and the other recent book.
  // Both must precede the playback cards when the remote book becomes newer.
  await page.waitForFunction(()=>document.querySelector("#homeReading > #otherReading button")?.offsetWidth>0);
  await id("watchShelf").locator(".mediaResume").first().waitFor();
  const ready=await page.evaluate(()=>{
    const rect=s=>document.querySelector(s).getBoundingClientRect();
    const row=rect("#homeReading"),other=rect("#otherReading"),book=rect("#lastReading");
    const videos=rect("#watchShelf"),media=rect("#watchShelf .mediaResume");
    const reachable=s=>{
      const b=rect(s);
      return document.querySelector(s).contains(document.elementFromPoint(b.x+b.width/2,b.y+b.height/2));
    };
    return book.width>other.width && book.right<other.left && Math.abs(book.top-other.top)<2 &&
      Math.abs(book.left-row.left)<2 && Math.abs(other.right-row.right)<2 &&
      row.bottom<=videos.top+1 && media.top>Math.max(book.bottom,other.bottom) &&
      Math.abs(row.width-videos.width)<2 && Math.abs(row.x-videos.x)<2 &&
      reachable("#lastReading .primary") && reachable("#otherReading button") &&
      reachable("#watchShelf .mediaResume") && !document.querySelector("#watchShelf .spotlight");
  });
  if(!ready)throw Error("newer book did not regain the leading desktop row");
  await page.setViewportSize({width:360,height:740});
  const open=()=>id("home").getByRole("button",{name:"最近使用"}).click();
  const dialog=id("recentActivity");
  await open();
  await dialog.getByRole("button",{name:"阅读",exact:true}).click();
  const issues=dialog.locator('[data-kind="books"].mediaResume').filter({hasText:"云海行舟"});
  if(await issues.count()!==1 || !(await issues.first().innerText()).includes("第004话"))throw Error("incorrect grouped series");
  await dialog.locator(".issueLog summary").click();
  const prior=dialog.locator(".logEntry");
  await prior.first().waitFor();
  if(await prior.count()!==2 || !(await prior.first().innerText()).includes("第002话"))throw Error("missing earlier issues");
  await prior.filter({hasText:"第001话"}).click();
  await id("pdfScroll").locator("canvas").waitFor();
  if(!(await id("comicIssue").innerText()).includes("第001话"))throw Error("opened wrong issue");
  await idle();
  await id("back").click();
  await idle();
  await open();
  await dialog.getByRole("button",{name:"影视",exact:true}).click();
  await dialog.locator(".mediaResume").filter({hasText:"山河纪行"}).click();
  await page.waitForFunction(()=>document.querySelector("#movie")?.currentTime>=6.8);
  await id("backVideo").click();
  await idle();
  await id("profileMenu").locator("summary").click();
  await id("memberSecurity").click();await id("logout").click();
  await id("enter").waitFor();
  if(await dialog.locator("*").count() || await id("home").locator("button").count())throw Error("private rows after logout");
  return {deviceResumed:true};
}