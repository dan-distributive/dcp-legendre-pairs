#!/usr/bin/env node
/* Run test_gpu.html in headless Chrome with WebGPU.
 *   python3 -m http.server 8767 --bind 127.0.0.1   (from this directory)
 *   NODE_PATH=<dir with puppeteer-core> node test_gpu.js [117|153]
 */
"use strict";
const puppeteer = require("puppeteer-core");
(async () => {
  const browser = await puppeteer.launch({ executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true, args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan,WebGPU", "--use-angle=metal", "--no-sandbox"], protocolTimeout: 0 });
  const page = await browser.newPage(); let result = null;
  page.on("console", m => { const t = m.text(); console.log(t); if (t.startsWith("RESULT ")) result = t.slice(7); });
  page.on("pageerror", e => console.log("pageerror", e.message));
  await page.goto("http://127.0.0.1:8767/test_gpu.html" + (process.argv[2] ? "?only=" + process.argv[2] : ""));
  const deadline = Date.now() + 40 * 60 * 1000;
  while (!result && Date.now() < deadline) await new Promise(r => setTimeout(r, 500));
  await browser.close(); process.exit(result === "PASS" ? 0 : 1);
})().catch(e => { console.error(e); process.exit(2); });
