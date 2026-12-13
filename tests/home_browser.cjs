async page => {
  const id = name=>page.locator("#"+name);
  const idle = ()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const media = kind=>page.locator('#watchShelfCards [data-kind="'+kind+'"]');
  const errors=[];
  page.on("pageerror",error=>errors.push(error.stack || error.message));
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await media("music").waitFor();
  await id("lastReading").waitFor();
  if (!await id("lastReading").innerText().then(s=>s.includes("云海行舟") && s.includes("2 / 2"))) {
    throw Error("Shelf addition hid the reading position");
  }
  for (const width of [1280,820,390,320]) {
    await page.setViewportSize({width,height:840});
    const fits = await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll("#home button,#home select")].every(el=>{
        const r=el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.height >= 36;
      }));
    if (!fits) throw Error("Home overflow or small controls at "+width);
    if (width===390 && !await media("headset").evaluate(el=>
        el.getBoundingClientRect().bottom < document.getElementById("rail").getBoundingClientRect().top)) {
      throw Error("Third resume control obscured by bottom navigation");
    }
  }
  await id("search").fill("不存在");
  if (await id("home").isVisible()) throw Error("Home interfered with filtering");
  await id("search").fill("");
  await page.locator('#shelfFilter [data-status="want"]').click();
  if (await id("home").isVisible()) throw Error("Home interfered with shelf status filter");
  await page.locator('[data-view="shelf"]').click();
  await media("music").waitFor();
  await idle();
  for (const [kind,seconds] of [["music",9],["headset",11],["videos",7]]) {
    await media(kind).click();
    await idle();
    const tag = kind==="videos" ? "video" : "audio";
    await page.waitForFunction(([tag,from])=>{
      const el=document.querySelector(tag);
      return el && !el.paused && el.currentTime>from+.1 && el.currentTime<from+4;
    },[tag,seconds],{timeout:8000});
    if (kind==="music" && await id("audioChapter").locator("option").count()!==2) {
      throw Error("Queue replaced by a single album");
    }
    if (kind==="music") {
      await id("audioSurface").locator("section select").waitFor();
      if (!(await id("audioSurface").innerText()).includes("清晨的鸟鸣")) throw Error("Sidecar not shown");
    }
    const back = id(tag==="video" ? "backVideo" : "audioClose");
    if (!(await back.innerText()).includes("首页")) throw Error("Missing return path");
    await back.click();
    await idle();
    await id("watchShelf").waitFor();
  }
  await id("homeIssues").locator(".issuePicker").click();
  await page.locator('.issueTiles [data-number="4"]').click();
  await id("pdfScroll").locator("canvas").waitFor();
  await idle();
  if (!await id("comicIssue").innerText().then(text=>text.includes("第004话"))) throw Error("Wrong issue");
  await id("back").click();
  await idle();
  for (let i=0;i<3;i++) {
    await id("lastReading").getByRole("button",{name:"连续阅读"}).click();
    await page.locator("#stripPages canvas").first().waitFor();
    await idle();
    await id("stripBack").click();
    await idle();
    await id("lastReading").waitFor();
  }
  await id("profileMenu").locator("summary").click();
  await id("logout").click();
  await id("enter").waitFor();
  if (await id("home").locator("button,select").count()) throw Error("Private content left after logout");
  if (errors.length) throw Error(errors.join(", "));
  return {homeResumed:true};
}
