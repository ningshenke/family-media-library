async page=>{
  const base=new URL(page.url()).origin;
  const $=s=>page.locator(s);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const check=(pass,msg)=>{if(!pass)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  async function press(s){await idle();await $(s).first().click();await idle();}
  const pressLabel=async(name)=>{await idle();await page.getByRole("button",{name,exact:true}).first().click();};
  const preview=$("#groupDownload[open]");
  async function open(space,name){
    if(new URL(page.url()).pathname!=="/")await page.goto(base+"/");
    await $("#collection").waitFor();
    await press("#moreViews");await press("#openOrganizer");await press('[data-space="'+space+'"]');
    if(!name)return;
    await $(".orgFolder").filter({hasText:name}).first().click();
    await press("#orgGroup .orgDownload");await preview.waitFor();
  }
  const tag=hidden=>page.evaluate(async hidden=>{
    const state=await call("/me/organizer");
    const group=state.groups.find(g=>g.name==="出游").id;
    await call("/me/organizer","PUT",{owner,revision:state.revision,change:{op:"hideTag",hidden,group}});
  },hidden);
  const done=()=>page.waitForFunction(()=>document.querySelector("#groupTask")?.hidden &&
    document.querySelector("#message")?.textContent.includes("分组下载完成"));
  let stage="login",release;
  page.setDefaultTimeout(9000);
  try{
    await page.setViewportSize({width:390,height:844});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);await press("#enter");
    stage="folder preview";
    await open("folder","随身");
    check(await $(".batchTypes input").count()===5 && await $(".batchRows div").count()===5,"mixed formats");
    for(const [width,height] of [[320,568],[844,390],[1280,800],[390,844]]){
      await page.setViewportSize({width,height});
      check(await preview.evaluate(el=>el.scrollWidth<=el.clientWidth+1 && el.getBoundingClientRect().height<=innerHeight),"overflow "+width);
    }
    await preview.getByRole("checkbox",{name:"影视 1"}).uncheck();
    check((await preview.innerText()).includes("待下载 4 项"),"unchecked");
    await preview.getByRole("checkbox",{name:"影视 1"}).check();
    stage="range pause";
    const gate=new Promise(r=>release=r);
    const ranges=[];
    await page.route("**/offline/media/audio/*",async route=>{
      const range=route.request().headers().range;
      if(range?.startsWith("bytes=2097152-")){
        ranges.push(range);
        if(ranges.length===1){await gate;return route.abort().catch(()=>{});}
      }
      await route.continue();
    });
    const second=page.waitForRequest(r=>r.headers().range?.startsWith("bytes=2097152-") && r.url().includes("/offline/media/audio/"));
    await pressLabel("开始下载");
    await second;
    await pressLabel("暂停本批");
    release();
    await $("#groupTask").getByText("继续本批").waitFor();
    const saved=await page.evaluate(()=>groupDownloads.current(owner));
    check(!JSON.stringify(saved).includes("潮声"),"saved task leaks title");
    stage="restore task and enforce changed tag";
    await tag(true);
    await page.reload();
    await pressLabel("继续本批");
    await $("#groupTask").getByText("重试未完成项").waitFor();
    check((await $("#groupTask").innerText()).includes("4 / 5") && ranges.length===1,"hold and skip");
    await tag(false);
    stage="resume";
    await pressLabel("重试未完成项");await done();
    check(ranges.length===2 && ranges[0]===ranges[1],"resumed with wrong offset");
    stage="offline copies";
    await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
    await page.context().setOffline(true);await page.reload();await idle();
    const copies=await page.evaluate(async()=>{
      const books=await list("books",owner),media=await mediaStore.rows("items",owner);
      return [books.length,books.some(b=>b.series && b.pdfSource),
        media.filter(m=>m.size && m.bytes===m.size).length,!!(await groupDownloads.current(owner))];
    });
    check(copies.join()==="2,true,3,false","incomplete "+copies);
    await page.context().setOffline(false);
    stage="duplicate folder";
    await open("folder","随身");
    check((await preview.innerText()).includes("已下载 5 项") && await $(".batchMain").isDisabled(),"duplicated");
    await pressLabel("取消");
    stage="tag";
    await open("tag","出游");
    check((await preview.innerText()).includes("待下载 1 项"),"tag");
    await pressLabel("开始下载");await done();
    stage="selected results";
    await open("all");
    await $("#orgQuery").fill("随笔");
    await $("#orgCount").filter({hasText:"50 项"}).waitFor();
    await press("#orgAll");await press(".orgPick");
    await press("#orgBatch .orgDownload");await preview.waitFor();
    check((await preview.innerText()).includes("待下载 49 项"),"across pages");
    await pressLabel("显示更多");
    check(await $(".batchRows div").count()===49,"expanded list");
    await pressLabel("取消");await idle();
    check(!await page.evaluate(()=>groupDownloads.current(owner)),"cancelled batch");
    check(errors.length===0,errors.join(" / "));
    return "groupDownloadOK";
  }catch(e){
    const note=await page.evaluate(()=>["message","groupTask","orgError","groupDownload"].map(id=>document.getElementById(id)?.textContent?.slice(-190)).join(" / ")).catch(()=>"");
    throw Error([stage,note,errors,String(e)].join(" | "));
  }finally{release?.();await page.context().setOffline(false);}
}