async page=>{
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const $=s=>page.locator(s),check=(ok,msg)=>{if(!ok)throw Error(msg);};
  const idle=()=>page.waitForFunction(()=>!document.querySelector("body[aria-busy],#organizer[aria-busy]"));
  const press=async s=>{await idle();await $(s).click();await idle();};
  const card=name=>$(".orgFolder").filter({has:page.locator("strong",{hasText:name})});
  const open=async name=>{await idle();await card(name).click();await idle();await press(".orgCoverOpen");};
  const mode=async id=>press('.orgJacketEditor [data-mode="'+id+'"]');
  const choose=async title=>{
    const row=$(".orgJacketRows button").filter({hasText:title});
    await row.click();
    check(await row.getAttribute("aria-pressed")==="true","selection");
  };
  const save=async()=>{await press("#orgSave");await $("#orgEdit").waitFor({state:"hidden"});};
  const layout=async()=>{
    check(await $("#orgEdit").evaluate(e=>e.scrollWidth<=e.clientWidth+1),"horizontal overflow");
    check(await $("#orgSave").evaluate(e=>{
      const r=e.getBoundingClientRect();
      return r.bottom<=innerHeight && e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    }),"unreachable save");
  };
  let stage="login";
  try{
    await page.setViewportSize({width:375,height:812});
    await $("#name").fill("sample");await $("#password").fill(FIXTURE_PASSWORD);
    await press("#enter");await press("#moreViews");await press("#openOrganizer");
    stage="folders";
    await press('[data-space="folder"]');
    await card("周末").locator("img").waitFor();
    check(await card("周末").locator("img").evaluate(i=>i.naturalWidth>0),"image decode");
    check((await card("待读").innerText()).includes("林间手记"),"text fallback");
    check(!await card("新收藏").locator(".orgGroupArt span").count(),"empty");
    await open("周末");
    stage="choose";
    await $(".orgJacketRows img").first().waitFor();
    check((await $(".orgJacketRows").innerText()).includes("音乐 · WAV"),"candidate descriptions");
    check(await $(".orgJacketRows .orgCandidateArt svg").count()>0,"candidate icons");
    await choose("潮声");
    await layout();await save();
    await press(".orgBack");
    await card("周末").locator("img").waitFor();
    await $("#orgFind").fill("书房");
    check(await $(".orgFolder").count()===1,"directory search");
    stage="pages";
    await page.setViewportSize({width:320,height:568});
    await open("书房");await mode("pick");
    await page.waitForFunction(()=>document.querySelector(".orgJacketRows")?.childElementCount===48);
    await layout();
    await press(".orgJacketFiles .orgPickPages button:last-child");
    await choose("小记50");
    await $(".orgJacketFiles input").fill("小记20");
    await page.waitForFunction(()=>document.querySelector(".orgJacketRows")?.childElementCount===1);
    check((await $(".orgJacketRows").innerText()).includes("小记20"),"search across pages");
    await layout();await save();
    stage="tag";
    await page.setViewportSize({width:844,height:390});
    await press('[data-space="tag"]');
    await open("静听");await mode("icon");await layout();await save();
    await press(".orgBack");
    check(!await card("静听").locator(".orgGroupArt span").count(),"icon only");
    await page.setViewportSize({width:1200,height:810});
    await open("出游");await mode("pick");await choose("山河纪行");await save();
    await press(".orgCoverOpen");await mode("auto");await save();
    await press(".orgBack");
    await card("出游").locator("img").waitFor();
    check(!errors.length,errors.join(","));
    return {groupCoversOK:true};
  }catch(e){throw Error(stage+" "+e.message);}
}
