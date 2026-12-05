const {run} = require("./webview_session.cjs");
const action = process.argv[6];
run(async ({evaluate,until}) => {
  const click = id => evaluate("document.getElementById("+JSON.stringify(id)+").click()");
  const idle = '!document.body.hasAttribute("aria-busy")';
  if (action === "login") return;
  if (action === "download") {
    await evaluate('document.querySelector(\'a[href="/offline/"]\').click()');
    await until('document.getElementById("account")?.textContent.includes("成员") && '+idle, "offline shelf");
    await click("catalog");
    await until('document.getElementById("catalogBook")?.options.length===1 && '+idle, "catalog entry");
    await click("download");
    await until('document.querySelector("#books h2")?.textContent==="渡口笔记" && '+idle, "downloaded book");
    return;
  }
  await until('document.querySelector("#books h2")?.textContent==="渡口笔记" && '+idle, "old downloaded book");
  await evaluate('document.querySelector("#books .card button").click()');
  await until('document.querySelector("#text")?.innerText.includes("渡𠮷晨光") && '+idle, "offline original");
  if (action === "check") {
    await until('[...document.querySelectorAll("#notes .card")].some(n=>n.querySelector("h2").innerText==="保留的本机草稿" && n.textContent.includes("手机河上舟"))', "preserved draft");
    await until('[...document.querySelectorAll("#notes .card")].some(n=>n.querySelector("h2").innerText==="保留的本机草稿" && n.textContent.includes("手机归舟"))', "draft at former anchor");
    await until('[...document.querySelectorAll("#notes .card")].some(n=>n.textContent.includes("旧编号的另一条摘录")) && [...document.querySelectorAll("#notes .card")].some(n=>n.querySelector("h2").innerText==="保留的本机草稿" && n.textContent.includes("手机渡𠮷晨光"))', "both notes with a forked numeric ID");
    return;
  }
  const card = quote => '[...document.querySelectorAll("#notes .card")].find(c=>c.querySelector("blockquote").textContent==='+JSON.stringify(quote)+')';
  for (const quote of ["渡𠮷晨光","归舟","篱外花","河上舟"]) {
    if (["渡𠮷晨光","归舟"].includes(quote)) {
      await evaluate(`(() => {
        const w=document.createTreeWalker(document.querySelector("#text"), NodeFilter.SHOW_TEXT);
        let n;
        while(n=w.nextNode()) {
          const q=${JSON.stringify(quote)}, i=n.data.indexOf(q);
          if(i<0) continue;
          const range=new Range();range.setStart(n,i);range.setEnd(n,i+q.length);
          const sel=getSelection();sel.removeAllRanges();sel.addRange(range);return;
        }
        throw Error("fixture substring missing");
      })()`);
      await until('!document.getElementById("write").disabled && selection?.quote==='+JSON.stringify(quote),"exact excerpt");
      await click("write");
    } else {
      await evaluate(card(quote)+'.querySelector("button").click()');
    }
    await until('document.querySelector("#editor").open && document.querySelector("#quote").textContent==='+JSON.stringify(quote),"note form");
    await evaluate('document.getElementById("note").value='+JSON.stringify("手机"+quote)+';document.getElementById("tags").value="旅行，渡口";document.getElementById("color").value="blue";document.getElementById("noteForm").requestSubmit()');
    await until('!document.querySelector("#editor").open && '+card(quote)+'.textContent.includes('+JSON.stringify("手机"+quote)+') && '+idle, "saved offline edit");
  }
  for (const quote of ["石桥头","飞燕归"]) {
    await evaluate('setTimeout(()=>'+card(quote)+'.querySelectorAll("button")[1].click(),150)');
    await until('!('+card(quote)+') && '+idle,"confirmed offline deletion");
  }
},{openVideos:false, login:["login","download"].includes(action)}).catch(e=>{console.error(e.message);process.exitCode=1});
