async page=>{
  page.setDefaultTimeout(5500);
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async node=>{await idle();await node.click();await idle();};
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.setViewportSize({width:390,height:844});
  await $("#name").fill("馆员");await $("#password").fill(FIXTURE_PASSWORD);
  await click($("#enter"));await $("#lastReading .primary").waitFor();
  const hero=$("#lastReading"),selection=$("#readingMenu .sameBookChoices button");
  const separate=await page.evaluate(()=>comicSeries.works(library,"").length>1);
  if(separate){
    check(!await selection.count() && await page.evaluate(()=>{
      const b=library.find(b=>b.id===document.querySelector("#lastReading").dataset.book);
      return !comicSeries.groupFor(b) && !comicSeries.context(b);
    }),"Inferred a chapter or group across unrelated folders");
    return "foldersOK";
  }
  check((await hero.innerText()).includes("共用进度") && !await hero.locator(".readingSwitch").count(),
    "Single group split by the aliases");
  check(await $(".logPreview .previewIssue").count()===1,"Other issue history missing");
  await click(hero.locator(".primary"));
  check((await selection.allTextContents()).join()==="第 6 话,第 10 话","Expected both issue numbers");
  await page.keyboard.press("Escape");
  check(await hero.locator(".primary").evaluate(b=>document.activeElement===b),"Choice lost focus");
  await click(hero.locator(".primary"));
  await click(selection.nth(1));
  await $("#comicSurface img").first().waitFor();
  check((await $("#comicIssue").innerText()).includes("010") && (await $("#position").innerText()).startsWith("2 / "),
    "The selected location or shared page was lost");
  await click($("#comicNextIssue"));
  check((await $("#comicIssue").innerText()).includes("011"),"Used the wrong neighbors");
  await click($("#back"));
  await $("#homeIssueGrid").waitFor();
  check(!await hero.locator(".readingSwitch").count(),"Alias created another work");
  await click($(".recentListLink"));
  const history=$("#recentActivity");
  check(await history.locator(".mediaResume").count()===1,"Duplicate activity");
  await click(history.locator(".issueLog summary"));
  await history.locator(".issueLog[open] .logEntry").first().waitFor();
  const shared=history.locator(".logEntry").filter({hasText:"共用进度"});
  check(await shared.count()===1,"One saved page must have one history entry");
  await click(shared);
  await click(selection.first());
  await $("#comicSurface img").first().waitFor();
  check((await $("#comicIssue").innerText()).includes("006"),"Selected alias ignored");
  check(!errors.length,errors.join(","));
  return "sharedOK";
}
