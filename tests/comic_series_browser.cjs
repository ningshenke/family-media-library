async page => {
  let stage = "opening the library";
  try {
    const el = id => page.locator("#"+id);
    const idle = () => page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await page.setViewportSize({width:440,height:880});
    await el("name").fill("馆员");
    await el("password").fill(FIXTURE_PASSWORD);
    await el("enter").click();
    await page.locator('button[data-view="library"]').click();
    const card = page.locator("#books .seriesVolume").filter({hasText:"新书名"});
    await card.waitFor();
    await card.locator(".issuePicker").click();
    await el("issueBrowser").getByRole("button",{name:"查看封面"}).waitFor();
    const options = await page.locator(".issueTiles button").evaluateAll(nodes=>nodes.map(b=>b.dataset.number));
    if(options.join(",")!=="1,2,10") throw Error("Chapter order");
    await page.locator('.issueTiles [data-number="1"]').click();
    await el("comicIssueBar").waitFor();
    const drawn = () => page.waitForFunction(() => {
      const canvas=document.querySelector("#pdfScroll canvas");
      if(!canvas || canvas.width < 2 || canvas.height < 2)return false;
      const ctx=canvas.getContext("2d");
      if(!ctx)return false;
      const {data}=ctx.getImageData(0,0,canvas.width,canvas.height);
      for(let i=0;i<data.length;i+=256)if(data[i+3] && Math.min(data[i],data[i+1],data[i+2])<230)return true;
      return false;
    });
    stage="rendering the first issue";
    await drawn();
    const preview = await el("pdfScroll").boundingBox();
    if (!preview || preview.y > 240) throw Error("Reading tools displaced the first page");
    await el("toggleTools").click();
    await el("pdfZoom").waitFor();
    await el("toggleTools").click();
    await el("comicSeek").click();
    const last=await el("stripNumber").getAttribute("max");
    await el("stripNumber").fill(last);
    stage="jumping to the final page";
    await idle();
    await el("stripPageDialog").getByRole("button",{name:"跳转",exact:true}).click();
    await page.waitForFunction(n=>document.querySelector("#position").textContent.startsWith(n+" / "),last);
    stage="crossing a page boundary";
    await idle();
    await el("next").click();
    await page.waitForFunction(()=>document.querySelector("#readBook").textContent.includes("第002话") && document.querySelector("#position").textContent.startsWith("1 / "));
    await drawn();
    await idle();
    await el("next").click();
    await page.waitForFunction(()=>document.querySelector("#position").textContent.startsWith("2 / "));
    stage="reopening the saved chapter";
    await idle();
    await page.reload();
    await el("lastReading").locator("img.bookCover").waitFor();
    await el("lastReading").getByRole("button",{name:"继续阅读",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#readBook").textContent.includes("第002话") && document.querySelector("#position").textContent.startsWith("2 / "));
    await drawn();
    await idle();
    await el("back").click();
    await el("collection").waitFor();
    await page.locator('button[data-view="library"]').click();
    await card.locator(".volumeMenu").click();
    await el("bookPanel").getByRole("button",{name:"继续阅读",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#readBook").textContent.includes("第002话") && document.querySelector("#position").textContent.startsWith("2 / "));
    await drawn();
    return {resumed:true,chapters:options.length+1};
  } catch (error) {
    const state = await page.evaluate(()=>[...["readBook","position","pdfStatus","status","comicIssue"]].map(id=> {
      const el=document.getElementById(id);return id+"="+(el?.value??el?.textContent??"").slice(0,100);
    }).join(", "));
    throw Error(stage+": "+state+"; "+error.message);
  }
}
