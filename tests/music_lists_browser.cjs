async page => {
  page.setDefaultTimeout(7500);
  const button=(parent,name)=>parent.getByRole("button",{name,exact:true});
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  await page.locator("#name").fill("馆员");await page.locator("#password").fill(FIXTURE_PASSWORD);
  await page.locator("#enter").click();await page.locator("button[data-view=music]").waitFor();await idle();
  await page.locator("button[data-view=music]").click();
  await page.locator("#audioList article").nth(1).waitFor();await idle();
  const track=t=>page.locator("#soundTracks li").filter({hasText:t});
  const options=async title=>{
    const album=title==="丙曲"?"秋":"春";
    const card=page.locator("#audioList article").filter({has:page.getByRole("heading",{name:album,exact:true})});
    await button(card,"查看曲目《"+album+"》").click();await idle();
    await track(title).locator("summary").click();
  };
  await options("甲曲");
  await button(track("甲曲"),"收藏").click();await button(track("甲曲"),"取消收藏").waitFor();
  for(const title of ["甲曲","丙曲"]){
    if(title==="丙曲")await options(title);
    await button(track(title),"加入歌单").click();
    await page.locator("#songDialog").waitFor();
    if(title==="甲曲")await page.locator("#newSongList").fill("两张专辑");
    else await page.locator("#addSongList").selectOption({label:"两张专辑"});
    await page.locator("#saveSongList").click();await page.locator("#songDialog").waitFor({state:"hidden"});await idle();
    await page.locator("#closeSound").click();
  }
  await page.locator("[data-pane=playlists]").click();await idle();
  await page.locator("#musicListChoice").selectOption({label:"两张专辑（2）"});
  const rows=page.locator("#musicListTracks li");
  await button(rows.nth(1),"上移").click();await idle();
  if(!(await rows.first().innerText()).includes("丙曲"))throw Error("reorder did not move song");
  await button(rows.first(),"下移").click();await idle();
  await page.locator("#listPlay").click();
  const playing=title=>page.waitForFunction(t=>{
    const a=document.querySelector("#audioSurface audio");
    return a?.getAttribute("aria-label")===t && !a.paused && a.currentTime>.1;
  },title);
  const nearEnd=()=>page.locator("#audioSurface audio").evaluate(a=>{a.currentTime=a.duration-.45;});
  await playing("甲曲");await idle();
  await page.locator("#audioSurface audio").evaluate(a=>{a.dataset.testContinuity="original";a.currentTime=7;});
  await page.locator("#audioClose").click();await idle();
  await page.locator("[data-pane=albums]").click();await idle();
  await options("乙曲");
  await button(track("乙曲"),"下一首播放").click();await idle();
  await page.waitForFunction(()=>Array.from(document.querySelector("#audioChapter").options,o=>o.text).join(",")==="甲曲,乙曲,丙曲");
  if(!await page.locator("audio[data-test-continuity=original]").evaluate(a=>a.currentTime>=7 && !a.paused))throw Error("reordering restarted current song");
  await page.locator("#closeSound").click();await page.locator("#miniExpand").click();
  await nearEnd();await playing("乙曲");
  await page.locator("#playerMode").selectOption("one");await idle();
  await page.locator("#audioSurface audio").evaluate(a=>a.dataset.old="one");await nearEnd();
  await page.waitForFunction(()=>{const a=document.querySelector("#audioSurface audio");return !a.dataset.old && a.getAttribute("aria-label")==="乙曲" && a.currentTime>.1;});
  await page.locator("#audioNext").click();await playing("丙曲");await idle();
  await page.locator("#playerMode").selectOption("all");await idle();
  await nearEnd();await playing("甲曲");
  await page.locator("#playerMode").selectOption("shuffle");await idle();
  const shuffled=await page.locator("#audioChapter option").allTextContents();
  if(shuffled[0]!=="甲曲" || new Set(shuffled).size!==3)throw Error("shuffle lost songs or interrupted current playback");
  await page.locator("#audioClose").click();await idle();
  return {played:true};
}
