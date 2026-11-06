// Fixed, self-authored vector DEMO assets. No uploads, AI provider or external URLs.
const fs = require('node:fs'), path = require('node:path');
const catalog = Object.freeze([
    { name: 'peach-bag.svg', title: 'DEMO 1 — Túi len màu đào', description: 'Mẫu minh họa DEMO: túi len màu đào, quai tròn và họa tiết đan đơn giản.' },
    { name: 'lavender-bag.svg', title: 'DEMO 2 — Túi len tím nhạt', description: 'Mẫu minh họa DEMO: túi len tím nhạt, quai tròn và điểm nhấn hình hoa.' },
    { name: 'mint-bag.svg', title: 'DEMO 3 — Túi len xanh bạc hà', description: 'Mẫu minh họa DEMO: túi len xanh bạc hà, quai tròn và dải trang trí.' },
].map(item => Object.freeze({ ...item, imageUrl: '/api/custom-requests/v2/demo-assets/' + item.name, source: 'DEMO' })));
const directory = path.resolve(__dirname, '../../public/handmade-demo');
function asset(name) {
    const item = catalog.find(item => item.name === name);
    if (!item) return null;
    return { item, content: fs.readFileSync(path.join(directory, item.name), 'utf8') };
}
function verifyAssets() {
    for (const item of catalog) {
        const { content } = asset(item.name);
        if (!content.includes('<svg') || !content.includes('DEMO') || /<script|\bon\w+\s*=|(?:href|src)\s*=|<!DOCTYPE|<foreignObject/i.test(content)) throw new Error('Invalid controlled DEMO asset');
    }
    return catalog;
}
module.exports = { catalog, asset, verifyAssets };
