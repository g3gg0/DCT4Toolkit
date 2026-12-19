"use strict";
const {fmt,pause,validateTraceStart,PhoneModel:Loader} = phoneModel;
const active = "shell";
let loader = null, busy = false, mode = "Read UPP ID to begin";
let socket, lease = null, expires = 0, idleExpires = 0, pending, sequence = 0;
// The shared views use object identity to detect a changed session.
const device = { get opened() { return !!lease; } };
const io = {};

// The shared toolbar supplies the play buttons. Only the server uses split
// buttons because the local page has its own FIA library.
const loaderMenu = el("loaderMenu");
const loaderButtons = ["shellSecond", "shellThird"].map((id, stage) =>
{
    const main = el(id);
    const caption = main.textContent.trim();
    const group = document.createElement("div");
    const arrow = document.createElement("button");
    group.className = "loader-split";
    arrow.className = "loader-arrow";
    arrow.title = "Choose A" + stage + " loader";
    arrow.setAttribute("aria-label", arrow.title);
    arrow.setAttribute("aria-haspopup", "menu");
    arrow.popoverTargetElement = loaderMenu;
    arrow.setAttribute("aria-expanded", "false");
    arrow.innerHTML = "<i>" + icon("down") + "</i>";
    main.replaceWith(group);
    group.append(main, arrow);

    function select(name)
    {
        main.value = name || "";
        button(id, name ? "A" + stage + " · " + name : caption);
    }

    main.onclick = () =>
    {
        if ((!main.disabled) && (loader?.stage === stage) && (main.value))
        {
            const name = main.value;
            return phoneAction("Load " + name, () => load(name));
        }
    };
    arrow.onclick = event =>
    {
        event.preventDefault();
        if (loaderMenu.matches(":popover-open"))
        {
            loaderMenu.hidePopover();
            return;
        }
        if ((arrow.disabled) || (loader?.stage !== stage))
        {
            return;
        }
        loaderMenu.replaceChildren();
        for (const file of loader.choices)
        {
            const option = document.createElement("button");
            option.setAttribute("role", "menuitemradio");
            option.setAttribute("aria-checked", String(file.name === main.value));
            option.textContent = file.name + (file.shell ? " · Shell" : "");
            option.onclick = () =>
            {
                select(file.name);
                loaderMenu.hidePopover();
                main.focus();
            };
            loaderMenu.append(option);
        }
        const rect = group.getBoundingClientRect();
        loaderMenu.style.minWidth = rect.width + "px";
        loaderMenu.showPopover({ source: arrow });
        arrow.setAttribute("aria-expanded", "true");
        const left = Math.min(rect.left, innerWidth - loaderMenu.offsetWidth - 8);
        const above = (rect.bottom + loaderMenu.offsetHeight + 8 > innerHeight) && (rect.top > innerHeight - rect.bottom);
        loaderMenu.style.left = Math.max(8, left) + "px";
        loaderMenu.style.top = (above ? rect.top - loaderMenu.offsetHeight - 4 : rect.bottom + 4) + "px";
        loaderMenu.querySelector('[aria-checked="true"]').focus();
    };

    arrow.onkeydown = event =>
    {
        if ((event.key === "ArrowDown") || (event.key === "ArrowUp"))
        {
            event.preventDefault();
            arrow.click();
        }
    };
    return { main, arrow, select };
});

loaderMenu.addEventListener("toggle", () =>
{
    if (!loaderMenu.matches(":popover-open"))
    {
        for (const { arrow } of loaderButtons)
        {
            arrow.setAttribute("aria-expanded", "false");
        }
    }
});
loaderMenu.onkeydown = event =>
{
    const items = Array.from(loaderMenu.children);
    const index = items.indexOf(document.activeElement);
    const next = {
        ArrowDown: (index + 1) % items.length,
        ArrowUp: (index + items.length - 1) % items.length,
        Home: 0,
        End: items.length - 1
    };
    if (event.key === "Tab")
    {
        loaderMenu.hidePopover();
    }
    else if (Object.hasOwn(next, event.key))
    {
        event.preventDefault();
        items[next[event.key]].focus();
    }
};
function closeLoaderMenu()
{
    if (loaderMenu.matches(":popover-open"))
    {
        loaderMenu.hidePopover();
    }
}
window.addEventListener("resize", closeLoaderMenu);
el("content").addEventListener("scroll", closeLoaderMenu);

function refresh() {
  const blocked = !lease || busy;
  el("shellBoot").disabled = el("initPhone").disabled = blocked;
  for (const [stage, { main, arrow }] of loaderButtons.entries())
  {
      main.disabled = arrow.disabled = (blocked) || (loader?.stage !== stage) || (!main.value);
  }
  if (blocked)
  {
      closeLoaderMenu();
  }
  shell.refresh();
}
function tab() {
  for (const node of document.querySelectorAll("[data-view]"))
    node.hidden = !["shell",shell.page].includes(node.dataset.view);
  el("content").scrollTop = 0;
  refresh();
}
function clock() {
  const now = performance.now();
  const s = Math.max(0,Math.ceil((expires-now)/1000));
  const idle = Math.max(0, Math.ceil((idleExpires - now) / 1000));
  const idleFirst = (idleExpires > 0) && (idleExpires < expires);
  const indicator = el("idle");
  indicator.hidden = (!expires) || ((idleExpires > 0) && (!idleFirst));
  indicator.classList.toggle("bad", (idleFirst) && (idle <= 10));
  const label = idleFirst ? "Idle release in " + idle + "s" : "Idle timer paused during trace";
  if ((!indicator.hidden) && (indicator.textContent !== label))
  {
      indicator.textContent = label;
  }
  set("clock",expires ? [Math.floor(s/60),s%60].map(n=>String(n).padStart(2,"0")).join(":") : "--:--");
}
function updateState(state) {
  const lost = lease && lease !== state.lease;
  lease = state.lease;
  const now = performance.now();
  expires = state.owner ? now + state.remaining : 0;
  idleExpires = Number.isFinite(state.idleRemaining) ? now + state.idleRemaining : 0;
  if (lost) {
    const reason = state.reason || "Control ended";
    finish(Error(reason));
    showPhone(null);
    log(reason);
  }
  if (state.resumed) {
    showPhone(state.resumed);
    log("Phone session resumed","OK");
  }
  document.body.classList.toggle("online", !!state.user);
  document.body.classList.toggle("owned",!!lease);
  set("identity",state.user ?? "Disconnected");
  set("clients",state.clients+" connected");
  set("control",lease ? "Yours" : state.owner ? "In use" : "Waiting");
  set("ownership",!state.user ? "Offline" : state.draining ? "Finishing operation…" :
    lease ? "You have control" : state.owner ? state.owner+" has control" : "Available");
  button("take", lease ? "Release" : "Take over");
  el("take").disabled = !state.user || state.draining || !!(state.owner && !lease);
  set("foot",state.busy ? "Phone busy" : state.user ? "Connected" : "Reconnecting…");
  clock();
  refresh();
}
function send(message) {
  socket.send(JSON.stringify({...message,lease}));
}
function finish(err,value) {
  if (!pending) return;
  const p = pending;
  pending = null;
  clearInterval(p.poll);
  if (err || p.error) p.reject(err || p.error);
  else p.resolve(value);
}
function call(action,args = {},callbacks = {}) {
  if (!lease || pending || socket.readyState !== WebSocket.OPEN)
    return Promise.reject(Error("No control or phone busy"));
  return new Promise((resolve,reject)=>{
    const id = ++sequence;
    const stop = () => {
      if (!pending || pending.id !== id || pending.cancelled) return;
      pending.cancelled = true;
      send({type:"stop",id});
    };
    pending = {id,callbacks,resolve,reject,stop};
    if (callbacks.stopped) pending.poll = setInterval(()=>{if (callbacks.stopped()) stop();},100);
    try { send({type:"call",id,action,args}); } catch (e) { finish(e); }
  });
}
function connect() {
  socket = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://")+location.host+"/phone");
  socket.onmessage = ({data})=>{
    const m = JSON.parse(data);
    if (m.type === "state") return updateState(m);
    if (m.type === "error" && !m.id) return error(Error(m.error));
    if (m.id !== pending?.id || !pending) return;
    if (m.type === "error") {
      if (m.reset) showPhone(null);
      finish(new DOMException(m.error,m.name || "Error"));
    } else if (m.type === "result") finish(null,m.result);
    else if (m.type === "event" && !pending.cancelled) {
      try {
        if (pending.callbacks[m.event]?.(...m.values) === false) pending.stop();
      } catch (e) { pending.error = e; pending.stop(); }
    }
  };
  socket.onclose = ()=>{
    finish(Error("Disconnected from phone service"));
    updateState({clients:0,lease:null});
    setTimeout(connect,2500);
  };
}

class RemoteLoader {
  remote = true;
  io = io;
  constructor(state) { Object.assign(this,state); }
  request(...args) {
    if (loader !== this) return Promise.reject(Error("Phone session changed"));
    return call(...args);
  }
  async readShell(address,length,halfwords) {
    return Uint8Array.from(await this.request("memory",{address,length,halfwords}));
  }
  executeThumb(code, registers) {
    return this.request("executeThumb",{code:Array.from(code),registers});
  }
  unlockCbusFromFlash() { return this.request("uem"); }
  readCbus(device,register,count,{initializeClock=false,adcChannel=null}={}) {
    return this.request("cbus",{device,register,count,initializeClock,adcChannel});
  }
  identifyCoprocessor(sample) { return this.request("identifyCP",{},{sample}); }
  scanCoprocessors(sample) { return this.request("scanCP",{},{sample}); }
  calibrateTimer(entry,bytes,progress,{runs,onSample}) {
    return this.request("calibrate",{runs},{sample:onSample,progress});
  }
  markerTest(profile,runs,sample) { return this.request("marker",{runs},{sample}); }
  traceFrom(profile,start,runs,{stopped,onSample,onAttempt}) {
    return this.request("trace",{start,runs},{stopped,sample:onSample,attempt:onAttempt});
  }
  profileInstructions(profile,stopped,sample,only) {
    return this.request("instructions",{only},{stopped,sample});
  }
  profileRamBranches(profile,stopped,sample,only) {
    return this.request("branches",{only},{stopped,sample});
  }
  profileLoggedOpcode(profile,hex,stopped,sample,completed) {
    return this.request("opcode",{hex,completed:[...completed]},{
      stopped,sample:f=>{sample(f);completed.add(f.changed);},
    });
  }
  profileTracePC(profile,{pc,r,successor},{stopped,progress,sample,completed}) {
    return this.request("profile",{pc,r,successor,completed:[...completed]},{
      stopped,progress,sample:f=>{sample(f);completed.add(f.label);},
    });
  }
}

function showPhone(state) {
  loader = state ? new RemoteLoader(state) : null;
  mode = state?.liveShell ? "Shell active" : state?.third ? "Flash loader active" :
    state ? "UPP "+fmt(state.asic,4) : "Read UPP ID to begin";
  set("asic",state ? fmt(state.asic,4) : "—");
  set("second",state?.second || "A0 pending");
  set("third",state?.third || "A1 pending");
  set("chips",state?.chips.map(c=>"CS "+fmt(c.address,2)+" · ID "+fmt(c.id)+" · Rev "+fmt(c.rev,2)+
    " · Sector "+fmt(c.sector,4)).join("\n") || "Available after A0.");
  closeLoaderMenu();
  const choices = state?.choices ?? [];
  const selected = choices.find(file => file.shell) ?? choices[0];
  loaderButtons[0].select(state?.stage === 0 ? selected?.name : state?.second);
  loaderButtons[1].select(state?.stage === 1 ? selected?.name : state?.third);
  if ((state?.stage < 2) && (!selected))
  {
      mode = "No compatible A" + state.stage + " loader";
  }
  refresh();
}
async function phoneAction(title,fn,{retryLimit=0,stopped=()=>false,onRecovery}={}) {
  if (busy || !lease) return;
  const turn = lease;
  busy = true;
  el("notice").hidden = true;
  refresh();
  log(title);
  try {
    for (let attempt=0;;attempt++) {
      const current = loader;
      try { return await fn(current,attempt); }
      catch (e) {
        if (e.name !== "TimeoutError" || attempt >= retryLimit || stopped() ||
            turn!==lease || !current?.liveShell) throw e;
        onRecovery?.("Reinitializing phone");
        await boot();
        if (loader.asic !== current.asic) throw Error("Phone changed");
        await load(current.second);
        await load(current.third);
      }
    }
  } catch (e) { error(e); }
  finally { busy=false; refresh(); }
}
async function boot() {
  showPhone(null);
  set("shellState","Initializing phone…");
  showPhone(await call("boot"));
  log(mode,"OK");
}
async function load(name) {
  set("shellState","Loading "+name+"…");
  showPhone(await call("load",{name}));
  log(name+" · startup confirmed","OK");
}
window.addEventListener("DOMContentLoaded",()=>{
  document.addEventListener("click", event =>
  {
      if ((event.isTrusted) && (lease) && (socket.readyState === WebSocket.OPEN) &&
          (!el("take").contains(event.target)))
      {
          send({ type: "click" });
      }
  }, true);
  el("take").onclick=()=>send({type:lease?"release":"take"});
  document.querySelector('[data-tab="shell"]').onclick = tab;
  el("shellBoot").onclick=()=>phoneAction("Read UPP ID",boot);
  el("initPhone").onclick=()=>phoneAction("Initialize + load shell",async()=>{
    await boot();
    if (loader.choices.length!==1) throw Error("Select the A0 loader manually");
    await load(loader.choices[0].name);
    const shells = loader.choices.filter(f=>f.shell);
    if (shells.length!==1) throw Error("Select the A1 loader manually");
    await load(shells[0].name);
  });
  setInterval(clock,250);
  showPhone(null);
  tab();
  connect();
});
