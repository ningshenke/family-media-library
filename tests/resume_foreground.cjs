async page => {
  const id=s=>page.locator("#"+s);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForFunction(()=>document.getElementById("lastReading").innerText.includes("第004话"),null,{timeout:8000});
  await idle();
  if(!await id("homeResume").evaluate(n=>n.firstElementChild.id==="homeReading"))throw Error("reading not promoted");
  await page.setViewportSize({width:1280,height:820});
  const book=await id("lastReading").boundingBox(), videos=await id("watchShelf").boundingBox();
  if(book.x+book.width>=videos.x || await id("watchShelf").locator(".spotlight").count())
    throw Error("newer book did not regain the first desktop column");
  await page.setViewportSize({width:360,height:740});
  const open=()=>id("home").getByRole("button",{name:"最近使用"}).click();
  const dialog=id("recentActivity");
  await open();
  await dialog.getByRole("button",{name:"阅读",exact:true}).click();
  const issues=dialog.locator('[data-kind="books"].mediaResume').filter({hasText:"云海行舟"});
  if(await issues.count()!==3 || !(await issues.first().innerText()).includes("第004话"))throw Error("incorrect chapter list");
  await issues.filter({hasText:"第001话"}).click();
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
  await id("logout").click();
  await id("enter").waitFor();
  if(await dialog.locator("*").count() || await id("home").locator("button").count())throw Error("private rows after logout");
  return {deviceResumed:true};
}