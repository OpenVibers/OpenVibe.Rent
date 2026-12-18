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
const page = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>t</title><link rel="stylesheet" href="/housing.css"><style>body{margin:0;padding:16px;font:16px system-ui}</style></head><body><fieldset class="housing-kinds"><legend>Show</legend>${['Apartments','Homes','Senior','Accessible','Vouchers','New'].map((k,i)=>`<label class="housing-kind"><input type="checkbox" name="kind" value="${i}"><span>${k}</span></label>`).join('')}</fieldset></body></html>`;
const server = http.createServer((req,res)=>{ if(req.url==='/housing.css'){res.writeHead(200,{'content-type':'text/css'});return res.end(css);} res.writeHead(200,{'content-type':'text/html'});res.end(page); });
(async()=>{
 await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'rent-tap-')); const browser=await h.launch({tmpDir:tmp});
 try {
  const p=await h.openPage(browser,await browser.newContext(),{width:390,height:844});
  await p.goto(`http://127.0.0.1:${server.address().port}/`,{maxMs:8000});
  await p.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  const targets=await p.evaluate(`(() => { const label=document.querySelector('.housing-kind'); const box=label.getBoundingClientRect(); return JSON.stringify({ area:{left:box.left,right:box.right,top:box.top,bottom:box.bottom,w:box.width,h:box.height}, points:[[box.left+1,box.top+1],[box.right-1,box.top+1],[box.left+1,box.bottom-1],[box.right-1,box.bottom-1],[box.left+box.width/2,box.top+box.height/2]] }); })()`);
  const target=JSON.parse(targets);
  assert.ok(target.area.h >= 44 && target.area.w >= 44, `the full chip label is at least 44x44 (${target.area.w}x${target.area.h})`);
  const touch=async (x,y)=>{ await p.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]}); await p.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]}); };
  const r=[];
  for(const [x,y] of target.points){ await p.evaluate("document.querySelectorAll('.housing-kind input').forEach(i=>{i.checked=false})"); await touch(x,y); const checked=await p.evaluate("document.querySelector('.housing-kind input').checked"); r.push({x,y,checked}); }
  for(const x of r) assert.ok(x.checked,`${x.x},${x.y} edge touch did not select the checkbox`);
  await p.evaluate("document.querySelectorAll('.housing-kind input').forEach(i=>{i.checked=false})");
  const boxes=await p.evaluate("JSON.stringify([...document.querySelectorAll('.housing-kind')].slice(0,2).map(l=>{const r=l.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]}))");
  for(const [x,y] of JSON.parse(boxes)) await touch(x,y);
  const both=await p.evaluate("[...document.querySelectorAll('.housing-kind input')].slice(0,2).every(i=>i.checked)");
  assert.strictEqual(both,true,'two independent checkboxes stay selected after native touches');
  console.log('housing-kind-tap-chrome: 5/5 edge and centre taps select the radio at 390x844 (label '+Math.round(r.taps[0].x)+'..'+Math.round(r.taps[1].x)+')');
 } finally { await browser.close(); server.close(); fs.rmSync(tmp,{recursive:true,force:true}); }
})().catch(e=>{console.error(e);process.exit(1);});
