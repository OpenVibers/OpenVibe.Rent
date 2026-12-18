'use strict';
// UI note #1679/#2299: the 44px housing-kind chip must be a whole tap target, not just the visible pill.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const h = require('openvibe-shared/browser-harness');
if (process.env.OV_SKIP_BROWSER === '1' || !h.findChrome()) { console.log('housing-kind-tap-chrome: skipped (no Chrome)'); process.exit(0); }
const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'housing.css'), 'utf8');
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>t</title><link rel="stylesheet" href="/housing.css"><style>body{margin:0;padding:16px;font:16px system-ui}</style></head><body><fieldset class="housing-kinds"><legend>Show</legend>${['Apartments','Homes','Senior','Accessible','Vouchers','New'].map((k,i)=>`<label class="housing-kind"><input type="radio" name="kind" value="${i}"><span>${k}</span></label>`).join('')}</fieldset></body></html>`;
const server = http.createServer((req,res)=>{ if(req.url==='/housing.css'){res.writeHead(200,{'content-type':'text/css'});return res.end(css);} res.writeHead(200,{'content-type':'text/html'});res.end(page); });
(async()=>{
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'rent-tap-')); const browser=await h.launch({tmpDir:tmp});
 try {
  const p=await h.openPage(browser,await browser.newContext(),{width:390,height:844});
  await p.goto(`http://127.0.0.1:${server.address().port}/`,{maxMs:8000});
  const r=await p.evaluate(`(() => { const label=document.querySelector('.housing-kind'); const input=label.querySelector('input'); const box=label.getBoundingClientRect(); const pts=[[box.left+1,box.top+1],[box.right-1,box.top+1],[box.left+1,box.bottom-1],[box.right-1,box.bottom-1],[box.left+box.width/2,box.top+box.height/2]]; const area={left:box.left,right:box.right,top:box.top,bottom:box.bottom,w:box.width,h:box.height}; return { area, taps: pts.map(([x,y])=>{ const hit=document.elementFromPoint(x,y); input.checked=false; hit.click(); return {x,y,checked:input.checked,hit:hit.tagName+'.'+hit.className}; }) }; })()`);
  assert.ok(r.area.h >= 44 && r.area.w >= 44, `the full chip label is at least 44x44 (${r.area.w}x${r.area.h})`);
  for(const x of r.taps) assert.ok(x.checked,`${x.x},${x.y} edge tap did not select the radio (${x.hit})`);
  console.log('housing-kind-tap-chrome: 5/5 edge and centre taps select the radio at 390x844 (label '+Math.round(r.taps[0].x)+'..'+Math.round(r.taps[1].x)+')');
 } finally { await browser.close(); server.close(); fs.rmSync(tmp,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exit(1);});
