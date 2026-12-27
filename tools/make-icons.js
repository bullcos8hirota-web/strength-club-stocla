// icons/icon.svg から PNG のアイコン（192・512・apple-touch-icon 180）を作る。
// 使い方: npm run icons （Playwright の Chromium で描く。外へは通信しない）
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const ICONS = path.resolve(__dirname, '..', 'icons');
const SIZES = [['icon-192.png', 192], ['icon-512.png', 512], ['apple-touch-icon.png', 180]];

(async () => {
  const svg = fs.readFileSync(path.join(ICONS, 'icon.svg'), 'utf8');
  const browser = await chromium.launch();
  try {
    for (const [name, size] of SIZES) {
      const page = await browser.newPage({ viewport: { width: size, height: size } });
      await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`);
      await page.screenshot({ path: path.join(ICONS, name), clip: { x: 0, y: 0, width: size, height: size } });
      await page.close();
      console.log(`${name} ${size}x${size}`);
    }
  } finally {
    await browser.close();
  }
})();
