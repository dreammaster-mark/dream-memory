import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { extname, join } from "node:path";
import { chromium } from "playwright";

const ROOT = "/workspace";
const MIME = { ".html":"text/html;charset=utf-8", ".js":"text/javascript", ".css":"text/css", ".json":"application/json", ".png":"image/png", ".webmanifest":"application/manifest+json" };
function passHash(n,p){return createHash("sha256").update(`${n.toLowerCase()}:${p}`).digest("hex")}
const server = createServer(async (req,res)=>{try{let u=decodeURIComponent((req.url||"/").split("?")[0]);if(u==="/")u="/index.html";const f=join(ROOT,u.replace(/^\//,""));const d=await readFile(f);res.writeHead(200,{"Content-Type":MIME[extname(f)]||"application/octet-stream"});res.end(d)}catch{res.writeHead(404);res.end("x")}});
await new Promise(r=>server.listen(0,"127.0.0.1",r));
const base=`http://127.0.0.1:${server.address().port}`;
const browser=await chromium.launch({headless:true,executablePath:"/usr/local/bin/google-chrome",args:["--no-sandbox","--disable-dev-shm-usage"]});
const ctx=await browser.newContext();
const hh=passHash("HostFuzz","testpass1"), gh=passHash("GastFuzz","testpass1");
await ctx.addInitScript(({hh,gh})=>{
  localStorage.setItem("dream-memory-players-v1",JSON.stringify({lastPlayer:"HostFuzz",accounts:{HostFuzz:{passHash:hh,createdAt:1,email:"hostfuzz@example.com"},GastFuzz:{passHash:gh,createdAt:1,email:"gastfuzz@example.com"}}}));
  localStorage.setItem("dream-memory-settings-v1",JSON.stringify({flipDelayMs:300,startTimeLimitSec:180,timeLimitEnabled:true}));
  localStorage.setItem("dream-memory-install-dismiss-v1","1");
},{hh,gh});
const host=await ctx.newPage(), guest=await ctx.newPage();
await host.goto(base+"/"); await guest.goto(base+"/");
for (const p of [host,guest]) await p.evaluate(()=>{const b=document.getElementById("install-banner"); if(b){b.hidden=true;b.style.display="none"}});
await guest.click("#btn-switch-player",{force:true});
await guest.fill("#auth-name","GastFuzz"); await guest.fill("#auth-pass","testpass1"); await guest.click("#btn-auth-ok",{force:true});
await guest.waitForTimeout(500);
await host.click("#btn-duo",{force:true}); await host.click("#btn-host",{force:true});
await host.waitForFunction(()=>((document.getElementById("duo-room-code")?.textContent||"").trim().length===6 && document.getElementById("duo-room-code").textContent.trim()!=="······"));
const code=(await host.innerText("#duo-room-code")).trim();
await guest.click("#btn-duo",{force:true}); await guest.click("#btn-join-show",{force:true});
await guest.fill("#duo-join-code",code); await guest.click("#btn-join",{force:true});
await host.waitForSelector("#screen-play:not([hidden])",{timeout:20000});
await guest.waitForSelector("#screen-play:not([hidden])",{timeout:20000});
await host.waitForTimeout(500);

async function snap(p){return p.evaluate(()=>({
  matched:[...document.querySelectorAll(".tile.is-matched")].map(t=>+t.dataset.index).sort((a,b)=>a-b),
  flipped:[...document.querySelectorAll(".tile.is-flipped:not(.is-matched)")].map(t=>+t.dataset.index).sort((a,b)=>a-b),
  turn:document.getElementById("hud-duo-turn")?.textContent,
  link:document.getElementById("duo-link-status")?.textContent,
}))}

const pair=await host.evaluate(()=>{
  const map={};
  for (const t of document.querySelectorAll("#board .tile:not(.is-filler)")) {
    (map[t.dataset.symbol]=map[t.dataset.symbol]||[]).push(+t.dataset.index);
  }
  return Object.values(map).find(a=>a.length>=2);
});
console.log("pair", pair);
await host.evaluate((pair)=>{document.querySelector(`#board .tile[data-index="${pair[0]}"]`).click()}, pair);
await host.waitForTimeout(100);
console.log("after1", await snap(host), await snap(guest));
await host.evaluate((pair)=>{document.querySelector(`#board .tile[data-index="${pair[1]}"]`).click()}, pair);
await host.waitForTimeout(100);
console.log("after2", await snap(host), await snap(guest));
await host.waitForTimeout(500);
console.log("later", await snap(host), await snap(guest));

// miss path
const miss=await host.evaluate(()=>{
  const open=[...document.querySelectorAll("#board .tile:not(.is-filler):not(.is-matched)")];
  if(open.length<2) return null;
  const a=open[0];
  const b=open.find(t=>t.dataset.symbol!==a.dataset.symbol);
  return b?[+a.dataset.index,+b.dataset.index]:null;
});
console.log("miss", miss);
if(miss){
  await host.evaluate((m)=>{document.querySelector(`#board .tile[data-index="${m[0]}"]`).click()}, miss);
  await host.waitForTimeout(50);
  await host.evaluate((m)=>{document.querySelector(`#board .tile[data-index="${m[1]}"]`).click()}, miss);
  await host.waitForTimeout(100);
  console.log("miss mid", await snap(host), await snap(guest));
  await host.waitForTimeout(500);
  console.log("miss done", await snap(host), await snap(guest));
}
await browser.close(); server.close();
