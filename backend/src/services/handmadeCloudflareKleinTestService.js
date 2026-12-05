const { randomUUID } = require('node:crypto');
const { validateImageContent } = require('../utils/imageValidation');
const { translateHandmadeText, DESIGN_VARIATIONS } = require('../controllers/handmadeAiPreviewController');

const MODEL = '@cf/black-forest-labs/flux-2-klein-4b';
const API_ORIGIN = 'https://api.cloudflare.com/client/v4';
const MAX_PROMPT_LENGTH = 700;
const MAX_REFERENCE_BYTES = 5 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
const OUTPUT_SIZE = 1024;
const INPUT_TILE_USD = 0.000059;
const OUTPUT_TILE_USD = 0.000287;
const OUTPUT_TILES = 4;
const ESTIMATED_USD_PER_IMAGE = INPUT_TILE_USD + OUTPUT_TILE_USD * OUTPUT_TILES;
const ESTIMATED_VND_PER_USD = 30000;
const VARIATIONS = DESIGN_VARIATIONS;

function errorWith(code, status, message, details = {}) {
    return Object.assign(new Error(message), { code, status, ...details });
}

function jpegDimensions(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 4 || buffer[0] !== 0xff || buffer[1] !== 0xd8) return null;
    const frameMarkers = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    let offset = 2;
    while (offset + 4 < buffer.length) {
        if (buffer[offset++] !== 0xff) return null;
        while (buffer[offset] === 0xff) offset += 1;
        const marker = buffer[offset++];
        if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) continue;
        if (offset + 2 > buffer.length) return null;
        const length = buffer.readUInt16BE(offset);
        if (length < 2 || offset + length > buffer.length) return null;
        if (frameMarkers.has(marker)) {
            if (length < 7) return null;
            return { width: buffer.readUInt16BE(offset + 5), height: buffer.readUInt16BE(offset + 3) };
        }
        if (marker === 0xda) return null;
        offset += length;
    }
    return null;
}

function validateReferenceImage(file) {
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length < 1 || file.buffer.length > MAX_REFERENCE_BYTES) {
        throw errorWith('AI_REFERENCE_INVALID', 400, 'Ảnh tham khảo không hợp lệ hoặc vượt quá 5MB.');
    }
    if (file.mimetype !== 'image/jpeg' || !validateImageContent(file.buffer, file.mimetype, 'reference.jpg')) {
        throw errorWith('AI_REFERENCE_RESIZE_REQUIRED', 400, 'Ảnh cần được thu nhỏ ở trình duyệt trước khi gửi tạo mẫu AI.');
    }
    const dimensions = jpegDimensions(file.buffer);
    if (!dimensions || dimensions.width < 1 || dimensions.height < 1 || dimensions.width >= 512 || dimensions.height >= 512) {
        throw errorWith('AI_REFERENCE_RESIZE_REQUIRED', 400, 'Bản ảnh gửi AI phải nhỏ hơn 512×512 pixel.');
    }
    return dimensions;
}

function buildVariantPrompts(description) {
    const normalized = String(description || '').normalize('NFC').trim();
    if (!normalized || normalized.length > MAX_PROMPT_LENGTH) throw errorWith('AI_PROMPT_INVALID', 400, 'Mô tả phải dài từ 1 đến 700 ký tự.');
    const translated = translateHandmadeText(normalized);
    const rules = 'Create one handmade crochet concept. All written customer requirements are mandatory and are the source of truth; the reference image is secondary and may guide silhouette, construction, and stitch style only. If image and text differ, follow the text. Preserve each named part, its exact color, shape, material, and count; never substitute a color or omit a feature. Vary only details the customer did not specify. Show visible yarn fibers and crochet stitches, neutral product-photo background, no text or watermark.';
    return VARIATIONS.map((variation, index) => {
        const prompt = `${rules} Exact customer request in Vietnamese: “${normalized}”. English interpretation of the same required details: “${translated}”. ${variation}`;
        return { index, prompt };
    });
}

async function readResponseLimited(response) {
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_OUTPUT_BYTES) throw errorWith('AI_OUTPUT_TOO_LARGE', 502, 'Ảnh trả về vượt giới hạn an toàn.');
    if (!response.body) {
        const body = Buffer.from(await response.arrayBuffer());
        if (body.length > MAX_OUTPUT_BYTES) throw errorWith('AI_OUTPUT_TOO_LARGE', 502, 'Ảnh trả về vượt giới hạn an toàn.');
        return body;
    }

    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_OUTPUT_BYTES) {
            await reader.cancel().catch(() => {});
            throw errorWith('AI_OUTPUT_TOO_LARGE', 502, 'Ảnh trả về vượt giới hạn an toàn.');
        }
        chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
}

function providerError(response, payload) {
    const first = Array.isArray(payload?.errors) ? payload.errors[0] : payload?.error;
    const providerCode = first && /^\d{1,8}$/.test(String(first.code ?? '')) ? String(first.code) : '';
    const status = response.status;
    const details = {
        providerHttpStatus: status,
        ...(providerCode ? { providerCode } : {}),
    };
    if (status === 401 && providerCode === '10000') {
        return errorWith('AI_PROVIDER_ACCESS', 503, 'Cloudflare đã nhận yêu cầu nhưng API Token thiếu quyền Workers AI cần thiết cho model này.', {
            ...details,
            diagnosticCode: 'CLOUDFLARE_TOKEN_SCOPE_REQUIRED',
            errorCategory: 'access',
        });
    }
    if (status === 401 || providerCode === '6003' || providerCode === '1000') {
        return errorWith('AI_PROVIDER_AUTH_FAILED', 503, 'Cloudflare không chấp nhận API Token. Hãy kiểm tra Token còn hiệu lực và đúng tài khoản.', {
            ...details,
            diagnosticCode: 'CLOUDFLARE_TOKEN_REJECTED',
            errorCategory: 'access',
        });
    }
    if (status === 403 && providerCode === '5035') {
        return errorWith('AI_MODEL_PLAN_REQUIRED', 503, 'Tài khoản Cloudflare hiện không được phép sử dụng model tạo ảnh này.', {
            ...details,
            diagnosticCode: 'CLOUDFLARE_MODEL_PLAN_REQUIRED',
            errorCategory: 'access',
        });
    }
    if (status === 403) {
        return errorWith('AI_PROVIDER_ACCESS', 503, 'API Token đã được nhận diện nhưng thiếu quyền Workers AI hoặc quyền truy cập model.', {
            ...details,
            diagnosticCode: 'CLOUDFLARE_ACCESS_DENIED',
            errorCategory: 'access',
        });
    }
    if (status === 429 || providerCode === '3036') return errorWith('AI_PROVIDER_LIMIT', 429, 'Cloudflare đang giới hạn lượt AI. Vui lòng thử lại vào ngày khác.', { ...details, diagnosticCode: 'CLOUDFLARE_DAILY_QUOTA', errorCategory: 'quota' });
    if (status === 408 || status === 504) return errorWith('AI_PROVIDER_TIMEOUT', 504, 'Cloudflare tạo ảnh quá thời gian chờ.', { ...details, diagnosticCode: 'CLOUDFLARE_TIMEOUT', errorCategory: 'timeout' });
    if (status >= 500) return errorWith('AI_PROVIDER_UNAVAILABLE', 503, 'Cloudflare AI tạm thời không khả dụng.', { ...details, diagnosticCode: 'CLOUDFLARE_PROVIDER_ERROR', errorCategory: 'provider' });
    if (status === 400) return errorWith('AI_PROVIDER_REJECTED', 502, 'Cloudflare từ chối định dạng hoặc dữ liệu tạo ảnh.', { ...details, diagnosticCode: 'CLOUDFLARE_BAD_REQUEST', errorCategory: 'input' });
    return errorWith('AI_PROVIDER_FAILED', 502, 'Không thể tạo ảnh thử nghiệm lúc này.', { ...details, diagnosticCode: 'CLOUDFLARE_UNKNOWN_ERROR', errorCategory: 'unknown' });
}

function createHandmadeCloudflareKleinImageService({ env = process.env, fetchImpl = globalThis.fetch, timeoutMs = 90000 } = {}) {
    async function generate({ description, referenceImage, requestId = randomUUID() } = {}) {
        const accountId = String(env.CLOUDFLARE_ACCOUNT_ID || '').trim();
        const token = String(env.CLOUDFLARE_API_TOKEN || '').trim();
        if (!/^[a-f\d]{32}$/i.test(accountId) || !token) throw errorWith('AI_PROVIDER_NOT_CONFIGURED', 503, 'Cloudflare AI chưa được cấu hình trên máy chủ.');
        validateReferenceImage(referenceImage);
        const variants = buildVariantPrompts(description);
        const outputs = [];
        let failure = null;
        let attempts = 0;
        for (const variant of variants) {
            const form = new FormData();
            form.append('prompt', variant.prompt);
            form.append('width', String(OUTPUT_SIZE));
            form.append('height', String(OUTPUT_SIZE));
            form.append('seed', String(Math.floor(Math.random() * 2147483647)));
            form.append('input_image_0', new Blob([referenceImage.buffer], { type: 'image/jpeg' }), 'reference.jpg');
            attempts += 1;
            try {
                const response = await fetchImpl(`${API_ORIGIN}/accounts/${accountId}/ai/run/${MODEL}`, {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, image/png, image/jpeg, image/webp' },
                    body: form,
                    signal: AbortSignal.timeout(timeoutMs),
                });
                const contentType = String(response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
                const body = await readResponseLimited(response);
                if (!response.ok) {
                    let payload = null;
                    try { payload = JSON.parse(body.toString('utf8')); } catch { /* Do not surface raw provider body. */ }
                    throw providerError(response, payload);
                }
                const decoded = require('./handmadeCloudflareImageService').decodeImage(body, contentType, MAX_OUTPUT_BYTES);
                outputs.push({ ...decoded, index: variant.index });
            } catch (error) {
                failure = error?.code?.startsWith?.('AI_') ? error : error?.name === 'TimeoutError' || error?.name === 'AbortError'
                    ? errorWith('AI_PROVIDER_TIMEOUT', 504, 'Cloudflare tạo ảnh quá thời gian chờ.')
                    : errorWith('AI_PROVIDER_FAILED', 502, 'Không kết nối được dịch vụ tạo ảnh thử nghiệm.');
                if (outputs.length === 0) {
                    failure.attempts = attempts;
                    failure.estimatedCostUsd = Number((attempts * ESTIMATED_USD_PER_IMAGE).toFixed(8));
                    failure.estimatedCostVnd = Math.ceil(attempts * ESTIMATED_USD_PER_IMAGE * ESTIMATED_VND_PER_USD);
                    throw failure;
                }
                break;
            }
        }
        return {
            outputs,
            partial: outputs.length < variants.length,
            failure: failure ? { code: failure.code, message: failure.message } : null,
            attempts,
            estimatedCostUsd: Number((attempts * ESTIMATED_USD_PER_IMAGE).toFixed(8)),
            estimatedCostVnd: Math.ceil(attempts * ESTIMATED_USD_PER_IMAGE * ESTIMATED_VND_PER_USD),
        };
    }

    return { generate };
}

function createHandmadeCloudflareKleinTestService(options = {}) {
    const env = options.env || process.env;
    const imageService = createHandmadeCloudflareKleinImageService(options);
    return {
        async generate(input) {
            if (String(env.HANDMADE_AI_ADMIN_TEST_ENABLED || '').toLowerCase() !== 'true') {
                throw errorWith('AI_ADMIN_TEST_DISABLED', 404, 'Chế độ thử nghiệm AI đang tắt.');
            }
            return imageService.generate(input);
        },
    };
}

module.exports = {
    MODEL, API_ORIGIN, OUTPUT_SIZE, MAX_REFERENCE_BYTES, MAX_OUTPUT_BYTES, OUTPUT_TILES,
    INPUT_TILE_USD, OUTPUT_TILE_USD, ESTIMATED_USD_PER_IMAGE, ESTIMATED_VND_PER_USD,
    VARIATIONS, jpegDimensions, validateReferenceImage, buildVariantPrompts,
    createHandmadeCloudflareKleinImageService,
    createHandmadeCloudflareKleinTestService,
};
