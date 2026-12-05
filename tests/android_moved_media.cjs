const {run} = require("./webview_session.cjs");
const [action, title] = process.argv.slice(6);
run(async ({evaluate, until}) => {
  const click = id => evaluate('document.getElementById('+JSON.stringify(id)+').click()');
  if (action === "login") return;
  if (action === "download") {
    await evaluate('document.querySelector(\'a[href="/offline/?media=1"]\').click()');
  }
  await until('typeof owner!=="undefined" && owner && !document.body.hasAttribute("aria-busy")', "offline shelf");
  if (await evaluate('document.querySelector("#media").hidden')) await click("mediaOpen");
  if (action === "download") {
    for (const [kind, term] of [["video","星港"], ["music","海风"], ["audiobook","渡口续章"], ["nas","江畔朗读"]]) {
      await evaluate('document.querySelector("#mediaKind").value='+JSON.stringify(kind)+';document.querySelector("#mediaQuery").value='+JSON.stringify(term)+';document.querySelector("#mediaSearch").requestSubmit()');
      const match = '[...document.querySelectorAll("#mediaMatches label")].find(n=>n.textContent.includes('+JSON.stringify(term)+'))';
      await until(match, "search "+term);
      await evaluate(match+'.querySelector("input").click()');
    }
    await click("mediaDownload");
    await until('document.querySelector("#mediaStatus").textContent.includes("可断网播放") && document.querySelectorAll("#mediaSaved li").length===4', "four completed downloads");
  } else {
    const button = '[...document.querySelectorAll("#mediaSaved li")].find(n=>n.textContent.includes('+JSON.stringify(title)+'))?.querySelector("button")';
    await until(button+'?.textContent==="后台收听"', "offline listening");
    await evaluate(button+".click()");
  }
},{openVideos:false, login:["login","download"].includes(action),path:action==="play"?"/offline/":"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
