"use strict";
const passwords = (() => {
  let subject = null;
  let pending = false;
  function lock(locked) {
    pending = locked;
    for (const id of ["savePassword","cancelPassword","newPassword","confirmPassword"]) $(id).disabled = locked;
    $("currentPassword").disabled = locked || !subject?.own;
  }
  function clear() {
    subject = null;
    lock(false);
    $("passwordForm").reset();
    $("passwordMessage").textContent = "";
  }
  function close() {
    if ($("passwordDialog").open) $("passwordDialog").close();
    clear();
  }
  function open(member) {
    clear();
    const own = member === undefined;
    subject = {id: own ? user.id : member.id, name: own ? user.name : member.name, own, session:token};
    $("passwordHeading").textContent = own ? "修改我的密码" : "重置成员密码";
    $("passwordAccount").textContent = "账号 · " + subject.name;
    $("currentPasswordField").hidden = !own;
    $("currentPassword").required = own;
    $("currentPassword").disabled = !own;
    $("savePassword").textContent = own ? "修改密码并退出" : "重置此成员的密码";
    $("passwordDialog").showModal();
    $(own ? "currentPassword" : "newPassword").focus();
  }
  async function submit(event) {
    event.preventDefault();
    const target = subject;
    if (!target || pending || target.session !== token) return;
    const next = $("newPassword").value;
    if (next !== $("confirmPassword").value) {
      $("passwordMessage").textContent = "两次输入的新密码不同。";
      $("confirmPassword").focus();
      return;
    }
    lock(true);
    $("passwordMessage").textContent = "";
    try {
      if (target.own) {
        await api("/auth/password","POST",{currentPassword:$("currentPassword").value,newPassword:next});
      } else {
        await api("/admin/users/"+target.id+"/password","POST",{password:next});
      }
      if (subject !== target || token !== target.session) return;
      close();
      if (target.own) {
        await resetSession();
        await showAccount();
        $("name").value = target.name;
        $("password").focus();
        notice("密码已修改，请用新密码登录。");
      } else notice("已重置 "+target.name+" 的密码。该成员需重新登录。");
    } catch (error) {
      if (subject === target) {
        $("passwordMessage").textContent = error.message;
        if (error.code === "BAD_CREDENTIALS") {
          lock(false);
          $("currentPassword").value = "";
          $("currentPassword").focus();
        }
      }
    } finally {
      if (subject === target) {
        lock(false);
      }
    }
  }
  function init() {
    $("changeMyPassword").onclick = () => open();
    $("passwordForm").onsubmit = submit;
    $("cancelPassword").onclick = close;
    $("passwordDialog").oncancel = event => {
      if (pending) event.preventDefault();
    };
    $("passwordDialog").onclose = () => {
      if (!$("passwordDialog").open) clear();
    };
  }
  return {init, open, close};
})();
