"use strict";

const FIVE_MINUTES = 300_000;

class Room {
  constructor(phone, now = () => performance.now()) {
    this.phone = phone;
    this.now = now;
    this.peers = new Set();
    this.lease = null;
    this.next = 0;
    this.job = null;
    this.closing = null;
  }

  join(peer) {
    this.peers.add(peer);
    this.expire();
    this.broadcast();
  }
  leave(peer) {
    this.peers.delete(peer);
    if (this.lease?.peer === peer) {
      // Retain the session's original deadline, even when all its tabs close.
      this.lease.peer = null;
      if (this.job) this.job.cancel = true;
    }
    this.broadcast();
  }
  broadcast() {
    const lease = this.lease;
    let resumed = null;
    if (lease && !lease.peer && !this.job && !this.closing && this.now() < lease.deadline) {
      resumed = [...this.peers].find(p=>p.session === lease.session);
      if (resumed) {
        lease.peer = resumed;
        lease.id = ++this.next;
      }
    }
    for (const peer of this.peers) {
      peer.send({
        type:"state", clients:this.peers.size, user:peer.name,
        owner:lease?.name ?? null,
        resumed:peer === resumed ? this.phone.state?.() : undefined,
        remaining:lease ? Math.max(0, lease.deadline-this.now()) : 0,
        lease:lease?.peer === peer ? lease.id : null,
        draining:!lease && !!(this.job || this.closing),
        busy:!!this.job,
      });
    }
  }
  expire() {
    if (this.lease && this.now() >= this.lease.deadline) this.release();
  }
  release() {
    this.lease = null;
    if (this.job) this.job.cancel = true;
    else this.cleanup();
    this.broadcast();
  }
  cleanup() {
    if (this.closing) return this.closing;
    this.closing = Promise.resolve().then(()=>this.phone.close()).catch(e=>{
      console.error("USB cleanup failed:", e.message);
    }).finally(()=>{
      this.closing = null;
      this.broadcast();
    });
    return this.closing;
  }

  async message(peer, msg) {
    const reject = error => peer.send({type:"error",id:msg?.id,error});
    if (!this.peers.has(peer)) return;
    this.expire();
    if (msg?.type === "take") {
      if (this.lease || this.job || this.closing) return reject("Phone is occupied");
      this.lease = {peer,session:peer.session,name:peer.name,id:++this.next,deadline:this.now()+FIVE_MINUTES};
      this.broadcast();
      return;
    }
    const lease = this.lease;
    if (!lease || peer !== lease.peer || msg?.lease !== lease.id) return reject("Take over first");
    if (msg.type === "release") return this.release();
    if (msg.type === "stop") {
      if (this.job && this.job.id === msg.id) this.job.cancel = true;
      return;
    }
    if (msg.type !== "call" || !Number.isSafeInteger(msg.id) ||
        typeof msg.action !== "string" || msg.action.length > 32 ||
        !msg.args || Array.isArray(msg.args) || typeof msg.args !== "object")
      return reject("Invalid request");
    if (this.job || this.closing) return reject("Phone is busy");
    const {id,action,args} = msg;
    const job = this.job = {id,action,cancel:false};
    const valid = () => this.lease === lease && lease.peer === peer && this.now() < lease.deadline;
    const stopped = () => job.cancel || !valid();
    const emit = (event,values) => {
      if (!stopped()) peer.send({type:"event",id,event,values});
    };
    this.broadcast();
    try {
      const result = await this.phone.execute(action,args,{stopped,emit});
      if (valid()) peer.send({type:"result",id,result});
    } catch (e) {
      // libusb reports a native timeout before the WebUSB promise deadline.
      const timeout = e.name === "TimeoutError" || /LIBUSB_\w*TIME(?:D_OUT|OUT)/.test(e.message);
      const reset = timeout || action === "boot" || action === "load";
      if (reset && this.lease) await this.cleanup();
      if (valid()) peer.send({type:"error",id,error:e.message,reset,name:timeout ? "TimeoutError" : e.name});
    } finally {
      this.job = null;
      if (!this.lease) this.cleanup();
      else this.expire();
      this.broadcast();
    }
  }
}
module.exports = {Room,FIVE_MINUTES};
