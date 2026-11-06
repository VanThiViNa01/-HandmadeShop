const path = require('node:path');
const formats = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };
function imageMetadataMatches(mimetype, name) {
    return formats[path.extname(name || '').toLowerCase()] === mimetype && Boolean(mimetype);
}
function png(buffer) {
    if (buffer.length < 45 || !buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return false;
    let offset = 8, header = false, pixels = false;
    while (offset + 12 <= buffer.length) {
        const length = buffer.readUInt32BE(offset);
        if (length > buffer.length - offset - 12) return false;
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        if (!header) {
            if (type !== 'IHDR' || length !== 13 || !buffer.readUInt32BE(offset + 8) || !buffer.readUInt32BE(offset + 12)) return false;
            header = true;
        } else if (type === 'IHDR') return false;
        // Check chunk CRCs as well as the container boundaries.
        let crc = 0xffffffff;
        for (let i = offset + 4; i < offset + 8 + length; i++) {
            crc ^= buffer[i];
            for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
        }
        if (((crc ^ 0xffffffff) >>> 0) !== buffer.readUInt32BE(offset + 8 + length)) return false;
        if (type === 'IDAT' && length > 0) pixels = true;
        offset += length + 12;
        if (type === 'IEND') return length === 0 && pixels && offset === buffer.length;
    }
    return false;
}
function jpeg(buffer) {
    if (buffer.length < 4 || buffer.readUInt16BE(0) !== 0xffd8 || buffer.readUInt16BE(buffer.length - 2) !== 0xffd9) return false;
    let offset = 2, frame = false;
    const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    while (offset + 4 <= buffer.length) {
        if (buffer[offset++] !== 0xff) return false;
        while (buffer[offset] === 0xff) offset++;
        const marker = buffer[offset++];
        if (offset + 2 > buffer.length) return false;
        const length = buffer.readUInt16BE(offset);
        if (length < 2 || offset + length > buffer.length - 2) return false;
        if (frameMarkers.has(marker)) {
            if (length < 8 || !buffer.readUInt16BE(offset + 3) || !buffer.readUInt16BE(offset + 5)) return false;
            frame = true;
        }
        if (marker === 0xda) return frame && length >= 6 && offset + length < buffer.length - 2;
        offset += length;
    }
    return false;
}
function webp(buffer, allowAnimation = true) {
    if (buffer.length < 20 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP'
        || buffer.readUInt32LE(4) + 8 !== buffer.length) return false;
    let offset = 12, image = false;
    while (offset + 8 <= buffer.length) {
        const type = buffer.toString('ascii', offset, offset + 4);
        const length = buffer.readUInt32LE(offset + 4);
        const end = offset + 8 + length;
        if (end > buffer.length) return false;
        const data = buffer.subarray(offset + 8, end);
        if (type === 'VP8 ') {
            if (length < 10 || !data.subarray(3, 6).equals(Buffer.from('9d012a', 'hex'))
                || !(data.readUInt16LE(6) & 0x3fff) || !(data.readUInt16LE(8) & 0x3fff)) return false;
            image = true;
        } else if (type === 'VP8L') {
            if (length < 5 || data[0] !== 0x2f) return false;
            image = true;
        } else if (type === 'ANMF') {
            if (!allowAnimation || length < 24) return false;
            // Animated frames contain their own VP8/VP8L chunks after the 16-byte frame header.
            const frame = data.subarray(16);
            const nested = Buffer.alloc(12 + frame.length);
            nested.write('RIFF'); nested.writeUInt32LE(nested.length - 8, 4); nested.write('WEBP', 8); frame.copy(nested, 12);
            if (!webp(nested, false)) return false;
            image = true;
        }
        offset = end + (length % 2);
    }
    return image && offset === buffer.length;
}
function validateImageContent(buffer, mimetype, name) {
    if (!Buffer.isBuffer(buffer) || !imageMetadataMatches(mimetype, name)) return false;
    if (mimetype === 'image/png') return png(buffer);
    if (mimetype === 'image/jpeg') return jpeg(buffer);
    if (mimetype === 'image/webp') return webp(buffer);
    return false;
}
module.exports = { imageMetadataMatches, validateImageContent };
