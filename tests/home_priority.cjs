async page => {
  const id = name => page.locator("#" + name);
  const check = (ok, why) => { if (!ok) throw Error(why); };
  await page.setViewportSize({width:390, height:844});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await id("enter").click();
  const lead = id("watchShelfCards").locator(".spotlight [data-kind=headset]");
  await lead.waitFor({timeout:6500});
  check((await lead.innerText()).includes("山居笔记"), "wrong audiobook");
  await lead.locator("img").waitFor();
  for (const [width, height] of [[320,635],[390,844],[568,320],[768,844],[1120,820],[1440,900]]) {
    await page.setViewportSize({width,height});
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const fits = await page.evaluate(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const art = bounds(".spotlight .mediaArt"), play = bounds(".spotlight .resumeAction");
      const menu = bounds("#rail"), lead = bounds(".spotlight"), label = bounds(".spotlight .mediaInfo");
      return document.documentElement.scrollWidth <= innerWidth &&
        play.right <= art.left && label.right <= art.left &&
        art.top >= lead.top && art.bottom <= lead.bottom &&
        (innerWidth > 900 || play.bottom <= menu.top) &&
        (innerWidth < 1120 || lead.right < bounds("#lastReading").left);
    });
    check(fits, "clipped cover or action at " + width + "x" + height);
  }
  await id("home").getByRole("button",{name:"最近使用"}).click();
  const rows = id("recentActivity").locator(".recentRows .mediaResume");
  const order = await rows.evaluateAll(items => items.slice(0,4).map(item => item.dataset.kind));
  check(order.join() === "headset,music,videos,books", "same-second order " + order);
  await page.keyboard.press("Escape");
  return {priorityOK:true};
}
