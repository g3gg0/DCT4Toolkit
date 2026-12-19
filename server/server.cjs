"use strict";
const http = require("node:http");
const crypto = require("node:crypto");
const { WebSocketServer, WebSocket } = require("ws");
const { Room } = require("./room.cjs");
const { Phone } = require("./phone.cjs");
const { site } = require("./site.cjs");

const cookieName = "twister_session";
function browserSession(req) {
  const part = (req.headers.cookie || "").split(/;\s*/).find(c=>c.startsWith(cookieName+"="));
  const id = part?.slice(cookieName.length+1);
  return /^[A-Za-z0-9_-]{32}$/.test(id ?? "") ? id : null;
}

function createService({phone=new Phone(),now,origin}={}) {
  const pages = site(), room = new Room(phone,now);
  const server = http.createServer((req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Content-Security-Policy","default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
    const route = req.url === "/index.html" ? "/" : req.url;
    if (route === "/" && req.method === "GET" && !browserSession(req)) {
      const session = crypto.randomBytes(24).toString("base64url");
      const secure = origin?.startsWith("https://") ? "; Secure" : "";
      res.setHeader("Set-Cookie",cookieName+"="+session+"; Path=/; HttpOnly; SameSite=Strict"+secure);
    }
    if (req.url === "/favicon.ico") return res.writeHead(204).end();
    const body = pages.get(route);
    if (!body || req.method !== "GET") return res.writeHead(404).end();
    const type = req.url.endsWith(".js") ? "text/javascript" : req.url.endsWith(".css") ? "text/css" : "text/html";
    res.writeHead(200,{"Content-Type":type+"; charset=utf-8"}).end(body);
  });
  const wss = new WebSocketServer({noServer:true,maxPayload:16384,perMessageDeflate:false});
  server.on("upgrade",(req,socket,head)=>{
    const session=browserSession(req);
    if (!session || req.url!=="/phone" || req.headers.origin !== (origin || "http://"+req.headers.host)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req,socket,head,ws=>{
      // Only the short display name is broadcast. Keep the cookie private.
      const name="Browser "+crypto.createHash("sha256").update(session).digest("hex").slice(0,6).toUpperCase();
      const peer = {name,session,send(value) {
        if (ws.readyState!==WebSocket.OPEN) return;
        if (ws.bufferedAmount > 2**20) return ws.terminate();
        ws.send(JSON.stringify(value));
      }};
      ws.alive = true;
      ws.on("pong",()=>ws.alive=true);
      ws.on("error",()=>ws.terminate());
      ws.on("close",()=>room.leave(peer));
      ws.on("message",(data,binary)=>{
        let msg;
        try { if (!binary) msg=JSON.parse(data.toString()); }
        catch { return ws.close(1007); }
        if (!msg || typeof msg!=="object") return ws.close(1003);
        room.message(peer,msg).catch(()=>ws.terminate());
      });
      room.join(peer);
    });
  });
  const clock=setInterval(()=>room.expire(),200);
  const ping=setInterval(()=>{
    for(const ws of wss.clients) {
      if(!ws.alive) ws.terminate();
      else { ws.alive=false; ws.ping(); }
    }
  },15000);
  server.on("close",()=>{clearInterval(clock);clearInterval(ping);});
  return {server,room,close(){
    for(const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
  }};
}

if(require.main===module) {
  const app=createService({origin:process.env.PUBLIC_ORIGIN});
  const host=process.env.HOST || "127.0.0.1", port=Number(process.env.PORT || 8080);
  app.server.listen(port,host,()=>console.log("Twister phone listening on "+host+":"+port));
  for (const signal of ["SIGINT","SIGTERM"]) process.once(signal,()=>app.close());
}
module.exports={createService};
