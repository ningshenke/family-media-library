async page => {
  const id = name => page.locator("#" + name);
  const idle = () => page.waitForFunction(() => !document.body.hasAttribute("aria-busy"));
  const click = async target => { await idle(); await target.click({timeout:5000}); await idle(); };
  const check = (ok, why) => { if (!ok) throw Error(why); };
  const errors = [];
  page.on("pageerror", err => errors.push(err.message));
  await page.setViewportSize({width:390,height:844});
  await id("name").fill("馆员");
  await id("password").fill(FIXTURE_PASSWORD);
  await click(id("enter"));
  await click(page.locator('button[data-view="videos"]'));
  const fit = async () => check(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth), "horizontal overflow");
  await id("firstFilmScan").waitFor({timeout:5000});
  await fit();
  check(await id("filmSort").isHidden(), "sorting an empty library");
  await click(id("firstFilmScan"));
  await id("startVideoScan").waitFor();
  await click(id("closeFilmTools"));
  await click(id("addFilm"));
  check(await id("firstFilmScan").isHidden() && await id("addFilm").isHidden(), "duplicate upload");
  check(await id("beginVideoUpload").isDisabled(), "enabled empty batch");
  // Identical file metadata does not imply identical contents.
  await page.evaluate(() => {
    const dt = new DataTransfer();
    for (const b of ["a","b"]) dt.items.add(new File([b], "同名.mp4", {lastModified:1}));
    document.getElementById("pickVideos").dispatchEvent(new DragEvent("drop", {dataTransfer:dt}));
  });
  check(await id("chosenVideos").locator("li").count() === 2, "file metadata mistaken for identity");
  for (let i = 0; i < 2; i++) await click(id("chosenVideos").locator("button").first());
  await click(id("videoDirectory"));
  await click(id("directoryChildren").getByRole("button", {name:"旅途", exact:true}));
  await click(id("directoryChoose"));
  await id("videoFiles").setInputFiles(["清晨", "远山", "留白"].map(s => FIXTURE_DIRECTORY + "/" + s + ".mp4"));
  await click(id("chosenVideos").getByRole("button", {name:"移除 留白.mp4"}));
  check(await id("chosenVideos").locator("li").count() === 2, "remove one");
  await click(id("closeFilmTools"));
  await click(id("addFilm"));
  check((await id("videoTotal").innerText()).includes("2 个视频"), "selection after collapse");
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({width,height:844});
    await fit();
  }
  await page.setViewportSize({width:390,height:844});
  const offsets = [];
  let fail = true;
  await page.route("**/video-uploads/**?offset=*", async route => {
    const offset = Number(new URL(route.request().url()).searchParams.get("offset"));
    offsets.push(offset);
    if (offsets.length === 2) {
      await id("pauseVideoUpload").click();
      return route.abort();
    }
    if (offset === 0 && offsets.length > 2 && fail) {
      fail = false;
      return route.fulfill({status:503, json:{error:{message:"测试中断"}}});
    }
    return route.continue();
  });
  await click(id("beginVideoUpload"));
  await page.waitForFunction(() => document.querySelector("#videoTasks").textContent.includes("4 MiB"));
  check((await id("videoTransferInfo").innerText()).includes("已暂停"), "paused");
  await click(id("beginVideoUpload"));
  await page.waitForFunction(() => document.querySelector("#videoResults").textContent.includes("测试中断"));
  check(await id("chosenVideos").locator("li").count() === 1, "successful file still pending");
  check((await id("beginVideoUpload").innerText()).includes("重试"), "no retry action");
  await fit();
  await click(id("beginVideoUpload"));
  await page.waitForFunction(() => document.querySelectorAll("#videoList .filmTile").length === 2);
  check(offsets.join() === "0,4194304,4194304,0,0", "upload offsets " + offsets);
  check(await id("resumeVideos").isHidden() && await id("beginVideoUpload").isDisabled(), "unfinished");
  // Drop a real video through the desktop drop target.
  await page.setViewportSize({width:1280,height:844});
  await page.evaluate(() => {
    const node = document.createElement("input");
    node.type = "file";
    node.id = "dragSource";
    document.body.append(node);
  });
  await id("dragSource").setInputFiles(FIXTURE_DIRECTORY + "/留白.mp4");
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(document.querySelector("#dragSource").files[0]);
    document.querySelector("#pickVideos").dispatchEvent(new DragEvent("drop", {dataTransfer:dt}));
    document.querySelector("#dragSource").remove();
  });
  await click(id("beginVideoUpload"));
  await page.waitForFunction(() => document.querySelectorAll("#videoList .filmTile").length === 3);
  await click(id("closeFilmTools"));
  check(await id("filmSort").isVisible() && await id("addFilm").isVisible(), "header after import");
  await page.setViewportSize({width:390,height:844});
  const labels = await page.evaluate(() => {
    const tile = document.querySelector("#videoList .filmTile");
    const label = tile.querySelector("h2");
    const title = label.textContent;
    label.textContent = "海岸线上的旅行纪录片上集";
    const h = label.getBoundingClientRect();
    const btn = tile.querySelector(".filmDetail").getBoundingClientRect();
    const visible = label.scrollHeight <= label.clientHeight + 1 && h.bottom <= btn.top + 4;
    label.textContent = title;
    return visible;
  });
  check(labels, "long title clipped or covered by the detail button");
  check(!errors.length, errors.join());
  return {transferOK:true};
}
