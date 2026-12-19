"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { WebSocket } = require("ws");
const { createService } = require("./server.cjs");
const { Room } = require("./room.cjs");
const { Phone } = require("./phone.cjs");
const { phoneFixture } = require("../fixtures/usb.cjs");

async function service(t, options) {
  const app = createService(options);
  t.after(()=>app.close());
  app.server.listen(0,"127.0.0.1");
  await once(app.server,"listening");
  const url = "http://127.0.0.1:"+app.server.address().port;
  const connect = (cookie,origin=url) => new WebSocket(url+"/phone",{origin,headers:{Cookie:cookie}});
  const visit = async () => {
    const res=await fetch(url);
    await res.text();
    return res.headers.get("set-cookie").split(";")[0];
  };
  return {...app,url,connect,visit};
}

test("anonymous session cookie, WebSocket origin and phone-only routes", async t=>{
  const {url,connect,visit}=await service(t);
  const first=await fetch(url);
  assert.equal(first.status,200);
  assert.match(first.headers.get("set-cookie"),/HttpOnly; SameSite=Strict/);
  const cookie=first.headers.get("set-cookie").split(";")[0];
  assert.notEqual(cookie,await visit());
  const reload=await fetch(url+"/index.html",{headers:{Cookie:cookie}});
  assert.equal(reload.headers.get("set-cookie"),null);
  const page=await first.text();
  assert.equal(await reload.text(),page);
  assert.match(page,/Take over/);
  assert.match(page,/Initialize \+ load shell/);
  assert.doesNotMatch(page,/FTDI|Box commands|navigator.usb|ufs\.js|trix\.js/i);
  for (const resource of ["/users.json","/ufs.js","/trix.js","/catalog.js","/server.cjs"])
    assert.equal((await fetch(url+resource)).status,404);
  for (const [value,origin] of [[""],[cookie,"http://other.invalid"]]) {
    const ws=connect(value,origin);
    const [error]=await once(ws,"error");
    assert.match(error.message,/403/);
  }
});

function client(ws) {
  const history=[];
  ws.on("message",raw=>history.push(JSON.parse(raw)));
  let cursor=0;
  async function wait(filter) {
    for (;;) {
      while (cursor<history.length) {
        const msg=history[cursor++];
        if (filter(msg)) return msg;
      }
      await once(ws,"message",{signal:AbortSignal.timeout(6000)});
    }
  }
  const send=message=>ws.send(JSON.stringify(message));
  let id=0;
  return {history,wait,send,ws,async call(lease,action,args={}) {
    send({type:"call",id:++id,lease,action,args});
    return wait(m=>m.id===id && ["error","result"].includes(m.type));
  }};
}

test("two browsers, exclusive boot, A0/A1 and private memory result over real sockets", async t=>{
  const usb=phoneFixture();
  let now=0;
  const {connect,visit}=await service(t,{phone:new Phone(()=>usb),now:()=>now});
  const cookie=await visit();
  const a=client(connect(cookie)), b=client(connect(await visit()));
  await a.wait(m=>m.clients===2);
  a.send({type:"take"});
  const {lease}=await a.wait(m=>m.lease);
  const view=await b.wait(m=>m.owner);
  assert.match(view.owner,/^Browser [0-9A-F]{6}$/);
  assert.equal(view.lease,null);
  b.send({type:"take"});
  assert.match((await b.wait(m=>m.type==="error")).error,/occupied/);
  assert.equal((await b.call(lease,"boot")).type,"error");
  assert.equal(usb.frames.length,0);
  assert.equal((await a.call(lease,"boot")).result.asic,0x1120);
  const a0=(await a.call(lease,"load",{name:"u_2nd.fia"})).result;
  assert.ok(a0.choices.some(f=>f.shell && f.name==="u_shell_v5.fia"));
  const a1=(await a.call(lease,"load",{name:"u_shell_v5.fia"})).result;
  assert.equal(a1.liveShell,"u_shell_v5.fia");
  const count=usb.frames.length;
  for (const action of ["control","exchange","init","open","constructor","close"])
    assert.equal((await a.call(lease,action)).type,"error");
  assert.equal(usb.frames.length,count);
  assert.deepEqual((await a.call(lease,"memory",{address:0,length:4})).result,[1,2,3,4]);
  now=120000;
  a.ws.close();
  await b.wait(m=>m.clients===1 && m.owner===view.owner);
  b.send({type:"take"});
  assert.match((await b.wait(m=>m.type==="error")).error,/occupied/);
  const reloaded=client(connect(cookie));
  const resumed=await reloaded.wait(m=>m.lease);
  assert.equal(resumed.remaining,180000);
  assert.equal(resumed.resumed.liveShell,"u_shell_v5.fia");
  assert.notEqual(resumed.lease,lease);
  assert.equal(usb.closes,0);
  reloaded.send({type:"release",lease:resumed.lease});
  await b.wait(m=>m.type==="state" && !m.owner && !m.draining);
  assert.equal(usb.closes,1);
  assert.ok(!b.history.some(m=>["result","event"].includes(m.type)));
  b.send({type:"take"});
  const next=await b.wait(m=>m.lease);
  assert.notEqual(next.lease,lease);
  assert.match((await b.call(next.lease,"memory")).error,/UPP ID/);
});

test("five-minute deadline cancels a trace, drains USB, rejects stale commands", async()=>{
  let now=0, hook, finishJob, finishClose;
  const room=new Room({
    execute(action,args,ctx) { hook=ctx; return new Promise(r=>finishJob=r); },
    close() { return new Promise(r=>finishClose=r); },
  },()=>now);
  const peer=name=>({name,session:name,messages:[],send(m){this.messages.push(m);}});
  const a=peer("a"),b=peer("b");
  room.join(a);room.join(b);
  await room.message(a,{type:"take"});
  const lease=room.lease.id;
  const call={type:"call",id:1,lease,action:"trace",args:{}};
  const job=room.message(a,call);
  await room.message(a,{...call,id:2});
  assert.match(a.messages.at(-1).error,/busy/);
  now=299999;
  room.expire();
  assert.equal(hook.stopped(),false);
  hook.emit("sample",[42]);
  assert.equal(a.messages.at(-1).event,"sample");
  assert.equal(b.messages.at(-1).type,"state");
  now++;
  assert.equal(hook.stopped(),true);
  room.expire();
  assert.equal(room.lease,null);
  await room.message(b,{type:"take"});
  assert.match(b.messages.at(-1).error,/occupied/);
  hook.emit("sample",[43]);
  finishJob(99);
  await job;
  assert.equal(a.messages.filter(m=>m.event).length,1);
  assert.ok(!a.messages.some(m=>m.type==="result"));
  assert.equal(b.messages.at(-1).draining,true);
  finishClose();
  await room.closing;
  await room.message(a,{type:"take"});
  assert.notEqual(room.lease.id,lease);
  await room.message(a,call);
  assert.match(a.messages.at(-1).error,/Take over/);
  await room.message(a,{type:"release",lease:room.lease.id});
  await Promise.resolve();
  finishClose();
  await room.closing;
  await room.message(b,{type:"take"});
  assert.equal(room.lease.peer,b);
});


test("a disconnected session still expires and cannot recover an expired turn", async()=>{
  let now=0,closes=0;
  const room=new Room({close(){closes++;}},()=>now);
  const a={session:"a",name:"a",send(){}}, b={session:"b",name:"b",send(){}};
  room.join(a);
  await room.message(a,{type:"take"});
  room.leave(a);
  now=299999;
  room.join(b);
  await room.message(b,{type:"take"});
  assert.equal(room.lease.session,"a");
  now++;
  room.expire();
  await room.closing;
  room.join(a);
  assert.equal(room.lease,null);
  assert.equal(closes,1);
  await room.message(b,{type:"take"});
  assert.equal(room.lease.peer,b);
});
