async page=>{
  let step="login";
  try {
    page.setDefaultTimeout(6500);
    await page.setViewportSize({width:390,height:844});
    const el=id=>page.locator("#"+id);
    const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await el("enter").click();
    async function seek(label,ms,scope){
      const audio=scope.locator("audio"), select=scope.getByLabel(label);
      step=label+" loading";
      const lyrics=label==="同步歌词";
      const lines=page.locator("#musicWords .lyricLines:visible,#mediaNow .lyricLines:visible");
      await (lyrics ? lines : select).waitFor();
      await page.waitForFunction(()=>document.querySelector("#audioSurface audio,#mediaNow audio")?.readyState>=2);
      step=label+" seek to "+ms;
      await audio.evaluate(a=>a.pause());
      if (lyrics) await lines.getByText("0:15",{exact:true}).click();
      else await select.selectOption(String(ms));
      await page.waitForFunction(t=>{
        const a=document.querySelector("#audioSurface audio,#mediaNow audio");
        return a && !a.seeking && Math.abs(a.currentTime*1000-t)<1000;
      },ms);
      step=label+" current cue";await audio.evaluate(a=>{a.currentTime=0.5});
      if (lyrics) await lines.locator('[aria-current="true"]').getByText("0:00",{exact:true}).waitFor();
      else await page.waitForFunction(l=>[...document.querySelectorAll("label")].some(n=>n.textContent.startsWith(l) && n.querySelector("select")?.value==="0"),label);
    }
    await page.locator('#navigation [data-view="music"]').click();await idle();
    for(const [view,label,ms] of [["audioBooks","文件内章节",18250],["music","同步歌词",15000]]){
      await page.locator("#listenSwitch [data-mode="+view+"]").click();await idle();
      await el("audioList").locator("article .playSound").first().click();await seek(label,ms,el("audioSurface"));
      await el("audioClose").click();await idle();
    }
    step="offline downloads";await page.locator("button[data-view=shelf]").click();
    await idle();await el("moreViews").click();
    await el("memberHub").getByRole("link",{name:"离线影音",exact:true}).click();
    await el("mediaSearch").getByRole("button").click();
    await el("mediaMatches").getByRole("checkbox",{name:/归途/}).check();
    await el("mediaKind").selectOption("audiobook");await el("mediaMatches").getByRole("checkbox",{name:/第一章/}).check();
    await el("mediaDownload").click();
    await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("可断网播放"));
    // Replace only the optional metadata with the shape of a pre-guide download.
    const old=await page.evaluate(async()=>{
      const row=(await mediaStore.rows("items",owner)).find(m=>m.kind==="music");
      await mediaStore.guide(row,{etag:row.etag});
      return [row.bytes,row.generation];
    });
    const transfers=[];
    page.on("request",r=>{if(r.headers().range)transfers.push(r.url());});
    const downloaded=el("mediaSaved").locator("li").filter({hasText:"归途"});
    await downloaded.getByRole("button",{name:/管理下载/}).click();
    await downloaded.getByRole("button",{name:"更新歌词与章节"}).click();
    await page.waitForFunction(()=>document.querySelector("#mediaStatus").textContent.includes("已更新"));
    const repaired=await page.evaluate(async()=>{
      const row=(await mediaStore.rows("items",owner)).find(m=>m.kind==="music");
      return [row.bytes,row.generation,(await mediaStore.guide(row)).lines.length];
    });
    if(transfers.length || repaired[0]!==old[0] || repaired[1]!==old[1] || repaired[2]!==3)
      throw Error("Refreshing an existing download must preserve its audio");
    await page.context().setOffline(true);
    try {
      for(const [title,label,ms] of [["第一章","文件内章节",18250],["归途","同步歌词",15000]]){
        await el("mediaSaved").locator("li").filter({hasText:title}).getByRole("button",{name:"离线播放"}).click();
        await seek(label,ms,el("mediaNow"));
        await el("mediaNow").getByRole("button",{name:"关闭播放"}).click();
      }
    }finally{await page.context().setOffline(false);}
  }catch(error){
    const state=await page.evaluate(()=>[...document.querySelectorAll("audio, #audioSurface select, #mediaNow select")].map(n=>
      n.tagName==="SELECT"?[n.value,n.selectedIndex]:[n.readyState,n.paused,n.currentTime,n.duration,n.error?.code]));
    throw Error(step+" "+JSON.stringify(state)+" "+error.message);
  }
}
