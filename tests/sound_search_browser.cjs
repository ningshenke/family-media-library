async page=>{
  page.setDefaultTimeout(6000);
  const el=id=>page.locator("#"+id);
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async loc=>{await idle();await loc.click();await idle();};
  const check=(ok,label)=>{if(!ok)throw Error(label);};
  const group=kind=>el("familyGroups").locator('[data-kind="'+kind+'"]');
  const btn=(area,name)=>area.getByRole("button",{name,exact:true});
  const find=async text=>{
    await idle();await el("familyQuery").fill(text);await el("familyQuery").press("Enter");
    await page.waitForFunction(text=>document.getElementById("familyHeading").textContent.includes(text) &&
      document.querySelector("#familyGroups .soundHit"),text,{timeout:6000});
    await idle();
  };
  await page.setViewportSize({width:390,height:844});
  await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await click(el("enter"));
  await el("collection").waitFor();await find("山居笔记");
  const music=group("music"), books=group("audiobooks");
  const panel=el("soundWork"), audio=page.locator("#audioSurface audio");
  const playing=(title,start=0)=>page.waitForFunction(([title,start])=>{
    const a=document.querySelector("#audioSurface audio");
    return a && !a.paused && a.currentTime>start && a.getAttribute("aria-label")===title;
  },[title,start],{timeout:8000});
  const queue=()=>page.evaluate(async()=>(await api("/music/lists/queue")).tracks.map(t=>t.id).join());
  const hit=(area,title)=>area.locator(".soundHit").filter({has:btn(page,title)});
  const caption=(area,title)=>hit(area,title).locator(".hitResume");
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  let stage="mixed";
  try{
    const prior=await queue();
    check((await caption(music,"山居笔记").innerText()).includes("0:17"),"album time");
    check((await caption(books,"山居笔记").innerText()).includes("0:09"),"book time");
    await page.waitForFunction(()=>document.querySelectorAll("#familyGroups .hitCover img").length===2);
    for(const width of [320,390,760,1280,390]){
      await page.setViewportSize({width,height:844});
      check(await el("familyGroups").evaluate(groups=>document.documentElement.scrollWidth<=innerWidth &&
        Array.from(groups.querySelectorAll(".chooseSound")).every(b=>b.clientWidth>=44 && b.clientHeight>=44) &&
        Array.from(groups.querySelectorAll(".hitResume:not([hidden]) span")).every(b=>b.scrollHeight<=b.clientHeight+1)),
        "cropped "+width);
    }
    await click(btn(music,"选曲 · 山居笔记"));
    await panel.waitFor();
    check(await el("soundTracks").locator(".soundJump").count()===3,"wrong album");
    await click(el("closeSound"));await click(btn(books,"选章 · 山居笔记"));
    await click(el("locateSound"));
    check((await el("soundTracks").locator(":focus").innerText()).includes("第003章"),"wrong last chapter");
    await page.keyboard.press("Escape");await panel.waitFor({state:"hidden"});
    check(prior===await queue() && !await audio.count(),"browsing changed queue");
    stage="existing queue";
    await page.evaluate(()=>listening.openQueue({},"search"));
    await playing("潮声",8);
    await click(el("audioClose"));await find("潮声");
    const node=await audio.elementHandle();
    await click(btn(music,"潮声"));await el("audioPlayer").waitFor();
    check(await node.evaluate(a=>a.isConnected && !a.paused),"restarted active recording");
    check(prior===await queue(),"lost cross-album queue");
    await click(el("audioNext"));await playing("林间");
    await click(el("audioStop"));
    stage="duplicate titles and music actions";
    await find("夜雨");
    const other=music.locator(".soundHit").filter({hasText:"山海之间"});
    await click(btn(other,"选曲 · 夜雨"));
    check((await el("soundName").innerText()).includes("山海之间"),"wrong duplicate");
    const match=el("soundTracks").locator(".soundRow").filter({hasText:"夜雨"});
    await click(match.locator("summary"));await click(btn(match,"收藏"));
    await btn(match,"取消收藏").waitFor();
    await click(btn(match,"加入歌单"));await el("newSongList").fill("习作");
    await click(el("saveSongList"));await click(btn(match,"下一首播放"));
    const edited=await page.evaluate(async()=>{
      const list=(await api("/music/lists")).lists.find(s=>s.name==="习作");
      const track=(await api("/music/lists/"+list.id)).tracks[0];
      const tracks=(await api("/music/lists/queue")).tracks;
      const at=tracks.findIndex(t=>t.title==="林间");
      return track.album.includes("山海之间") && at>=0 && tracks[at+1]?.id===track.id &&
        (await api("/music/lists")).favorites.includes(track.id);
    });
    check(edited,"wrong song in playlist or queue");
    await click(el("closeSound"));
    stage="album resume";
    await find("山居笔记");await click(btn(music,"山居笔记"));await playing("夜雨",17);
    await click(el("audioClose"));await click(btn(music,"选曲 · 山居笔记"));
    await click(el("soundTracks").locator(".soundJump").filter({hasText:"薄雾"}));await playing("薄雾");
    await click(el("audioClose"));
    check((await caption(music,"山居笔记").innerText()).includes("薄雾"),"stale album");
    check(!(await caption(music,"夜雨").isVisible()),"stale track");
    stage="long directory";
    await click(btn(books,"更多有声书结果"));
    await click(btn(books,"选章 · 山居笔记"));await el("soundFind").fill("55");
    await click(el("soundTracks").locator(".soundJump"));await playing("第055章 归途",.3);
    await click(el("audioClose"));
    check((await caption(books,"山居笔记").innerText()).includes("第055章"),"stale book");
    check((await books.locator(".soundHit:visible").count())===24,"lost pagination");
    await click(el("miniStop"));
    stage="exact hit";
    await find("山居 归途");await click(btn(books,"选章 · 第055章 归途"));
    check((await el("soundTracks").locator(":focus").innerText()).includes("第055章"),"match not focused");
    await click(el("closeSound"));await click(btn(books,"第055章 归途"));await playing("第055章 归途");
    await click(el("audioStop"));
    stage="next, completed";
    await find("天边的云");
    check((await caption(books,"天边的云").innerText()).includes("下一章"),"no next");
    await click(btn(books,"天边的云"));await playing("第002章 归途");
    await click(el("audioStop"));await find("古城记");
    check((await caption(books,"古城记").innerText()).includes("已听完"),"completion");
    check(!errors.length,errors.join(","));
    return {audioSearch:true};
  }catch(e){throw Error(stage+" "+errors.join(",")+" "+await el("status").textContent()+" "+e.message);}
}
