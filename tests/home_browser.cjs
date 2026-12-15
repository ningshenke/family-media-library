async page => {
  const id = name=>page.locator("#"+name);
  const idle = ()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const media = kind=>page.locator('#watchShelfCards [data-kind="'+kind+'"]');
  const errors=[];
  page.on("pageerror",error=>errors.push(error.stack || error.message));
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await media("music").waitFor();
  // This scenario exercises the detailed rows and the full issue toolbar.
  await page.locator('#homeResume.quickResume').waitFor({timeout:5500});
  await idle();await page.locator(".resumeLayout summary").click();
  await page.locator('.resumeLayout [data-mode="full"]').click();
  await page.locator('#homeResume:not(.quickResume)').waitFor({timeout:5500});
  await id("lastReading").waitFor();
  if (!await id("lastReading").innerText().then(s=>s.includes("云海行舟") && s.includes("2 / 2"))) {
    throw Error("Shelf addition hid the reading position");
  }
  const arrivals=id("arrivals"), hero=id("lastReading");
  const category=kind=>arrivals.locator('.arrivalKinds [data-kind="'+kind+'"]');
  await category("music").waitFor();
  await page.waitForFunction(()=>[...document.querySelectorAll("#watchShelfCards img")].filter(i=>i.naturalWidth>0).length===3);
  await hero.locator(".readingSwitch").getByRole("button",{name:"下一本"}).click();
  await idle();
  if (!((await hero.innerText()).includes("青鸟")) || await id("homeIssues").isVisible())
    throw Error("Recent books contain duplicate comic issues");
  await hero.getByRole("button",{name:"上一本"}).click();
  await idle();
  if((await hero.locator("h2").innerText())!=="云海行舟")throw Error("Did not restore the most recent series");
  for (const [width,height] of [[320,568],[390,844],[568,320],[844,390]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    const problem=await page.evaluate(()=>{
      const box=sel=>document.querySelector(sel).getBoundingClientRect();
      const rail=box("#rail").top, landscape=innerWidth>innerHeight;
      if(landscape && box("#lastReading").left<box("#watchShelfCards").right)return "not paired";
      const controls=["#lastReading .primary","#lastReading .homePick","#watchShelfCards .resumeAction"];
      if(document.querySelector("#lastReading .homeAdd"))controls.push("#lastReading .homeAdd");
      if(!landscape)controls.push("#watchShelfCards .resumeChoice");
      for(const sel of controls){
        const r=box(sel), hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);
        if(r.height<40 || r.bottom>rail || hit?.closest("button")!==document.querySelector(sel).closest("button"))
          return sel+" covered or too small "+JSON.stringify(r);
      }
      for(const row of document.querySelectorAll("#watchShelfCards .resumeLine")){
        const rect=s=>row.querySelector(s).getBoundingClientRect();
        const art=rect(".mediaArt"), play=rect(":scope > svg"), title=rect("strong");
        const button=row.getBoundingClientRect(), picker=row.parentElement.querySelector(":scope > .resumeChoice")?.getBoundingClientRect();
        if(button.height<44 || play.width<35 || play.left<title.right || art.right>title.left ||
            (picker && (button.right>picker.left || picker.width<44 || picker.height<44)))return "crowded resume action";
        if(!landscape && document.elementFromPoint(play.left+play.width/2,play.top+play.height/2)?.closest("button")!==row)
          return "resume icon does not start playback";
      }
      const times=[...document.querySelectorAll("#watchShelfCards .mediaTime")].filter(el=>el.getClientRects().length)
        .map(el=>el.innerText);
      if(!times.includes("0:07 / 0:24") || !times.includes("0:11 / 0:44"))return "lost times "+times;
    });
    if(problem)throw Error(width+" "+problem);
  }
  await page.setViewportSize({width:390,height:844});
  const details=id("watchShelfCards").getByRole("button",{name:"详情 · 山河纪行",exact:true});
  await details.click();
  await id("filmWork").waitFor();
  await page.keyboard.press("Escape");
  if(!await details.evaluate(n=>n===document.activeElement))throw Error("Focus lost on closing movie details");
  const flip=arrivals.getByRole("button",{name:"换一组"});
  const names=arrivals.locator(".arrivalName");
  await page.waitForFunction(()=>document.querySelectorAll(".arrivalName").length===3);
  const all=[];
  for(let i=0;i<3;i++){
    all.push(...await names.allTextContents());
    if(i<2)await flip.click();
  }
  if(all.length!==8 || new Set(all).size!==8 || !all.includes("云海行舟"))
    throw Error("Incomplete or repeated arrivals "+all);
  const title=await names.first().innerText();
  await names.first().click();
  await id("bookPanel").waitFor();
  if(await id("bookPanelTitle").innerText()!==title)throw Error("Wrong book details");
  await id("closeBookPanel").click();
  for(const [kind,count] of [["videos",1],["audioBooks",1],["music",2]]) {
    await category(kind).click();
    await arrivals.locator(".arrivalArt img").first().waitFor();
    if(await names.count()!==count)throw Error("Unexpected arrivals for "+kind);
  }
  await arrivals.getByRole("button",{name:"全部音乐"}).click();
  await id("audioBooks").waitFor();
  await idle();
  await page.locator('[data-view="shelf"]').click();
  await category("library").waitFor();
  await idle();
  await category("library").click();
  await idle();
  for (const width of [1440,1280,910,820,390,320]) {
    await page.setViewportSize({width,height:840});
    await page.waitForFunction(()=>{
      const rail=document.querySelector(".arrivalRail");
      return rail && rail.scrollWidth<=rail.clientWidth+1;
    });
    const bounded=await hero.evaluate(el=>{
      const area=el.getBoundingClientRect(), line=el.querySelector("progress").getBoundingClientRect();
      return line.top>area.top && line.bottom<area.bottom && line.left>=area.left && line.right<=area.right && line.width>60;
    });
    const headingSize=await id("collectionTitle").evaluate(el=>parseFloat(getComputedStyle(el).fontSize));
    if(headingSize<20)throw Error("Small shelf title at "+width);
    if(!bounded)throw Error("Reading progress escaped its panel at "+width);
    const fits = await page.evaluate(()=>document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll("#home button,#home select")].filter(el=>el.getClientRects().length).every(el=>{
        const r=el.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.height >= 36;
      }));
    if (!fits) throw Error("Home overflow or small controls at "+width);
    if (width===390 && !await media("headset").evaluate(el=>
        el.getBoundingClientRect().bottom < document.getElementById("rail").getBoundingClientRect().top)) {
      throw Error("Third resume control obscured by bottom navigation");
    }
  }
  if(await id("search").isVisible() || !await id("familyQuery").isVisible())throw Error("Duplicate search");
  const input=id("familyQuery"),scopes=id("searchScope");
  if(!await id("homeMark").isVisible() || await scopes.isVisible())throw Error("Search scope shown before search");
  await page.keyboard.press("Control+k");
  if(!await input.evaluate(el=>el===document.activeElement) || !await scopes.isVisible())throw Error("Search shortcut");
  await input.fill("山");
  await input.dispatchEvent("keydown",{key:"Escape",isComposing:true,bubbles:true});
  if(await input.inputValue()!=="山" || !await scopes.isVisible())throw Error("Composition cancelled");
  await input.press("Escape");
  if(await scopes.isVisible() || await input.inputValue())throw Error("Escape did not restore home");
  await id("familySearchForm").getByRole("button").click();
  if(!await input.evaluate(el=>el===document.activeElement))throw Error("Empty magnifier lost focus");
  await input.fill("青鸟");
  for(const width of [320,390,768,1280,320]){
    await page.setViewportSize({width,height:840});
    if(!await page.evaluate(()=>{
      const rect=s=>document.querySelector(s).getBoundingClientRect();
      const field=rect("#familyQuery"), cancel=rect("#closeFamilySearch");
      return field.width>=85 && field.left>=rect("#searchScope").right &&
        cancel.width>=36 && cancel.left>=field.right && cancel.right<=innerWidth &&
        document.documentElement.scrollWidth<=innerWidth;
    }))throw Error("Expanded search overflow at "+width);
    if(await input.inputValue()!=="青鸟")throw Error("Query lost on resize");
  }
  await id("closeFamilySearch").click();
  if(await input.inputValue() || await scopes.isVisible())throw Error("Cancel search");
  await input.click();
  await id("findOnShelf").click();
  if(await id("familyQuery").isVisible() || !await id("search").isVisible())throw Error("Wrong scope");
  await id("search").fill("不存在");
  if (await id("home").isVisible()) throw Error("Home interfered with filtering");
  await id("search").press("Escape");
  if(!await id("familyQuery").isVisible() || await id("search").inputValue())throw Error("Search not cleared");
  await page.locator("#shelfOptions summary").click();
  await page.locator('#shelfFilter [data-status="want"]').click();
  if (await id("home").isVisible()) throw Error("Home interfered with shelf status filter");
  await page.locator('[data-view="shelf"]').click();
  await media("music").waitFor();
  await idle();
  for (const [kind,seconds] of [["music",9],["headset",11],["videos",7]]) {
    const row=media(kind);
    if(await row.evaluate(n=>n.classList.contains("resumeLine")))await row.locator(":scope > svg").click();
    else await row.click();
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
      await id("musicWords").locator(".lyricLines").waitFor();
      if (!(await id("musicWords").innerText()).includes("清晨的鸟鸣")) throw Error("Sidecar not shown");
    }
    const back = id(tag==="video" ? "backVideo" : "audioClose");
    if (!(await back.innerText()).includes("首页")) throw Error("Missing return path");
    await back.click();
    await idle();
    await id("watchShelf").waitFor();
    if(kind==="music"){
      const card=media("music"), cover=card.locator(".mediaArt");
      await cover.locator("img").waitFor({timeout:5000});
      const first=await cover.evaluate(el=>el.posterId);
      for(const [control,title,part] of [["miniNext","潮声",2],["miniPrev","林间",1]]){
        await id(control).click();
        await page.waitForFunction(([name,index,album])=>{
          const el=document.querySelector('#watchShelfCards [data-kind="music"]');
          const art=el?.querySelector(".mediaArt"), img=art?.querySelector("img");
          return el?.getAttribute("aria-label")?.includes("打开播放器") && el.innerText.includes(index+"/2") &&
            el.querySelector("strong").textContent===name && img?.naturalWidth>0 && img.getClientRects().length &&
            (art.posterId===album)===(index===1) && (!el.closest(".spotlight") ||
              getComputedStyle(art,"::before").backgroundImage.includes(img.src));
        },[title,part,first],{timeout:6500});
        const action=card.locator(".resumeAction");
        if(await action.count() && !await action.evaluate(n=>n.offsetHeight<=46 && n.scrollWidth<=n.clientWidth))
          throw Error("Wrapped player shortcut");
      }
    }
  }
  await id("lastReading").locator(".homePick").click();
  await page.locator('.issueTiles [data-number="4"]').click();
  await id("pdfScroll").locator("canvas").waitFor();
  await idle();
  if (!await id("comicIssue").innerText().then(text=>text.includes("第004话"))) throw Error("Wrong issue");
  await id("back").click();
  await idle();
  for (let i=0;i<3;i++) {
    if(i===0){
      await id("lastReading").locator(".homePick").click();
      await id("issueBrowser").getByRole("radio",{name:"连读"}).check();
    }
    await id(i===0?"issueBrowser":"lastReading").getByRole("button",{name:i===0?"连读打开":"继续阅读",exact:true}).click();
    await page.locator("#stripPages canvas").first().waitFor();
    await idle();
    await id("stripBack").click();
    await idle();
    await id("lastReading").waitFor();
  }
  await id("profileMenu").locator("summary").click();
  await id("memberSecurity").click();await id("logout").click();
  await id("enter").waitFor();
  if (await page.locator("#home button,#home select,#arrivals button").count()) throw Error("Private content left after logout");
  if (errors.length) throw Error(errors.join(", "));
  return {homeResumed:true};
}
