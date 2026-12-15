async page=>{
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const el=id=>page.locator("#"+id),check=(v,why)=>{if(!v)throw Error(why);};
  const click=async id=>{
    await page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
    await el(id).click({timeout:5400});
  };
  const signIn=async name=>{
    await el("name").fill(name);
    await el("password").fill(FIXTURE_PASSWORD);
    await click("enter");
    await el("collection").waitFor({timeout:6000});
  };
  async function move(i,p,f){
    const pic=page.locator('#stripPages [data-issue="'+i+'"][data-page="'+p+'"]');
    await pic.waitFor({timeout:5000});
    await pic.evaluate((n,f)=>{
      const v=document.getElementById("stripView"),r=n.getBoundingClientRect();
      v.scrollTop+=r.top-v.getBoundingClientRect().top+r.height*f;
    },f);
  }
  await page.setViewportSize({width:390,height:844});
  await signIn("馆员");
  const ids=await page.evaluate(async()=>(await api("/comic-series"))[0].chapters.map(c=>c.book));
  const info=i=>page.evaluate(id=>api("/books/"+id),ids[i]);
  async function revision(i,expected){
    // Check the resolved value. Some browser runners consider a pending
    // promise truthy before its asynchronous predicate has completed.
    for(let attempt=0;attempt<65;attempt++){
      const detail=await info(i);
      if(detail.revision===expected)return detail;
      await page.waitForTimeout(75);
    }
    throw Error("missing revision "+expected);
  }
  const open=()=>el("lastReading").getByRole("button",{name:"继续阅读",exact:true}).click({timeout:5200});
  const save="**/books/*/progress";
  await open();
  await page.route(save,r=>r.abort());
  await move(0,2,.24);
  await el("stripRetry").waitFor({timeout:4500});
  await move(0,2,.48);
  await page.waitForTimeout(550);
  await page.reload();
  await page.unroute(save);
  await el("collection").waitFor({timeout:5100});
  const idle=()=>page.waitForFunction(()=>!document.body.hasAttribute("aria-busy"));
  const pending=el("stripPending"),dialog=el("stripReview");
  const use=dialog.getByText("用本机位置续读",{exact:true}),keep=dialog.getByText("保留家庭库",{exact:true});
  const write=(revision,imageY)=>page.evaluate(({id,revision,imageY})=>
    api("/books/"+id+"/progress","PUT",{page:0,imageY,revision}),{id:ids[0],revision,imageY});
  const records=()=>page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith("reader.strip.pending.v1.")));
  const signOut=async()=>{
    await click("moreViews");
    await click("memberSecurity");await click("logout");
    await el("enter").waitFor({timeout:5000});
  };
  await pending.waitFor({timeout:5000});
  check((await info(0)).revision===1,"reload wrote over the remote point");
  check((await records()).length===1,"multiple drafts for one issue");
  await signOut();
  await signIn("家人");
  await idle();
  check(await pending.isHidden() && !await pending.textContent() && (await info(0)).revision===0,"wrong member");
  await signOut();
  await signIn("馆员");
  await click("stripPending");
  check((await dialog.innerText()).includes("第 2 页") && (await dialog.innerText()).includes("20.00%"),"lost either position");
  for(const [width,height] of [[320,568],[844,390],[1280,768],[390,844]]){
    await page.setViewportSize({width,height});
    check(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().right<=innerWidth &&
      d.clientHeight<=innerHeight && document.body.scrollWidth<=innerWidth+1),"overflow "+width);
  }
  // A newer change arrived after the two positions were displayed.
  await write(1,7700);
  await use.click();
  await dialog.getByText(/刚刚更新/).waitFor({timeout:4200});
  check((await dialog.innerText()).includes("77.00%") && (await info(0)).revision===2,"stale decision");
  const broken="**/books/"+ids[0]+"/comic/1";
  await page.route(broken,r=>r.fulfill({status:200,contentType:"image/png",body:"invalid"}));
  await use.click();
  await el("stripRetry").waitFor({timeout:5000});
  check((await records()).length===1 && (await info(0)).revision===2,"corrupt image lost position");
  await page.unroute(broken);
  await click("stripRetry");
  await idle();
  const point=await revision(0,3);
  check(point.page===1 && Math.abs(point.imageY-4800)<15 && !(await records()).length,"local point not acknowledged");
  const anchor=await page.locator('[data-issue="0"][data-page="2"]').first().evaluate(n=>{
    const r=n.getBoundingClientRect();
    return (document.getElementById("stripView").getBoundingClientRect().top-r.top)/r.height;
  });
  check(Math.abs(anchor-.48)<.002,"different panel on screen "+anchor);
  await write(3,8100);
  await move(0,2,.66);
  await el("stripMessage").getByText(/另一客户端/).waitFor({timeout:5000});
  await click("stripBack");
  await click("stripPending");
  await keep.click();
  await idle();
  check(!(await records()).length && await pending.isHidden() && (await info(0)).imageY===8100,"keeping server position");
  // All requests fail, including shelf and review. Only the explicit
  // choice after reconnecting may replace the saved position.
  await open();
  await page.locator('[data-issue="0"][data-page="2"]').waitFor();
  await page.context().setOffline(true);
  try{
    await move(0,2,.28);
    await el("stripRetry").waitFor({timeout:4500});
    await move(0,2,.57);
    await click("stripBack");
    await click("stripPending");
    await use.click();
    await dialog.getByText(/检查连接/).waitFor({timeout:4200});
  }finally{await page.context().setOffline(false);}
  check((await info(0)).revision===4 && (await records()).length===1,"failed choice lost point");
  await use.click();
  await idle();
  const restored=await revision(0,5);
  check(restored.page===1 && Math.abs(restored.imageY-5700)<15,"offline exit");
  // Server accepted the update but its acknowledgement never arrived.
  await page.route(save,async r=>{await r.fetch();await r.abort();},{times:1});
  await move(0,2,.34);
  await el("stripRetry").waitFor({timeout:4000});
  check((await info(0)).revision===6,"missing accepted write");
  await page.evaluate(()=>window.dispatchEvent(new Event("online")));
  await el("stripMessage").waitFor({state:"hidden",timeout:5000});
  check((await info(0)).revision===6 && !(await records()).length,"duplicate write or false conflict");
  // While one write is in flight, move to a later panel, cross a chapter and exit.
  let release,started;
  const gate=new Promise(resolve=>release=resolve),seen=new Promise(resolve=>started=resolve);
  await page.route(save,async r=>{started();await gate;await r.continue();},{times:1});
  await move(0,3,.35);
  await Promise.race([seen,page.waitForTimeout(4000).then(()=>{throw Error("missing delayed write");})]);
  await move(0,4,.54);
  await page.waitForTimeout(100);
  await move(1,1,.29);
  await page.waitForFunction(()=>document.getElementById("stripIssue").value==="1",null,{timeout:4000});
  await click("stripBack");
  check((await records()).length===2,"lost a chapter on exit");
  release();
  await idle();
  check(await pending.isHidden() && !(await records()).length,"stale draft");
  check(errors.length===0,errors.join("\n"));
  return {recovered:true};
}
