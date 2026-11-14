function createPasswordResetRateLimit({ now = Date.now, windowMs = 15 * 60 * 1000, max = 10 } = {}) {
    const hits = new Map();
    return (req, res, next) => {
        const timestamp = now();
        for (const [key, value] of hits) if (value.resetAt <= timestamp) hits.delete(key);
        if (hits.size > 10_000) {
            const oldest = [...hits.entries()].sort((a, b) => a[1].resetAt - b[1].resetAt).slice(0, hits.size - 5_000);
            for (const [key] of oldest) hits.delete(key);
        }
        const key = req.ip || req.socket?.remoteAddress || 'unknown';
        const current = hits.get(key);
        if (!current || current.resetAt <= timestamp) {
            hits.set(key, { count: 1, resetAt: timestamp + windowMs });
            return next();
        }
        if (current.count >= max) {
            return res.status(429).json({ success: false, message: 'Bạn đã gửi quá nhiều yêu cầu. Vui lòng thử lại sau.' });
        }
        current.count += 1;
        return next();
    };
}

module.exports = { createPasswordResetRateLimit };
