"use strict";

const registration = (() => {
  let mode = "closed";
  let signingUp = false;
  let generation = 0;

  function entry(status, keepSignup = false) {
    mode = status.registrationMode || "closed";
    signingUp = keepSignup && status.registrationOpen && !status.needsSetup;
    $("switchRegistration").hidden = !status.registrationOpen || status.needsSetup;
    $("inviteCode").value = "";
    renderEntry();
  }

  function renderEntry() {
    const invitation = signingUp && mode === "invite";
    $("inviteField").hidden = !invitation;
    $("inviteCode").required = invitation;
    $("setupCode").hidden = !needsSetup;
    $("code").required = needsSetup;
    const title = needsSetup ? "创建管理员" : signingUp ? "注册成员账号" : "登录";
    $("accountTitle").textContent = needsSetup || signingUp ? title : "欢迎回来";
    $("enter").textContent = title;
    $("switchRegistration").textContent = signingUp ? "使用已有账号登录" : "注册成员账号";
    $("password").minLength = needsSetup || signingUp ? 10 : 1;
    $("password").autocomplete = needsSetup || signingUp ? "new-password" : "current-password";
  }

  function loading(pending) {
    for (const control of document.querySelectorAll("#registrationPanel form input, #registrationPanel select, #registrationPanel button")) {
      control.disabled = pending;
    }
  }

  async function change(handler) {
    const turn = generation;
    loading(true);
    notice();
    try {
      await handler(turn);
    } catch (error) {
      if (turn === generation) notice(error.message, true);
    } finally {
      if (turn === generation) loading(false);
    }
  }

  function close() {
    generation++;
    $("registrationPanel").open = false;
    loading(true);
    $("issuedInvite").hidden = true;
    $("inviteSecret").value = "";
    $("inviteList").replaceChildren();
    $("createInvite").reset();
  }

  async function refresh(turn) {
    const result = await api("/admin/registration");
    if (turn !== generation) return;
    $("registrationMode").value = result.mode;
    const list = $("inviteList");
    list.replaceChildren();
    for (const item of result.invites) {
      const row = document.createElement("li");
      const expired = item.expiresAt <= Date.now()/1000;
      const state = item.disabled ? "已停用" : expired ? "已过期" :
        item.usedCount >= item.maxUses ? "名额已用完" : "可用";
      row.append(document.createTextNode(
        (item.label || "未命名邀请") + " · " + state + " · 已用 " + item.usedCount +
        "/" + item.maxUses + " · 到期 " + new Date(item.expiresAt*1000).toLocaleString()
      ));
      if (state === "可用") {
        const stop = document.createElement("button");
        stop.type = "button";
        stop.textContent = "停用";
        stop.onclick = () => change(async current => {
          await api("/admin/invites/"+item.id, "DELETE");
          if (current !== generation) return;
          $("issuedInvite").hidden = true;
          $("inviteSecret").value = "";
          await refresh(current);
        });
        row.append(stop);
      }
      list.append(row);
    }
  }

  async function recheck() {
    const status = await api("/auth/status");
    if (mode !== status.registrationMode || needsSetup !== status.needsSetup) {
      needsSetup = status.needsSetup;
      entry(status, true);
    }
  }
  function init() {
    loading(true);
    $("switchRegistration").onclick = () => {
      signingUp = !signingUp;
      $("password").value = $("inviteCode").value = "";
      notice();
      renderEntry();
      $("name").focus();
    };
    $("registrationPanel").ontoggle = () => {
      if (!$("registrationPanel").open) {close(); return;}
      const turn = ++generation;
      loading(true);
      refresh(turn).then(() => {
        if (turn === generation) loading(false);
      }).catch(e => {if (turn === generation) notice(e.message,true);});
    };
    $("configureRegistration").onsubmit = event => {
      event.preventDefault();
      change(async turn => {
        await api("/admin/registration","PATCH",{mode:$("registrationMode").value});
        if (turn === generation) notice("注册策略已保存。");
      });
    };
    $("createInvite").onsubmit = event => {
      event.preventDefault();
      change(async turn => {
        const issued = await api("/admin/invites","POST",{label:$("inviteLabel").value,
          maxUses:Number($("inviteUses").value), days:Number($("inviteDays").value)});
        if (turn !== generation) return;
        $("inviteSecret").value = issued.code;
        $("issuedInvite").hidden = false;
        await refresh(turn);
      });
    };
    $("inviteSecret").onfocus = event => event.target.select();
  }
  return {init, entry, close, recheck, isSignup: () => signingUp};
})();
