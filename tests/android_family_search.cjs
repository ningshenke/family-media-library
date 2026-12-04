const {execFileSync}=require("node:child_process");
const {run}=require("./webview_session.cjs");
run(async({evaluate,until})=>{
  await until('!document.getElementById("familySearchForm").hidden && !document.body.hasAttribute("aria-busy")',"家庭搜索框");
  await evaluate('document.getElementById("familyQuery").value="三体";document.getElementById("familySearchForm").requestSubmit()');
  await until('document.querySelectorAll("#familyGroups section").length===4',"四类搜索结果");
  const book='[...document.querySelectorAll("#familyGroups section:first-child li button")].find(b=>b.textContent==="三体")';
  await evaluate(book+'.click()');
  await until('!document.getElementById("reader").hidden && document.getElementById("text").textContent.includes("观察记录")',"搜索命中的正文");
  await until('!document.body.hasAttribute("aria-busy")',"阅读就绪");
  execFileSync(process.argv[4],["-s",process.argv[5],"shell","input","keyevent","KEYCODE_BACK"]);
  await until('!document.getElementById("familyResults").hidden && document.getElementById("familyQuery").value==="三体"',"返回原查询");
  const chapter='[...document.querySelectorAll("#familyGroups li button")].find(b=>b.textContent==="第2章 星舰")';
  await until(chapter+" && !document.body.hasAttribute('aria-busy')","第2章搜索结果");
  await evaluate(chapter+'.click()');
},{login:true,openVideos:false,path:"/"}).catch(e=>{console.error(e.message);process.exitCode=1});
