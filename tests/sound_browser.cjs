async page=>{
  page.setDefaultTimeout(6300);
  const el=n=>page.locator("#"+n), idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async loc=>{await idle();await loc.click();await idle();};
  const btn=(parent,name)=>parent.getByRole("button",{name,exact:true});
  const view=name=>click(page.locator('#navigation [data-view="'+name+'"]'));
  const tab=name=>click(page.locator('#soundTabs [data-pane="'+name+'"]'));
  const cards=page.locator("#audioList .soundTile");
  const card=title=>cards.filter({has:page.getByRole("heading",{name:title,exact:true})});
  const open=name=>click(card(name).locator(".soundCover"));
  const tracks=page.locator("#soundTracks .soundRow");
  const check=(v,message)=>{if(!v)throw Error(message);};
  const audio=page.locator("#audioSurface audio");
  const playing=title=>page.waitForFunction(t=>{
    const a=document.querySelector("#audioSurface audio");
    return a && !a.paused && a.currentTime>0 && a.getAttribute("aria-label")===t;
  },title);
  const search=async value=>{
    await el("familyQuery").fill(value);
    await click(el("familySearchForm").locator("button[type=submit]"));
  };
  async function targets(){
    for(const width of [320,390,768,1280]){
      await page.setViewportSize({width,height:844});
      const first=cards.first();
      await first.scrollIntoViewIfNeeded();
      const areas=await first.evaluate(tile=>{
        const cover=tile.querySelector(".soundCover"), play=tile.querySelector(".playSound");
        const center=node=>{
          const r=node.getBoundingClientRect();
          return document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)?.closest("button");
        };
        const button=play.getBoundingClientRect();
        return center(tile.querySelector("h2"))===cover && center(cover)===cover && center(play)===play &&
          button.width>=44 && button.height>=44 && tile.querySelectorAll("button").length===2;
      });
      check(areas,"overlapping browse/play targets "+width);
    }
    await page.setViewportSize({width:390,height:844});
  }
  const fit=async()=>{
    for(const width of [320,390,760,820,1280]){
      await page.setViewportSize({width,height:844});
      check(await page.evaluate(()=>{
        const dialog=document.querySelector("#soundWork[open]");
        const node=dialog || document.documentElement;
        return node.scrollWidth<=node.clientWidth+1;
      }),"overflow "+width);
    }
    await page.setViewportSize({width:390,height:844});
  };
  let stage="music", grants=0;
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.method()==="POST" && /\/play$/.test(r.url()))grants++;});
  try {
    await page.setViewportSize({width:390,height:844});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await click(el("enter"));
    await view("music");
    await fit();
    check(await cards.count()===7 && await el("scanAudio").isHidden(),"catalog or admin tools");
    await card("清晨").locator("img").waitFor();
    await targets();
    const album=card("港湾");
    check(await album.locator(".soundMeter").evaluate(m=>m.value===8000 && m.max===46000),"saved song progress");
    check(!(await el("audioList").innerText()).includes("查看曲目"),"repeated link");
    const caption=await album.locator("h2").boundingBox();
    await page.mouse.click(caption.x+caption.width/2,caption.y+caption.height/2);await idle();
    check(await el("soundWork").isVisible() && await el("locateSound").isVisible(),"caption to saved track");
    await click(el("locateSound"));
    check((await tracks.locator("[aria-current]").innerText()).includes("潮声"),"wrong saved track");
    await click(el("closeSound"));
    await click(el("addSound"));await el("audioFolder").waitFor();await click(el("addSound"));
    await click(page.locator("#soundOptions summary"));
    check(await el("scanAudio").isVisible() && await el("offlineAudioLink").isVisible(),"management links");
    await click(page.locator("#soundOptions summary"));
    await tab("favorites");
    check((await el("musicListTracks").innerText()).includes("林间"),"favorites");
    await tab("playlists");await el("musicListName").fill("通勤");await click(el("listCreate"));
    check(await el("musicListChoice").isVisible(),"playlist creation");
    await tab("albums");await search("纸船");
    check(await cards.count()===1,"album search");
    await open("港湾");await el("soundFind").fill("纸船");
    await click(tracks.locator("summary"));
    await fit();
    await click(btn(tracks,"收藏"));await btn(tracks,"取消收藏").waitFor();
    await click(btn(tracks,"加入歌单"));await click(el("saveSongList"));
    await click(el("closeSound"));await tab("playlists");
    check((await el("musicListTracks").innerText()).includes("纸船"),"add to playlist");
    await tab("albums");await search("");
    check(grants===0,"browsing issued a play grant");
    stage="queue";
    await click(el("soundRecent").locator("button"));await playing("潮声");
    check(await audio.evaluate(a=>a.currentTime>=7 && a.currentTime<20),"lost saved position");
    await audio.evaluate(a=>a.dataset.instance="keep");
    await click(el("audioClose"));
    check(await album.locator(".soundWhere").innerText()==="正在播放 · 潮声","live album");
    await click(album.locator(".playSound"));await playing("潮声");
    await click(el("audioClose"));await click(el("miniToggle"));
    await page.waitForFunction(()=>document.querySelector(".soundTile[data-current] .soundWhere")?.innerText.includes("已暂停"));
    await click(album.locator(".playSound"));
    check(await audio.evaluate(a=>a.paused && a.dataset.instance==="keep"),"paused queue replaced");
    await click(el("audioClose"));await click(el("miniToggle"));await playing("潮声");
    await open("港湾");
    await click(tracks.filter({hasText:"潮声"}).locator(".soundJump"));await playing("潮声");
    await click(el("audioClose"));await open("港湾");
    const song=tracks.filter({hasText:"纸船"});
    await click(song.locator("summary"));await click(btn(song,"下一首播放"));
    await click(el("closeSound"));await tab("queue");await fit();
    check((await page.locator("#musicListTracks strong").allTextContents()).join(",")==="潮声,纸船,林间","queue contents");
    check(await audio.evaluate(a=>!a.paused && a.dataset.instance==="keep") && grants===1,"song restarted");
    const switchTo=kind=>click(page.locator('#listenSwitch [data-mode="'+kind+'"]'));
    await switchTo("audioBooks");await tab("listening");
    check(await cards.count()===2,"book filter while listening");
    await switchTo("music");
    check(await page.locator("#soundTabs [data-pane=queue]").getAttribute("aria-pressed")==="true","lost queue pane");
    await switchTo("audioBooks");
    check(await cards.count()===2 && await audio.evaluate(a=>!a.paused && a.dataset.instance==="keep") && grants===1,
      "lost filter or restarted music");
    await tab("all");await switchTo("music");
    await click(el("miniNext"));await playing("纸船");await click(el("miniStop"));
    stage="books";
    await click(el("moreViews"));await view("audioBooks");await fit();
    check(await cards.count()===4,"books");
    await switchTo("music");
    await page.route("**/api/v1/audiobooks?*",r=>r.abort(),{times:1});
    await switchTo("audioBooks");
    check(await el("listenRetry").isVisible() && !await cards.count() && await el("musicLists").isHidden() &&
      await el("addSound").isHidden(),"failed switch kept previous actions");
    await click(el("listenRetry"));
    check(await cards.count()===4 && await el("listenRetry").count()===0,"retry failed");
    await targets();
    check(await el("familyQuery").getAttribute("placeholder")==="书名或章节名","search hint changed on rotation");
    check(await card("山居笔记").locator(".soundMeter").evaluate(m=>m.value===9000 && m.max===34000),
      "chapter position");
    check(await card("古城记").locator(".soundMeter").isHidden(),"finished item has active progress");
    check((await card("天边的云").innerText()).includes("下一章"),"finished chapter successor");
    await tab("finished");check(await cards.count()===1 && await card("古城记").count()===1,"finished");
    await tab("listening");check(await cards.count()===2,"listening");
    await tab("all");
    await search("055");check(await cards.count()===1,"chapter search");
    await open("山居笔记");
    check(await tracks.count()===1 && (await tracks.first().innerText()).includes("归途"),"filter not carried into book");
    await click(el("locateSound"));await fit();
    check((await el("soundTracks").locator("[aria-current]").innerText()).includes("第003章"),"last position");
    await click(page.locator("#soundTracks .moreTracks button"));
    check(await tracks.count()===55,"chapter paging");
    await el("soundFind").fill("５５");check(await tracks.count()===1 && grants===1,"exact chapter");
    await click(tracks.locator(".soundJump"));await playing("第055章 归途");
    await audio.evaluate(a=>a.currentTime=12);
    await page.waitForFunction(()=>document.querySelector("#audioSurface audio").currentTime>=12);
    await click(el("audioStop"));
    await click(page.locator("#profileMenu summary"));await click(el("memberSecurity"));await click(el("logout"));
    check(await cards.count()===0 && !await el("soundInfo").textContent() && !await el("musicListTracks").textContent(),"stale account");
    check(!errors.length,errors.join(" | "));
    return {soundReady:true};
  }catch(e){
    throw Error(stage+" "+e.message.slice(0,360)+" "+errors.join(" / ")+" "+(await page.locator("body").innerText()).slice(0,350));
  }
}
