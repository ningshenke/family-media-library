async page=>{
  page.setDefaultTimeout(7500);
  const el=id=>page.locator("#"+id), idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const click=async loc=>{await idle();await loc.click();await idle();};
  const check=(value,msg)=>{if(!value)throw Error(msg);};
  const view=key=>click(page.locator('#navigation [data-view="'+key+'"]'));
  const tab=key=>click(page.locator('#soundTabs [data-pane="'+key+'"]'));
  const find=async word=>{await el("familyQuery").fill(word);await click(el("familySearchForm").locator("button[type=submit]"));};
  const rows=page.locator("#audioList .songLine");
  const audio=page.locator("#audioSurface audio");
  const playing=title=>page.waitForFunction(t=>{
    const a=document.querySelector("#audioSurface audio");
    return a && !a.paused && a.currentTime>.6 && a.getAttribute("aria-label")===t;
  },title);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("request",r=>{if(r.method()==="POST" && r.url().endsWith("/queue/play"))grants++;});
  let stage="enter",grants=0;
  try{
    await page.setViewportSize({width:390,height:844});
    await el("name").fill("馆员");await el("password").fill(FIXTURE_PASSWORD);await click(el("enter"));
    await view("music");await tab("songs");
    check(await rows.count()===48 && await page.locator(".songTotal").innerText()==="64 首","first portion");
    await click(el("musicMore"));
    check(await rows.count()===64 && await el("musicMore").count()===0,"expand");
    await el("familyQuery").fill("晚风");
    await click(el("mediaScope"));await el("familyResults").waitFor();
    await click(el("backFamilySearch"));
    check(await rows.count()===64,"expanded results lost after family search");
    await page.route("**/music/songs?*",route=>route.abort(),{times:1});
    await find("晚风");
    check(!await rows.count() && !await page.locator(".songTools").count(),"old queue exposed on failed query");
    await click(el("audioList").getByText("重试搜索"));
    check(await rows.count()===2 && (await rows.allInnerTexts()).some(t=>t.includes("四季来信")),"same title");
    await tab("albums");check(!await el("familyQuery").inputValue(),"album query leaked");
    await tab("songs");check(await el("familyQuery").inputValue()==="晚风","lost songs query");
    stage="favorite and album";
    const from=rows.filter({hasText:"四季来信"});
    await click(from.locator(".songHeart"));
    check(await from.locator(".songHeart").getAttribute("aria-pressed")==="true","favorite");
    await click(from.locator("summary"));
    for(const width of [320,390,720,900,1380]){
      await page.setViewportSize({width,height:815});
      check(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1 &&
        [...document.querySelectorAll(".songLine")].every(line=>{
          const r=s=>line.querySelector(s).getBoundingClientRect();
          return r(".soundJump").right<=r(".songHeart").left && r(".songHeart").right<=r("summary").left;
        })),"overlap "+width);
    }
    await page.setViewportSize({width:390,height:844});
    await click(from.getByText("加入队尾"));
    check(await from.locator(".songFeedback").innerText()==="已加入队尾","queue feedback");
    await click(from.getByText("查看专辑"));
    check(await el("soundName").innerText()==="四季来信","album identity");
    await click(el("closeSound"));
    await page.route("**/music/queue/play",route=>route.fulfill({
      status:409,contentType:"application/json",body:JSON.stringify({error:{message:"歌曲列表已变化"}})
    }),{times:1});
    await click(page.locator(".songTools .primary"));
    check(!await el("audioPlayer").isVisible() && grants===1,"stale songs started playback");
    await click(el("audioList").getByText("刷新歌曲"));
    await find("四季来信");await el("songSort").selectOption("album");await idle();
    check((await rows.locator("strong").allTextContents()).join(",")==="晚风,雨声,向海" && grants===1,"album order");
    stage="filtered queue";
    await click(rows.nth(1).locator(".soundJump"));await playing("雨声");
    await audio.evaluate(a=>a.dataset.keep="yes");
    await click(el("audioClose"));
    await click(rows.nth(1).locator("[aria-current]"));
    check(grants===2 && await audio.evaluate(a=>a.dataset.keep==="yes"),"replaced active song");
    await click(el("audioNext"));await playing("向海");
    await click(el("audioStop"));
    await tab("queue");
    check((await el("musicListTracks").locator("strong").allTextContents()).join(",")==="晚风,雨声,向海","wrong queue");
    await tab("songs");await find("不存在");
    await click(el("audioList").getByText("查看全部歌曲"));
    check(await rows.count()===48,"clear search");
    stage="long audiobook";
    await click(el("moreViews"));await view("audioBooks");
    await click(page.locator(".soundCover").first());await click(page.locator(".chapterView"));
    const range=page.locator(".chapterIndex select"),cells=page.locator(".chapterCell");
    check(await cells.count()===50,"first chapter range");
    await range.selectOption("2");
    check(await cells.count()===8 && (await cells.nth(6).getAttribute("aria-label")).includes("第107章"),"last range");
    await click(cells.nth(6));await playing("第107章");await click(el("audioStop"));
    await click(page.locator(".soundCover").first());await click(page.locator(".chapterView"));
    check(await range.inputValue()==="2" && (await cells.nth(6).innerText()).includes("上次收听"),"saved range");
    await el("soundFind").fill("３");
    check(await cells.count()===0 && (await el("soundTracks").innerText()).includes("第003章"),"filter from grid");
    await click(el("closeSound"));
    await click(page.locator("#profileMenu summary"));await click(el("memberSecurity"));await click(el("logout"));
    check(!await rows.count() && !await cells.count() && !errors.length,errors.join(","));
    return "songsReady";
  }catch(e){throw Error(stage+" "+e.message.slice(0,450)+" "+errors.join(" "));}
}