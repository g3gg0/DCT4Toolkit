"use strict";
const fs = require("node:fs");
const path = require("node:path");

function site() {
  const web = path.join(__dirname, "..");
  const source = fs.readFileSync(path.join(web, "index.html"), "utf8");
  function shared(name) {
    const body = source.split("<!-- shared:"+name+" -->")[1];
    const end = "<!-- /shared:"+name+" -->";
    if (!body?.includes(end)) throw Error("Missing shared phone markup: "+name);
    return body.split(end)[0];
  }
  const pages = new Map();
  const scripts = ["assets/payloads.js","phone-model.js","asic_profiles.js",
    "armada/encoding.js","armada/output.js","armada/opcodes.js","armada/armada.js","thumb-assembler.js","execute.js","shell.js",
    "instruction-profile.js","replay-flow.js","timer-sweep.js","timer-analysis.js",
    "timer-profile.js","timer-listing.js","timer-ram.js","timer-calibration.js",
    "timer-viewer.js","timer.js"];
  for (const name of ["studio.css", ...scripts])
    pages.set("/"+name,fs.readFileSync(path.join(web,name)));
  for (const name of ["remote.css","remote.js"])
    pages.set("/"+name,fs.readFileSync(path.join(__dirname,name)));
  scripts.splice(2,0,"remote.js");
  const html = fs.readFileSync(path.join(__dirname,"index.html"),"utf8")
    .replace("<!-- menu -->",()=>shared("menu"))
    .replace("<!-- tools -->",()=>shared("tools"))
    .replace("<!-- scripts -->",scripts.map(s=>'<script src="/'+s+'"></script>').join("\n"));
  pages.set("/",Buffer.from(html));
  return pages;
}
module.exports = {site};
