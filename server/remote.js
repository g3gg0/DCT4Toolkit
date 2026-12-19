"use strict";
const {fmt,pause,validateTraceStart,PhoneModel:Loader} = phoneModel;
const el = id => document.getElementById(id);
const set = (id,value) => { el(id).textContent = value; };
const active = "shell";
let loader = null, busy = false, mode = "Read UPP ID to begin";
let socket, lease = null, expires = 0, pending, sequence = 0;
// The shared views use object identity to detect a changed session.
const device = { get opened() { return !!lease; } };
const io = {};

function log(text,type = "INFO") {
  const panel = el("log"), line = document.createElement("div");
  for (const [tag,value] of [["time",new Date().toLocaleTimeString()],["b",type],["span",text]]) {
    const field = document.createElement(tag);
    field.textContent = value;
    line.append(field);
  }
  panel.append(line);
  if (panel.childElementCount > 300) panel.firstChild.remove();
  panel.scrollTop = panel.scrollHeight;
}
function error(e) {
  set("error",e.message);
  el("notice").hidden = false;
  log(e.message,"ERROR");
}
function download(name,data,type = "application/octet-stream") {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([data],{type}));
  link.download = name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),1000);
}
function refresh() {
  const blocked = !lease || busy;
  el("shellBoot").disabled = el("initPhone").disabled = blocked;
  el("choices").disabled = el("load").disabled = blocked || !el("choices").value;
  shell.refresh();
}
function tab() {
  for (const node of document.querySelectorAll("[data-view]"))
    node.hidden = !["shell",shell.page].includes(node.dataset.view);
  el("content").scrollTop = 0;
  refresh();
}
function clock() {
  const s = Math.max(0,Math.ceil((expires-performance.now())/1000));
  set("clock",expires ? [Math.floor(s/60),s%60].map(n=>String(n).padStart(2,"0")).join(":") : "--:--");
}
function updateState(state) {
  const lost = lease && lease !== state.lease;
  lease = state.lease;
  expires = state.owner ? performance.now()+state.remaining : 0;
  if (lost) {
    finish(Error("Control ended"));
    showPhone(null);
    log("Control ended");
  }
  if (state.resumed) {
    showPhone(state.resumed);
    log("Phone session resumed","OK");
  }
  document.body.classList.toggle("owned",!!lease);
  set("identity",state.user ?? "Disconnected");
  set("clients",state.clients+" connected");
  set("control",lease ? "Yours" : state.owner ? "In use" : "Waiting");
  set("ownership",!state.user ? "Offline" : state.draining ? "Finishing operation…" :
    lease ? "You have control" : state.owner ? state.owner+" has control" : "Available");
  set("take",lease ? "Release" : "Take over");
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
  const list = state?.choices ?? [];
  const picker = el("choices");
  picker.replaceChildren(...list.map(f=>new Option(f.name+(f.shell?" · Shell":""),f.name)));
  if (list.some(f=>f.shell)) picker.value = list.find(f=>f.shell).name;
  set("reason",!state ? "Initialize automatically or select a loader after reading the UPP ID." :
    state.stage===2 ? mode : list.length ? "Only compatible server loaders are listed." : "No matching loader.");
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
  el("take").onclick=()=>send({type:lease?"release":"take"});
  el("clear").onclick=()=>el("log").replaceChildren();
  el("dismiss").onclick=()=>el("notice").hidden=true;
  el("shellBoot").onclick=()=>phoneAction("Read UPP ID",boot);
  el("load").onclick=()=>phoneAction("Load FIA",()=>load(el("choices").value));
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
