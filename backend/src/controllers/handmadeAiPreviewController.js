const { randomUUID } = require('node:crypto');
const { createHandmadeCloudflareImageService, MAX_PROMPT_LENGTH } = require('../services/handmadeCloudflareImageService');
const { createHandmadeAiGenerationQuota } = require('../services/handmadeAiGenerationQuota');
const previewStore = require('../services/handmadeAiPreviewStore');

const PRODUCT_TYPES = new Set(['Thú len', 'Móc khóa len', 'Hoa len', 'Túi len', 'Đồ trang trí len', 'Phụ kiện len']);
const WINDOW_MS = 24 * 60 * 60 * 1000;
const PRODUCT_TYPE_PROMPTS = {
    'Thú len': 'crocheted animal plush toy',
    'Móc khóa len': 'crocheted yarn keychain',
    'Hoa len': 'crocheted flower',
    'Túi len': 'crocheted bag',
    'Đồ trang trí len': 'crocheted yarn decoration',
    'Phụ kiện len': 'crocheted yarn accessory',
};
const VIETNAMESE_DESIGN_TERMS = [
    ['thú bông thỏ len', 'crocheted rabbit plush toy'], ['thú bông thỏ', 'rabbit plush toy'],
    ['móc khóa len', 'crocheted keychain'], ['túi len', 'crocheted bag'], ['móc tay', 'hand-crocheted'], ['móc thủ công', 'hand-crocheted'],
    ['váy yếm xanh nhạt', 'light-blue pinafore dress'], ['mặc váy yếm', 'wearing a pinafore dress'],
    ['thú bông', 'plush toy'], ['gấu bông', 'teddy bear plush'], ['khủng long', 'dinosaur'],
    ['cá voi', 'whale'], ['cá heo', 'dolphin'], ['thỏ len', 'crocheted rabbit'], ['gấu len', 'crocheted bear'],
    ['xanh dương nhạt', 'pale blue'], ['xanh lá nhạt', 'pale green'], ['trắng kem', 'cream-white'],
    ['hồng pastel', 'pastel pink'], ['hồng nhạt', 'pale pink'], ['nâu nhạt', 'light brown'],
    ['khăn quàng cổ', 'scarf'], ['khăn choàng', 'shawl'], ['quần short', 'shorts'],
    ['váy yếm', 'pinafore dress'], ['áo len', 'crocheted sweater'], ['mũ len', 'crocheted hat'],
    ['xanh nhạt', 'light blue'], ['xanh dương', 'blue'], ['xanh lá', 'green'], ['trắng', 'white'],
    ['đen', 'black'], ['kem', 'cream'], ['nâu', 'brown'], ['xám', 'gray'], ['đỏ', 'red'],
    ['hồng', 'pink'], ['tím', 'purple'], ['vàng', 'yellow'], ['cam', 'orange'], ['be', 'beige'],
    ['tai dài', 'long ears'], ['mắt đen', 'black eyes'], ['đầu to', 'large head'],
    ['đáng yêu', 'cute'], ['dễ thương', 'cute'], ['mềm mại', 'soft'], ['nhỏ nhắn', 'small'],
    ['búp bê', 'human doll'], ['thỏ', 'rabbit'], ['gấu', 'bear'], ['mèo', 'cat'], ['chó', 'dog'],
    ['vịt', 'duck'], ['ếch', 'frog'], ['heo', 'pig'], ['lợn', 'pig'], ['cừu', 'sheep'],
    ['voi', 'elephant'], ['cáo', 'fox'], ['ngựa', 'horse'], ['khỉ', 'monkey'], ['ong', 'bee'],
    ['hoa', 'flower'], ['túi xách', 'handbag'], ['ba lô', 'backpack'], ['nơ', 'bow'],
    ['giày', 'shoes'], ['mũ', 'hat'], ['váy', 'dress'], ['yếm', 'overalls'], ['áo', 'top'],
    ['quần', 'pants'], ['mặc', 'wearing'], ['đeo', 'wearing'], ['cầm', 'holding'],
    ['ngồi', 'sitting'], ['đứng', 'standing'], ['nằm', 'lying down'], ['màu', 'color'],
    ['có', 'with'], ['và', 'and'], ['không có', 'without'], ['không thêm', 'do not add'],
].sort(([left], [right]) => right.length - left.length);
const ANIMAL_PROMPTS = [
    ['thỏ', 'rabbit'], ['gấu', 'bear'], ['mèo', 'cat'], ['chó', 'dog'], ['vịt', 'duck'], ['ếch', 'frog'],
    ['heo', 'pig'], ['lợn', 'pig'], ['cừu', 'sheep'], ['voi', 'elephant'], ['cáo', 'fox'], ['ngựa', 'horse'],
    ['khỉ', 'monkey'], ['ong', 'bee'], ['khủng long', 'dinosaur'], ['cá voi', 'whale'], ['cá heo', 'dolphin'],
];

function includesVietnamesePhrase(text, phrase) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(?:^|[^\\p{L}])${escaped}(?=$|[^\\p{L}])`, 'u').test(text);
}

function replaceVietnamesePhrase(text, phrase, replacement) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return text.replace(new RegExp(`(^|[^\\p{L}])${escaped}(?=$|[^\\p{L}])`, 'gu'), (_match, boundary) => `${boundary}${replacement}`);
}

function translateHandmadeText(value) {
    let translated = String(value || '').normalize('NFC').toLocaleLowerCase('vi');
    for (const [vietnamese, english] of VIETNAMESE_DESIGN_TERMS) {
        translated = replaceVietnamesePhrase(translated, vietnamese, english);
    }
    return translated.replace(/\s+/g, ' ').replace(/\s+([,.!?])/g, '$1').trim();
}

function buildHandmadeImagePrompt({ description, productType, color = '', size = '' } = {}) {
    const normalizedDescription = String(description || '').normalize('NFC').toLocaleLowerCase('vi');
    const category = PRODUCT_TYPE_PROMPTS[productType] || 'handmade crochet item';
    const animal = productType === 'Thú len'
        ? ANIMAL_PROMPTS.filter(([term]) => includesVietnamesePhrase(normalizedDescription, term)).sort(([left], [right]) => normalizedDescription.indexOf(left) - normalizedDescription.indexOf(right))[0]?.[1]
        : '';
    const requirements = translateHandmadeText(description);
    const colorRequirement = translateHandmadeText(color);
    const sizeRequirement = translateHandmadeText(size);
    const intro = `Faithful product photo of one ${category}.`;
    const subject = animal ? `Main subject: ${animal}, not a human doll.` : '';
    const requirementLine = `Customer's required design details (translated from Vietnamese): `;
    const extras = [
        colorRequirement ? `Requested color: ${colorRequirement}.` : '',
        sizeRequirement ? `Requested size: ${sizeRequirement}.` : '',
    ].filter(Boolean);
    const rules = 'Preserve the exact product type, main subject, silhouette, colors, clothing, accessories, and every stated detail. Do not substitute, omit, or invent decorations, patterns, garments, characters, or props. Only camera angle and composition may vary across samples. Show hand-crocheted yarn fibers and visible crochet stitches, not knit, sewn cloth, or plastic. One complete item, simple neutral background, no text or watermark.';
    const prefix = `${intro}${subject ? ` ${subject}` : ''} ${requirementLine}`;
    const suffix = `${extras.length ? ` ${extras.join(' ')}` : ''} ${rules}`;
    const available = Math.max(1, MAX_PROMPT_LENGTH - prefix.length - suffix.length - 1);
    const detailText = requirements.length > available ? requirements.slice(0, available).trimEnd() : requirements;
    return `${prefix}${detailText}.${suffix}`;
}

function logRequest(req, stage, details = {}) {
    const code = typeof details.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(details.code) ? details.code : undefined;
    const diagnosticCode = typeof details.diagnosticCode === 'string' && /^[A-Z0-9_]{1,64}$/.test(details.diagnosticCode) ? details.diagnosticCode : undefined;
    const providerCode = Number.isInteger(details.providerCode) && details.providerCode >= 0 && details.providerCode <= 99999999
        ? details.providerCode
        : typeof details.providerCode === 'string' && /^\d{1,8}$/.test(details.providerCode) ? details.providerCode : undefined;
    const providerStage = typeof details.providerStage === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(details.providerStage) ? details.providerStage : undefined;
    const providerMessageHint = ['prompt_validation', 'steps_validation', 'model_configuration', 'account_permission', 'request_validation', 'unclassified'].includes(details.providerMessageHint) ? details.providerMessageHint : undefined;
    const errorCategory = ['quota', 'rate_limit', 'access', 'input', 'busy', 'timeout', 'network', 'provider', 'unknown'].includes(details.errorCategory) ? details.errorCategory : undefined;
    const validHttpStatus = (value) => Number.isInteger(value) && value >= 100 && value <= 599;
    console.info(JSON.stringify({
        event: 'handmade_ai',
        requestId: req.aiGenerationRequestId,
        timestamp: new Date().toISOString(),
        stage,
        elapsedMs: req.aiGenerationStartedAt ? Math.max(0, Date.now() - req.aiGenerationStartedAt) : undefined,
        ...(code ? { code } : {}),
        ...(validHttpStatus(details.httpStatus) ? { httpStatus: details.httpStatus } : {}),
        ...(validHttpStatus(details.providerHttpStatus) ? { providerHttpStatus: details.providerHttpStatus } : {}),
        ...(providerStage ? { providerStage } : {}),
        ...(diagnosticCode ? { diagnosticCode } : {}),
        ...(errorCategory ? { errorCategory } : {}),
        ...(providerCode !== undefined ? { providerCode } : {}),
        ...(providerMessageHint ? { providerMessageHint } : {}),
        ...(Number.isInteger(details.count) ? { count: details.count } : {}),
    }));
}

function createImageGenerationGate({ env = process.env, now = Date.now, quotaStore } = {}) {
    const quota = quotaStore || createHandmadeAiGenerationQuota({ now });
    const active = new Set();
    let siteBusy = false;
    return function imageGenerationGate(req, res, next) {
        const userId = String(req.user?.id || '');
        if (!userId) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Vui lòng đăng nhập để tạo mẫu AI.' });
        if (env.HANDMADE_AI_ENABLED !== 'true') return res.status(403).json({ success: false, code: 'AI_GENERATION_DISABLED', message: 'Tạo ảnh AI đang tắt trên máy chủ.' });
        if (String(env.HANDMADE_AI_PROVIDER || '').toLowerCase() !== 'cloudflare-workers-ai') return res.status(503).json({ success: false, code: 'AI_PROVIDER_NOT_CONFIGURED', message: 'Chưa cấu hình Cloudflare Workers AI làm dịch vụ tạo ảnh.' });
        if (env.HANDMADE_AI_QUOTA_APPROVED !== 'true') return res.status(403).json({ success: false, code: 'AI_QUOTA_APPROVAL_REQUIRED', message: 'Chưa bật rõ ràng quyền dùng hạn mức Cloudflare Workers AI trên backend.' });
        if (!/^[a-f\d]{32}$/i.test(String(env.CLOUDFLARE_ACCOUNT_ID || '').trim()) || !String(env.CLOUDFLARE_API_TOKEN || '').trim()) return res.status(503).json({ success: false, code: 'AI_CLOUDFLARE_CONFIG_REQUIRED', message: 'Cấu hình Cloudflare Workers AI chưa đầy đủ trên máy chủ.' });
        const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
        const productType = typeof req.body?.product_type === 'string' ? req.body.product_type.trim() : '';
        if (!description) return res.status(400).json({ success: false, code: 'AI_PROMPT_REQUIRED', message: 'Nhập mô tả ý tưởng trước khi tạo mẫu.' });
        if (description.length > 2000) return res.status(400).json({ success: false, code: 'AI_PROMPT_TOO_LONG', message: 'Mô tả ý tưởng tối đa 2.000 ký tự.' });
        if (!PRODUCT_TYPES.has(productType)) return res.status(400).json({ success: false, code: 'AI_PRODUCT_TYPE_INVALID', message: 'Vui lòng chọn đúng loại sản phẩm handmade.' });
        const timestamp = now();
        let quotaStatus;
        try { quotaStatus = quota.status(userId, timestamp); }
        catch (error) {
            console.error('Handmade AI quota state error:', error.message);
            return res.status(503).json({ success: false, code: 'AI_QUOTA_STATE_UNAVAILABLE', message: 'Không thể kiểm tra giới hạn lượt tạo an toàn. Vui lòng thử lại sau.' });
        }
        if (!quotaStatus.allowed) {
            res.set('Retry-After', String(Math.max(1, quotaStatus.retryAfterSeconds)));
            const message = quotaStatus.code === 'AI_GENERATION_LIMIT'
                ? 'Bạn đã dùng đủ 3 lượt tạo mẫu AI trong 24 giờ gần đây. Vui lòng thử lại khi có lượt mới.'
                : quotaStatus.code === 'AI_GENERATION_BUSY'
                    ? 'Lượt tạo trước vẫn đang được xử lý. Vui lòng đợi trước khi thử lại.'
                : 'Lượt trước chưa tạo được ảnh. Vui lòng đợi 5 phút rồi thử lại để tránh tiêu hao hạn mức dịch vụ AI.';
            return res.status(429).json({ success: false, code: quotaStatus.code, message, quota: quotaSummary(quotaStatus) });
        }
        if (siteBusy || active.has(userId)) {
            res.set('Retry-After', '30');
            return res.status(429).json({ success: false, code: 'AI_GENERATION_BUSY', message: 'Đang có lượt tạo ảnh chạy. Vui lòng đợi hoàn tất trước khi tạo tiếp.' });
        }
        try {
            const reservation = quota.reserve(userId, timestamp);
            if (!reservation.allowed) {
                res.set('Retry-After', String(Math.max(1, reservation.retryAfterSeconds)));
                return res.status(429).json({ success: false, code: reservation.code, message: 'Lượt tạo vừa thay đổi trạng thái. Vui lòng thử lại sau.', quota: quotaSummary(reservation) });
            }
        } catch (error) {
            console.error('Handmade AI quota reservation error:', error.message);
            return res.status(503).json({ success: false, code: 'AI_QUOTA_STATE_UNAVAILABLE', message: 'Không thể ghi nhận lượt tạo an toàn. Chưa gửi yêu cầu tới dịch vụ tạo ảnh.' });
        }
        req.aiGenerationRequestId = randomUUID();
        req.aiGenerationStartedAt = Date.now();
        logRequest(req, 'request-start');
        active.add(userId);
        siteBusy = true;
        let completed = false;
        req.finishAiGeneration = (succeeded) => {
            if (!completed) {
                try { quota.finish(userId, succeeded, now()); }
                catch (error) { console.error('Handmade AI quota completion error:', error.message); }
                completed = true;
            }
            active.delete(userId);
            siteBusy = false;
        };
        req.releaseAiGenerationLock = () => req.finishAiGeneration(false);
        return next();
    };
}

function quotaSummary(status = {}) {
    return {
        used: Number.isInteger(status.successCount) ? status.successCount : 0,
        remaining: Number.isInteger(status.remaining) ? status.remaining : 3,
        max: Number.isInteger(status.max) ? status.max : 3,
        windowHours: 24,
        ...(Number.isFinite(status.retryAfterSeconds) ? { retryAfterSeconds: status.retryAfterSeconds } : {}),
    };
}

function createHandmadeAiQuotaStatusController({ quotaStore = createHandmadeAiGenerationQuota() } = {}) {
    return function getHandmadeAiQuotaStatus(req, res) {
        res.set('Cache-Control', 'no-store');
        if (!req.user || req.user.role !== 'customer') {
            return res.status(req.user ? 403 : 401).json({ success: false, code: req.user ? 'CUSTOMER_ONLY' : 'AUTH_REQUIRED', message: 'Tính năng này chỉ dành cho khách hàng đã đăng nhập.' });
        }
        try {
            const status = quotaStore.status(String(req.user.id), Date.now());
            return res.status(200).json({ success: true, data: quotaSummary(status) });
        } catch {
            return res.status(503).json({ success: false, code: 'AI_QUOTA_STATE_UNAVAILABLE', message: 'Chưa thể đọc số lượt tạo AI lúc này.' });
        }
    };
}

function buildReferencePromptDescription({ description, productType, color = '', size = '' } = {}) {
    const details = [
        `Product type: ${String(productType || '').trim()}`,
        String(color || '').trim() ? `Requested color: ${String(color).trim().slice(0, 120)}` : '',
        String(size || '').trim() ? `Requested size: ${String(size).trim().slice(0, 120)}` : '',
    ].filter(Boolean).join('. ');
    const suffix = details ? `. ${details}` : '';
    const descriptionBudget = Math.max(1, 700 - suffix.length);
    const shortDescription = String(description || '').normalize('NFC').trim().slice(0, descriptionBudget).trimEnd();
    return `${shortDescription}${suffix}`.slice(0, 700);
}

function createHandmadeAiPreviewController({ imageService = createHandmadeCloudflareImageService(), referenceImageService, store = previewStore, env = process.env } = {}) {
    return async function createHandmadeAiPreview(req, res) {
        res.set('Cache-Control', 'no-store');
        try {
            if (!req.user || req.user.role !== 'customer') {
                return res.status(req.user ? 403 : 401).json({ success: false, code: req.user ? 'CUSTOMER_ONLY' : 'AUTH_REQUIRED', message: 'Tính năng này chỉ dành cho khách hàng đã đăng nhập.' });
            }
            const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
            const productType = typeof req.body?.product_type === 'string' ? req.body.product_type.trim() : '';
            if (!description) return res.status(400).json({ success: false, code: 'AI_PROMPT_REQUIRED', message: 'Nhập mô tả ý tưởng trước khi tạo mẫu.' });
            if (description.length > 2000) return res.status(400).json({ success: false, code: 'AI_PROMPT_TOO_LONG', message: 'Mô tả ý tưởng tối đa 2.000 ký tự.' });
            if (!PRODUCT_TYPES.has(productType)) return res.status(400).json({ success: false, code: 'AI_PRODUCT_TYPE_INVALID', message: 'Vui lòng chọn đúng loại sản phẩm handmade.' });
            let result;
            if (req.file) {
                const { validateReferenceImage } = require('../services/handmadeCloudflareKleinTestService');
                validateReferenceImage(req.file);
                const referenceDescription = buildReferencePromptDescription({
                    description,
                    productType,
                    color: req.body?.color,
                    size: req.body?.size,
                });
                const service = referenceImageService || require('../services/handmadeCloudflareKleinTestService')
                    .createHandmadeCloudflareKleinImageService({ env });
                const generated = await service.generate({
                    description: referenceDescription,
                    referenceImage: req.file,
                    requestId: req.aiGenerationRequestId,
                });
                result = {
                    ...generated,
                    items: generated.outputs,
                };
            } else {
                const prompt = buildHandmadeImagePrompt({ description, productType, color: req.body?.color, size: req.body?.size });
                result = await imageService.generate({ prompt, count: 3, requestId: req.aiGenerationRequestId });
            }
            if (!Array.isArray(result?.items) || result.items.length < 1 || result.items.length > 3) {
                throw Object.assign(new Error('Dịch vụ tạo ảnh không trả về ảnh hợp lệ. Lượt này chưa được tính là tạo thành công.'), { code: 'AI_INVALID_RESPONSE', status: 502 });
            }
            logRequest(req, 'preview-save-start', { count: result.items.length });
            let saved;
            try {
                saved = await store.savePreview(req.user.id, result.items);
                if (typeof saved?.id !== 'string' || !saved.id || !Array.isArray(saved.options) || saved.options.length < 1 || saved.options.length > 3) {
                    throw new Error('Preview store did not persist a selectable image.');
                }
            }
            catch {
                logRequest(req, 'preview-save-failed', { code: 'AI_PREVIEW_SAVE_FAILED' });
                throw Object.assign(new Error('Không thể lưu ảnh mẫu vào máy chủ. Hãy thử lại sau cooldown.'), { code: 'AI_PREVIEW_SAVE_FAILED', status: 503 });
            }
            logRequest(req, 'preview-save-success', { count: saved.options.length });
            req.finishAiGeneration?.(true);
            logRequest(req, 'request-complete', { httpStatus: 201, count: saved.options.length, ...(result.code ? { code: result.code } : {}) });
            return res.status(201).json({
                success: true,
                data: { preview_id: saved.id, options: saved.options, partial: result.partial, message: result.message },
                message: result.partial
                    ? `Đã tạo ${saved.options.length} mẫu; lượt tiếp theo dừng${result.message ? `: ${result.message}` : ' do giới hạn dịch vụ'}. Bạn vẫn có thể chọn một mẫu.`
                    : 'Đã tạo mẫu AI. Hãy chọn một mẫu để đính kèm yêu cầu.',
            });
        } catch (error) {
            let code = typeof error.code === 'string' && /^AI_[A-Z0-9_]{1,58}$/.test(error.code) ? error.code : 'AI_GENERATION_FAILED';
            let message = error.message;
            if (code === 'AI_TIMEOUT' || /aborted due to timeout/i.test(String(message || ''))) {
                code = 'AI_PROVIDER_TIMEOUT';
                message = 'Dịch vụ tạo ảnh quá thời gian chờ. Vui lòng đợi cooldown rồi thử lại.';
            }
            const status = [400, 403, 422, 429, 502, 503, 504].includes(error.status) ? error.status : 502;
            logRequest(req, 'request-failed', {
                code,
                httpStatus: status,
                providerHttpStatus: error.providerHttpStatus,
                providerStage: error.providerStage,
                diagnosticCode: error.diagnosticCode,
                errorCategory: error.errorCategory,
                providerCode: error.providerCode,
                providerMessageHint: error.providerMessageHint,
            });
            return res.status(status).json({
                success: false,
                code,
                message: message || 'Không thể tạo mẫu AI lúc này. Vui lòng thử lại sau cooldown.',
            });
        } finally {
            req.releaseAiGenerationLock?.();
        }
    };
}

module.exports = {
    WINDOW_MS,
    PRODUCT_TYPES,
    translateHandmadeText,
    buildHandmadeImagePrompt,
    buildReferencePromptDescription,
    createImageGenerationGate,
    createHandmadeAiQuotaStatusController,
    createHandmadeAiPreviewController,
};
