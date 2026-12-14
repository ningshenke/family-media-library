async page=>{
  page.setDefaultTimeout(7500);
  const el=id=>page.locator("#"+id), idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async loc=>{await idle();await loc.click();await idle();};
  const check=(value,msg)=>{if(!value)throw Error(msg);};
  const screen=name=>page.screenshot({path:FIXTURE_DIRECTORY+"/artist"+name+".png"});
  const view=key=>click(page.locator('#soundTabs [data-pane="'+key+'"]'));
  const browse=name=>click(page.locator(".artistBrowse").filter({hasText:name}));
  const find=async word=>{await el("familyQuery").fill(word);await click(el("familySearchForm").locator("button[type=submit]"));};
  const titles=page.locator("#soundTracks .soundJump strong");
  const order=async (text)=>{
    await page.waitForFunction(t=>Array.from(document.querySelectorAll("#soundTracks .soundJump strong")).map(x=>x.textContent).join(",")===t,text);
  };
  const audio=page.locator("#audioSurface audio");
  const playing=(title,position)=>page.waitForFunction(([name,pos])=>{
    const a=document.querySelector("#audioSurface audio");
    return a && !a.paused && a.currentTime>0 && a.getAttribute("aria-label")===name &&
      document.getElementById("miniDetail").textContent.includes(pos);
  },[title,position]);
  const fit=async()=>{
    for(const width of [320,390,760,820,1280]){
      await page.setViewportSize({width,height:844});
      check(await page.evaluate(()=>{
        const node=document.querySelector("#soundWork[open]") || document.documentElement;
        const tabs=new Set(Array.from(document.querySelectorAll("#soundTabs button")).map(el=>el.offsetTop));
        return node.scrollWidth<=node.clientWidth+1 && tabs.size===1;
      }),"layout at "+width);
    }
    await page.setViewportSize({width:390,height:844});
  };
  let stage="enter",grants=0;
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.method()==="POST" && r.url().endsWith("/queue/play"))grants++;});
  try{
    await page.setViewportSize({width:390,height:844});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await click(el("enter"));
    await click(page.locator('#navigation [data-view="music"]'));
    await find("四季");
    await click(page.locator(".soundTile .soundCover"));
    await click(el("soundTracks").locator(".soundRow").nth(1).locator("summary"));
    await page.route("**/music/artists/tracks?*",async route=>{
      await new Promise(resolve=>setTimeout(resolve,180));
      await route.continue();
    },{times:1});
    await click(el("soundTracks").getByRole("button",{name:"查看艺人",exact:true}));
    await order("雨声");
    check(await el("soundName").innerText()==="南星","track credit on compilation");
    await click(el("closeSound"));
    await view("artists");
    stage="artists";
    check(await el("familyQuery").inputValue()==="" && await page.locator(".artistTile").count()===5,"independent search");
    await fit();
    await page.locator(".artistTile img").first().waitFor();
    await screen("List");
    await page.setViewportSize({width:1320,height:810});await screen("Desktop");
    await page.setViewportSize({width:390,height:844});
    await find("未标注");await browse("未标注艺人");await order("无名");await click(el("closeSound"));
    await view("albums");check(await el("familyQuery").inputValue()==="四季","album query");
    await view("artists");await find("林");await browse("林川");
    stage="album grouping";
    check(await titles.count()===5,"credits");
    const picker=page.locator("#soundWork > select");
    const labels=await picker.locator("option").allTextContents();
    check(new Set(labels).size===4 && labels.filter(t=>t.includes("山野")).length===2 && labels.some(t=>t.includes("双人声")),"homonymous albums");
    await fit();
    await el("soundTracks").locator("img").first().waitFor();
    await screen("Tracks");
    await picker.selectOption({label:labels.find(t=>t.includes("四季"))});
    await order("晚风,向海");
    check(!grants,"browse started playback");
    const first=el("soundTracks").locator(".soundRow").first();
    await click(first.locator("summary"));
    await click(first.getByRole("button",{name:"收藏",exact:true}));
    await first.getByRole("button",{name:"取消收藏"}).waitFor();
    stage="play";
    await click(page.locator("#soundInfo .primary"));
    await playing("晚风","1/2");
    await audio.evaluate(a=>a.dataset.keep="yes");
    await click(el("audioClose"));await browse("林川");
    await click(page.locator("#soundTracks [aria-current=true]"));
    check(grants===1 && await audio.evaluate(a=>!a.paused && a.dataset.keep==="yes"),"restarted active track");
    await click(el("audioClose"));await click(el("miniNext"));await playing("向海","2/2");
    await click(el("miniStop"));
    stage="artist shortcut";
    await click(page.locator(".artistTile .playSound"));
    await playing("晚风","1/5");
    await click(el("audioClose"));await click(el("miniStop"));
    stage="search";
    await browse("林川");
    await el("soundFind").fill("没有");await el("trackNotice").getByText("没有找到匹配的歌曲。").waitFor();
    check(await page.locator("#soundInfo .primary").isDisabled(),"empty play");
    await el("soundFind").fill("向海");await el("soundFind").fill("晚风");
    await order("晚风,晚风");
    const albums=await page.locator("#soundTracks small").allTextContents();
    check(albums[0].includes("四季") && albums[1].includes("山野"),"homonymous tracks");
    await click(page.locator("#soundTracks .soundJump").last());
    await playing("晚风","2/2");
    await click(el("audioClose"));await view("queue");
    check((await el("musicListTracks").innerText()).includes("山野"),"filtered queue");
    await click(el("miniStop"));
    check(!errors.length,errors.join(","));
    return {artistsReady:true};
  } catch(e) {
    await screen("Failed");
    throw Error(stage+" "+e.message+" "+errors.join(","));
  }
}
