"use strict";

const FIVE_MINUTES = 300_000;
const IDLE_TIMEOUT = 30_000;
const TRACE_ACTIONS = new Set(["calibrate", "marker", "trace", "branches", "instructions", "opcode", "profile"]);

function expired(lease, now)
{
    return (now >= lease.deadline) || (now >= lease.idleDeadline);
}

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
      // Reloading must not renew either deadline.
      this.lease.peer = null;
      if (this.job)
      {
          this.job.cancel = true;
          this.resumeIdle();
      }
    }
    this.broadcast();
  }
  resumeIdle()
  {
      if (this.lease?.idleDeadline === Infinity)
      {
          this.lease.idleDeadline = this.now() + IDLE_TIMEOUT;
      }
  }
  broadcast(reason) {
    const lease = this.lease;
    const now = this.now();
    let resumed = null;
    if (lease && !lease.peer && !this.job && !this.closing && !expired(lease, now)) {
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
        remaining:lease ? Math.max(0, lease.deadline-now) : 0,
        idleRemaining:Number.isFinite(lease?.idleDeadline) ? Math.max(0, lease.idleDeadline-now) : null,
        reason,
        lease:lease?.peer === peer ? lease.id : null,
        draining:!lease && !!(this.job || this.closing),
        busy:!!this.job,
      });
    }
  }
  expire()
  {
      const now = this.now();
      if ((this.lease) && (expired(this.lease, now)))
      {
          this.release(now >= this.lease.deadline ? "Five-minute limit reached" : "Released after 30 seconds of inactivity");
      }
  }
  release(reason) {
    this.lease = null;
    if (this.job) this.job.cancel = true;
    else this.cleanup();
    this.broadcast(reason);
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
      const now = this.now();
      this.lease = {
          peer, session: peer.session, name: peer.name, id: ++this.next,
          deadline: now + FIVE_MINUTES, idleDeadline: now + IDLE_TIMEOUT
      };
      this.broadcast();
      return;
    }
    const lease = this.lease;
    if ((!lease) || (peer !== lease.peer) || (msg?.lease !== lease.id))
    {
        // A click can arrive just after the server has released the phone.
        if (msg?.type !== "click")
        {
            return reject("Take over first");
        }
        return;
    }
    if (msg.type === "click")
    {
        if (lease.idleDeadline !== Infinity)
        {
            lease.idleDeadline = this.now() + IDLE_TIMEOUT;
            this.broadcast();
        }
        return;
    }
    if (msg.type === "release") return this.release();
    if (msg.type === "stop") {
      if ((this.job) && (this.job.id === msg.id))
      {
          this.job.cancel = true;
          this.resumeIdle();
          this.broadcast();
      }
      return;
    }
    if (msg.type !== "call" || !Number.isSafeInteger(msg.id) ||
        typeof msg.action !== "string" || msg.action.length > 32 ||
        !msg.args || Array.isArray(msg.args) || typeof msg.args !== "object")
      return reject("Invalid request");
    if (this.job || this.closing) return reject("Phone is busy");
    const {id,action,args} = msg;
    const job = this.job = {id,action,cancel:false};
    // Only server-side Timer Trace jobs suspend inactivity. Polling never does.
    if (TRACE_ACTIONS.has(action))
    {
        lease.idleDeadline = Infinity;
    }
    const valid = () => (this.lease === lease) && (lease.peer === peer) && (!expired(lease, this.now()));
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
      this.resumeIdle();
      if (!this.lease) this.cleanup();
      else this.expire();
      this.broadcast();
    }
  }
}
module.exports = {Room,FIVE_MINUTES};
