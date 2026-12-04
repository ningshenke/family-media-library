"use strict";
const statistics=(()=>{
  const labels={reading:"阅读",video:"观影",audiobook:"有声书",music:"音乐"};
  let pivot,selected=null,revision=0,openPanel=false;
  const el=id=>document.getElementById(id);
  const day=(d,n=0)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);
  const iso=d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,"0"),String(d.getDate()).padStart(2,"0")].join("-");
  function duration(ms) {
    if (ms===0) return "0 分钟";
    if (ms<60000) return Math.max(1,Math.floor(ms/1000))+" 秒";
    const minutes=Math.floor(ms/60000);
    return (minutes>=60 ? Math.floor(minutes/60)+" 小时 " : "")+(minutes%60)+" 分钟";
  }
  function range() {
    const scale=el("statScale").value, y=pivot.getFullYear(),m=pivot.getMonth();
    if (scale==="year") return Array.from({length:7},(_,i)=>new Date(y-5+i,0,1));
    if (scale==="month") return Array.from({length:13},(_,i)=>new Date(y,i,1));
    return Array.from({length:new Date(y,m+1,0).getDate()+1},(_,i)=>new Date(y,m,1+i));
  }
  async function totals(edges,kinds,extra={}) {
    return api("/me/activity/summary","POST",{edges:edges.map(Number),kinds,...extra});
  }
  function calendar(edges,values) {
    const days=values.filter(v=>v>0).length, total=values.reduce((a,b)=>a+b,0);
    let streak=0,longest=0,current=0;
    values.forEach((ms,i)=>{streak=ms ? streak+1 : 0;longest=Math.max(streak,longest);
      if(i===values.length-2 || (i===values.length-1 && ms))current=streak;
    });
    el("statTotals").textContent=days+" 天有记录 · 合计 "+duration(total)+" · 当前连续 "+current+" 天 · 最长连续 "+longest+" 天";
    const grid=el("statCalendar");grid.replaceChildren();
    for(let i=0;i<values.length;i++){
      const date=edges[i],ms=values[i],btn=document.createElement("button");
      const level=ms>0 ? 1+[15,30,60,120].filter(n=>ms>=n*60000).length : 0;
      btn.dataset.level=level;
      if(i===0)btn.style.gridRowStart=String((date.getDay()+6)%7+1);
      btn.title=iso(date)+" · "+duration(ms);
      btn.setAttribute("aria-label",btn.title);
      btn.tabIndex=i===values.length-1 ? 0 : -1;
      btn.onclick=()=>{pivot=date;selected=Number(date);el("statScale").value="day";refresh();};
      grid.append(btn);
    }
    grid.onkeydown=event=>{
      const delta={ArrowRight:7,ArrowLeft:-7,ArrowDown:1,ArrowUp:-1}[event.key];
      if(!delta)return;
      const i=[...grid.children].indexOf(event.target),next=grid.children[i+delta];
      if(!next)return;
      event.preventDefault();event.target.tabIndex=-1;next.tabIndex=0;next.focus();
    };
  }
  function formatDate(d,scale) {
    if(scale==="day")return iso(d);
    return scale==="month" ? d.getFullYear()+" 年 "+(d.getMonth()+1)+" 月" : d.getFullYear()+" 年";
  }
  function chart(edges,values) {
    const scale=el("statScale").value,first=edges[0];
    const period=scale==="year" ? first.getFullYear()+"–"+(edges.at(-1).getFullYear()-1)+" 年" :
      scale==="month" ? first.getFullYear()+" 年" : first.getFullYear()+" 年 "+(first.getMonth()+1)+" 月";
    el("statPeriod").textContent=period+" · "+duration(values.reduce((a,b)=>a+b,0));
    const bars=el("statChart");bars.replaceChildren();
    const peak=Math.max(1,...values);
    values.forEach((ms,i)=>{
      const date=edges[i],btn=document.createElement("button");
      btn.title=formatDate(date,scale)+" · "+duration(ms);
      btn.setAttribute("aria-label",btn.title);btn.setAttribute("aria-pressed",String(selected===Number(date)));
      const bar=document.createElement("span");bar.style.height=Math.max(2,Math.round(70*ms/peak))+"px";
      const label=document.createElement("small");
      label.textContent=scale==="day" ? date.getDate() : scale==="month" ? date.getMonth()+1 : date.getFullYear();
      btn.append(bar,label);btn.onclick=()=>{selected=selected===Number(date) ? null : Number(date);refresh();};bars.append(btn);
    });
  }
  function rows(id,items,empty) {
    const list=el(id);list.replaceChildren();
    for(const text of items.length ? items : [empty]){
      const li=document.createElement("li");li.textContent=text;list.append(li);
    }
  }
  async function refresh() {
    const turn=++revision;
    const kinds=[...el("statTypes").querySelectorAll("input:checked")].map(n=>n.value);
    if(!kinds.length){el("statTypes").querySelector("input").checked=true;kinds.push("reading");}
    const today=day(new Date()),edges=range(),index=edges.findIndex(d=>Number(d)===selected);
    const detail=index>=0 && index<edges.length-1 ? edges.slice(index,index+2) : [edges[0],edges.at(-1)];
    const annual=Array.from({length:366},(_,i)=>day(today,i-364));
    try{
      activityMeter.sample(true);await activityMeter.flush(true);
      if(turn!==revision)return;
      const [year,period,works]=await Promise.all([totals(annual,kinds),totals(edges,kinds),totals(detail,kinds,{works:true,users:!!user.admin})]);
      if(turn!==revision || !openPanel)return;
      const newCalendar=!el("statCalendar").childElementCount;
      calendar(annual,year.buckets);chart(edges,period.buckets);
      if(newCalendar)el("statCalendarScroll").scrollLeft=el("statCalendarScroll").scrollWidth;
      el("statSelection").textContent=(selected===null ? "本期" : formatDate(detail[0],el("statScale").value))+"的作品";
      rows("statWorks",works.works.map(w=>w.title+" · "+labels[w.kind]+" · "+duration(w.ms)),"本时段还没有活动记录。");
      el("statAccounts").hidden=!user.admin;
      rows("statUsers",works.users.map(u=>u.name+" · "+duration(u.ms)),"暂无记录");
      el("statNote").textContent=activityMeter.message();
    }catch(error){if(turn===revision)el("statNote").textContent=error.message;}
  }
  function close(){openPanel=false;revision++;el("statAccounts").open=false;
    for(const id of ["statCalendar","statChart","statPeriod","statTotals","statSelection","statWorks","statUsers","statNote"])el(id).replaceChildren();}
  function step(delta){
    const s=el("statScale").value;
    pivot=new Date(pivot.getFullYear()+(s==="year"?6*delta:s==="month"?delta:0),s==="day"?pivot.getMonth()+delta:0,1);
    selected=null;refresh();
  }
  el("statPrev").onclick=()=>step(-1);el("statNext").onclick=()=>step(1);
  el("statScale").onchange=()=>{selected=null;refresh();};el("statTypes").onchange=refresh;
  el("statNow").onclick=()=>{pivot=new Date();selected=null;refresh();};
  return {close,open(){openPanel=true;pivot=new Date();selected=null;return refresh();}};
})();
