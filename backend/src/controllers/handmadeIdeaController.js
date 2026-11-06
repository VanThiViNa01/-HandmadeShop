const { createHandmadeIdeaAiService } = require('../services/handmadeIdeaAiService');

const MAX_IDEA_LENGTH = 2000;
const WINDOW_MS = 60 * 1000;
const REQUESTS_PER_WINDOW = 5;

function customerOnly(req, res, next) {
    if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Vui lòng đăng nhập để sử dụng tính năng này.' });
    if (req.user.role !== 'customer') return res.status(403).json({ success: false, code: 'CUSTOMER_ONLY', message: 'Tính năng này chỉ dành cho khách hàng.' });
    return next();
}

function createIdeaRateLimit({ now = Date.now, limit = REQUESTS_PER_WINDOW, windowMs = WINDOW_MS, maxEntries = 10000 } = {}) {
    const buckets = new Map();
    return function ideaRateLimit(req, res, next) {
        const userId = req.user?.id;
        if (!userId) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Vui lòng đăng nhập để sử dụng tính năng này.' });
        const key = String(userId);
        const time = now();
        let bucket = buckets.get(key);

        if (!bucket || time >= bucket.resetAt) {
            if (!bucket && buckets.size >= maxEntries) {
                for (const [entryKey, entry] of buckets) if (time >= entry.resetAt) buckets.delete(entryKey);
                if (buckets.size >= maxEntries) {
                    res.set('Retry-After', '60');
                    return res.status(503).json({ success: false, code: 'AI_RATE_LIMIT_BUSY', message: 'Tính năng AI đang bận. Vui lòng thử lại sau.' });
                }
            }
            bucket = { count: 0, resetAt: time + windowMs };
            buckets.set(key, bucket);
        }

        if (bucket.count >= limit) {
            res.set('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - time) / 1000))));
            return res.status(429).json({ success: false, code: 'AI_RATE_LIMITED', message: 'Bạn đã dùng hết lượt phân tích tạm thời. Vui lòng thử lại sau.' });
        }
        bucket.count += 1;
        return next();
    };
}

function createHandmadeIdeaAnalysisHandler({ analyzeIdea = createHandmadeIdeaAiService(), maxLength = MAX_IDEA_LENGTH } = {}) {
    return async function analyzeHandmadeIdea(req, res) {
        res.set('Cache-Control', 'no-store');
        if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Vui lòng đăng nhập để sử dụng tính năng này.' });
        if (req.user.role !== 'customer') return res.status(403).json({ success: false, code: 'CUSTOMER_ONLY', message: 'Tính năng này chỉ dành cho khách hàng.' });

        const idea = typeof req.body?.idea === 'string' ? req.body.idea.trim() : '';
        if (!idea) return res.status(400).json({ success: false, code: 'IDEA_REQUIRED', message: 'Vui lòng nhập mô tả ý tưởng.' });
        if (idea.length > maxLength) return res.status(400).json({ success: false, code: 'IDEA_TOO_LONG', message: `Mô tả tối đa ${maxLength} ký tự.` });

        try {
            const suggestions = await analyzeIdea(idea);
            return res.json({ success: true, data: suggestions });
        } catch (error) {
            const status = [429, 503].includes(error.status) ? error.status : 502;
            return res.status(status).json({
                success: false,
                code: error.code || 'AI_ANALYSIS_FAILED',
                message: error.status ? error.message : 'Không thể phân tích lúc này. Bạn vẫn có thể điền form thủ công.',
            });
        }
    };
}

const ideaRateLimit = createIdeaRateLimit();
const analyzeHandmadeIdea = createHandmadeIdeaAnalysisHandler();

module.exports = {
    MAX_IDEA_LENGTH,
    customerOnly,
    createIdeaRateLimit,
    createHandmadeIdeaAnalysisHandler,
    ideaRateLimit,
    analyzeHandmadeIdea,
};
