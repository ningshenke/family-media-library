async page => {
  const id=s=>page.locator("#"+s);
  const check=(ok,reason)=>{if(!ok)throw Error(reason);};
  await page.setViewportSize({width:320,height:635});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  await id("watchShelfCards").locator(".mediaResume").first().waitFor();
  const hero=id("lastReading"),resume=id("watchShelf"),open=id("resumeStrip").getByRole("button",{name:"最近使用"});
  const density=id("resumeStrip").locator(".resumeLayout");
  check(await hero.locator(".quickRead").isVisible(),"missing compact issue");
  await density.locator("summary").click();
  await density.locator('[data-mode="full"]').click();
  await hero.locator(".primary").waitFor();
  check((await hero.locator(".currentIssue").innerText()).includes("第 2 话 · 第 2 / 2 页"),"unexpected initial issue");
  check((await resume.innerText()).includes("第 2 集"),"latest episode missing");
  const lead=resume.locator(".spotlight");
  check((await lead.innerText()).includes("第 2 季 第 2 集"),"last watched work not featured");
  check(await lead.getByRole("button",{name:/选集/}).isVisible(),"no episode shortcut");
  for(const kind of ["music","headset","videos"]){
    check(await resume.locator('[data-kind="'+kind+'"]').count()===1,"missing category "+kind);
  }
  for(const width of [320,375,390,768,911,1152,1280,1440]) {
    await page.setViewportSize({width,height:width===320?635:820});
    await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    if(width<=390) {
      const ok=await page.evaluate(()=>["#lastReading .primary","#lastReading .homePick","#watchShelfCards .spotlight .resumeAction","#watchShelfCards .resumeChoice","#watchShelfCards > button:last-child"]
        .every(s=>document.querySelector(s).getBoundingClientRect().height>=36 && document.querySelector(s).getBoundingClientRect().bottom<=document.querySelector("#rail").getBoundingClientRect().top));
      check(ok,"obscured resume action at "+width);
    }else if(width>=1280){
      const a=await hero.boundingBox(),b=await resume.boundingBox();
      check(b.x+b.width<a.x && Math.abs(a.y-b.y)<2,"newer episode should lead on desktop "+JSON.stringify({width,a,b}));
    }
  }
  await page.setViewportSize({width:360,height:740});
  await open.click();
  const dialog=id("recentActivity");
  await dialog.getByRole("button",{name:"影视",exact:true}).click();
  check(await dialog.locator(".mediaResume").count()===5,"episode history truncated");
  await page.keyboard.press("Escape");
  await dialog.waitFor({state:"hidden"});
  check(await open.evaluate(n=>n===document.activeElement),"dialog lost keyboard focus");
  await open.click();
  await dialog.getByRole("button",{name:"音乐",exact:true}).click();
  const row=dialog.locator(".mediaResume");
  check(await row.count()===1 && (await row.innerText()).includes("林间"),"queue not listed");
  await dialog.getByRole("button",{name:"关闭最近使用"}).click();
  return {activityOpened:true};
}