const crypto = require('node:crypto');
const { validateImageContent } = require('../utils/imageValidation');

const MODEL = '@cf/black-forest-labs/flux-1-schnell';
const API_ORIGIN = 'https://api.cloudflare.com/client/v4';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 64 * 1024;
const MAX_PROMPT_LENGTH = 2048;

function serviceError(code, status, message, details = {}) {
    return Object.assign(new Error(message), { code, status, ...details });
}

function imageType(buffer) {
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { mime: 'image/png', ext: '.png' };
    if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) return { mime: 'image/jpeg', ext: '.jpg' };
    if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
    return null;
}

function serviceLog(requestId, phase, startedAt, details = {}) {
    const providerCode = /^\d{1,8}$/.test(String(details.providerCode ?? '')) ? String(details.providerCode) : undefined;
    const diagnosticCode = /^[A-Z0-9_]{1,64}$/.test(String(details.diagnosticCode ?? '')) ? details.diagnosticCode : undefined;
    const errorCategory = ['quota', 'rate_limit', 'access', 'input', 'busy', 'timeout', 'network', 'provider', 'unknown'].includes(details.errorCategory) ? details.errorCategory : undefined;
    const providerMessageHint = ['prompt_validation', 'steps_validation', 'model_configuration', 'account_permission', 'request_validation', 'unclassified'].includes(details.providerMessageHint) ? details.providerMessageHint : undefined;
    console.info(JSON.stringify({
        event: 'handmade_ai',
        requestId,
        timestamp: new Date().toISOString(),
        phase,
        elapsedMs: startedAt ? Math.max(0, Date.now() - startedAt) : undefined,
        ...(Number.isInteger(details.providerHttpStatus) && details.providerHttpStatus >= 100 && details.providerHttpStatus <= 599 ? { providerHttpStatus: details.providerHttpStatus } : {}),
        ...(providerCode ? { providerCode } : {}),
        ...(providerMessageHint ? { providerMessageHint } : {}),
        ...(diagnosticCode ? { diagnosticCode } : {}),
        ...(errorCategory ? { errorCategory } : {}),
        ...(Number.isInteger(details.attempt) ? { attempt: details.attempt } : {}),
        ...(Number.isInteger(details.count) ? { count: details.count } : {}),
        ...(Number.isInteger(details.timeoutMs) ? { timeoutMs: details.timeoutMs } : {}),
        ...(Number.isInteger(details.bytes) ? { bytes: details.bytes } : {}),
        ...(typeof details.mime === 'string' ? { mime: details.mime } : {}),
        ...(typeof details.code === 'string' && /^AI_[A-Z0-9_]{1,58}$/.test(details.code) ? { code: details.code } : {}),
    }));
}

function isTimeoutError(error) {
    return error?.name === 'TimeoutError' || error?.name === 'AbortError'
        || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(String(error?.code || ''))
        || /aborted due to timeout|timed out|timeout/i.test(String(error?.message || ''));
}

function isNetworkError(error) {
    return error?.name === 'TypeError'
        || /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR/.test(String(error?.code || ''))
        || /fetch failed|network.?error|socket hang up|connection reset/i.test(String(error?.message || ''));
}

function safeProviderMessageHint(messages = []) {
    const message = messages.join(' ').toLowerCase();
    if (/\bprompt\b/.test(message) && /(invalid|missing|required|empty|too long|length)/.test(message)) return 'prompt_validation';
    if (/\bsteps?\b/.test(message) && /(invalid|missing|required|unsupported|range|maximum)/.test(message)) return 'steps_validation';
    if (/\bmodel\b/.test(message) && /(invalid|missing|unknown|unavailable|not found|unsupported)/.test(message)) return 'model_configuration';
    if (/(account|token|permission|authenticat|authoriz)/.test(message)) return 'account_permission';
    if (/(schema|parameter|field|payload|input|request|validation)/.test(message)) return 'request_validation';
    return 'unclassified';
}

function classifyCloudflareError({ status, codes = [], messages = [], timeoutMs = 90000, originalError } = {}) {
    const providerCode = codes.map((value) => String(value)).find((value) => /^\d{1,8}$/.test(value));
    const combinedMessage = messages.join(' ');
    const providerMessageHint = safeProviderMessageHint(messages);
    const details = { providerHttpStatus: status, providerCode };
    const make = (code, responseStatus, message, errorCategory, diagnosticCode) => serviceError(code, responseStatus, message, {
        ...details,
        providerMessageHint,
        errorCategory,
        diagnosticCode,
    });

    if (isTimeoutError(originalError) || [408, 504].includes(status) || ['3007', '3008'].includes(providerCode)) {
        return make('AI_PROVIDER_TIMEOUT', 504, `Cloudflare AI quá thời gian chờ (${Math.ceil(timeoutMs / 1000)} giây). Vui lòng thử lại sau.`, 'timeout', 'CLOUDFLARE_TIMEOUT');
    }
    if (isNetworkError(originalError)) {
        return make('AI_NETWORK_ERROR', 502, 'Không kết nối được dịch vụ tạo ảnh. Vui lòng kiểm tra mạng rồi thử lại.', 'network', 'CLOUDFLARE_NETWORK_ERROR');
    }
    if (providerCode === '3036' || /daily free allocation|used up.*neurons|neuron(?:s)?\s+(?:quota|allocation|limit).*(?:exceed|reach|exhaust)|(?:quota|allocation).*(?:exhaust|exceed)/i.test(combinedMessage)) {
        return make('AI_QUOTA_EXHAUSTED', 429, 'Hạn mức AI miễn phí trong ngày đã dùng hết. Vui lòng thử lại sau khi hạn mức được cấp lại.', 'quota', 'CLOUDFLARE_DAILY_QUOTA');
    }
    if (providerCode === '3040') {
        return make('AI_PROVIDER_BUSY', 503, 'Cloudflare AI đang quá tải tạm thời. Vui lòng thử lại sau.', 'busy', 'CLOUDFLARE_OUT_OF_CAPACITY');
    }
    if (status === 401 && Number(providerCode) === 10000) {
        return make('AI_ACCESS_DENIED', 503, 'API Token Cloudflare đã được nhận diện nhưng thiếu quyền Workers AI cần thiết cho model này.', 'access', 'CLOUDFLARE_TOKEN_SCOPE_REQUIRED');
    }
    if (status === 401 || [6003, 1000].includes(Number(providerCode))) {
        return make('AI_PROVIDER_AUTH_FAILED', 503, 'Dịch vụ tạo ảnh chưa được xác thực đúng cấu hình. Vui lòng báo cửa hàng.', 'access', 'CLOUDFLARE_AUTH_FAILED');
    }
    if (status === 403 && providerCode === '5035') {
        return make('AI_MODEL_PLAN_REQUIRED', 503, 'Tài khoản hiện không được phép sử dụng mô hình tạo ảnh này.', 'access', 'CLOUDFLARE_MODEL_PLAN_REQUIRED');
    }
    if (status === 403) {
        return make('AI_ACCESS_DENIED', 503, 'Tài khoản dịch vụ chưa có quyền sử dụng mô hình tạo ảnh.', 'access', 'CLOUDFLARE_ACCESS_DENIED');
    }
    if (status === 429) {
        return make('AI_RATE_LIMITED', 429, 'Dịch vụ tạo ảnh đang giới hạn yêu cầu. Vui lòng đợi rồi thử lại.', 'rate_limit', 'CLOUDFLARE_HTTP_429');
    }
    if (status === 400) {
        return make('AI_PROVIDER_REQUEST_REJECTED', 502, 'Cloudflare đã từ chối yêu cầu tạo ảnh. Chưa xác định được mô tả là nguyên nhân; vui lòng thử lại sau hoặc báo cửa hàng.', 'provider', 'CLOUDFLARE_BAD_REQUEST');
    }
    if (status === 413) {
        return make('AI_INPUT_INVALID', 400, 'Dữ liệu gửi tới dịch vụ tạo ảnh vượt kích thước cho phép.', 'input', 'CLOUDFLARE_REQUEST_TOO_LARGE');
    }
    if (status >= 500 || status === 408) {
        return make('AI_PROVIDER_UNAVAILABLE', 503, 'Dịch vụ tạo ảnh tạm thời không khả dụng. Vui lòng thử lại sau.', 'provider', 'CLOUDFLARE_PROVIDER_ERROR');
    }
    return make('AI_PROVIDER_FAILED', 502, 'Không thể tạo ảnh lúc này. Vui lòng thử lại sau.', 'unknown', 'CLOUDFLARE_UNKNOWN_ERROR');
}

async function readLimited(response, maxBytes) {
    const declaredSize = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
        throw serviceError('AI_PROVIDER_RESPONSE_TOO_LARGE', 502, 'Phản hồi tạo ảnh vượt giới hạn an toàn.');
    }
    if (!response.body) {
        const buffer = Buffer.from(await response.arrayBuffer());
        if (buffer.length > maxBytes) throw serviceError('AI_PROVIDER_RESPONSE_TOO_LARGE', 502, 'Phản hồi tạo ảnh vượt giới hạn an toàn.');
        return buffer;
    }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
            await reader.cancel().catch(() => {});
            throw serviceError('AI_PROVIDER_RESPONSE_TOO_LARGE', 502, 'Phản hồi tạo ảnh vượt giới hạn an toàn.');
        }
        chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
}

function providerErrors(payload) {
    const list = Array.isArray(payload?.errors) ? payload.errors : payload?.error ? [payload.error] : [];
    return {
        codes: list.map((entry) => entry?.code).filter((value) => Number.isInteger(Number(value))).map(Number),
        messages: list.map((entry) => typeof entry?.message === 'string' ? entry.message : typeof entry === 'string' ? entry : '').filter(Boolean),
    };
}

function decodeImage(body, contentType, maxImageBytes) {
    let bytes;
    let declaredMime = contentType.split(';')[0].trim().toLowerCase();
    if (['image/jpeg', 'image/png', 'image/webp'].includes(declaredMime)) {
        bytes = body;
    } else if (declaredMime === 'application/json' || declaredMime.endsWith('+json') || !declaredMime) {
        let payload;
        try { payload = JSON.parse(body.toString('utf8')); }
        catch { throw serviceError('AI_INVALID_RESPONSE', 502, 'Dịch vụ không trả về ảnh hợp lệ.'); }
        if (payload?.success === false) {
            const provider = providerErrors(payload);
            throw classifyCloudflareError({ status: 500, ...provider });
        }
        let encoded = payload?.result?.image ?? payload?.image;
        if (typeof encoded !== 'string') throw serviceError('AI_INVALID_RESPONSE', 502, 'Dịch vụ không trả về ảnh hợp lệ.');
        const dataUri = encoded.match(/^data:(image\/(?:jpeg|png|webp));base64,([\s\S]+)$/i);
        if (dataUri) {
            declaredMime = dataUri[1].toLowerCase();
            encoded = dataUri[2];
        } else declaredMime = '';
        if (!encoded || encoded.length > Math.ceil(maxImageBytes / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
            throw serviceError('AI_INVALID_RESPONSE', 502, 'Dịch vụ trả về dữ liệu ảnh không hợp lệ.');
        }
        bytes = Buffer.from(encoded, 'base64');
        if (bytes.toString('base64') !== encoded) throw serviceError('AI_INVALID_RESPONSE', 502, 'Dịch vụ trả về dữ liệu ảnh không hợp lệ.');
    } else {
        throw serviceError('AI_OUTPUT_TYPE_INVALID', 502, 'Dịch vụ trả về nội dung không phải ảnh JPG, PNG hoặc WEBP.');
    }

    if (!Buffer.isBuffer(bytes) || bytes.length < 1) throw serviceError('AI_IMAGE_EMPTY', 502, 'Dịch vụ không trả về dữ liệu ảnh.');
    if (bytes.length > maxImageBytes) throw serviceError('AI_IMAGE_TOO_LARGE', 502, 'Ảnh AI vượt quá giới hạn 5MB.');
    const type = imageType(bytes);
    if (!type || (declaredMime && type.mime !== declaredMime) || !validateImageContent(bytes, type.mime, `result${type.ext}`)) {
        throw serviceError('AI_OUTPUT_INVALID', 502, 'Ảnh AI bị lỗi hoặc không đúng định dạng.');
    }
    return { buffer: bytes, ...type };
}

function createHandmadeCloudflareImageService({
    env = process.env,
    fetchImpl = globalThis.fetch,
    timeoutMs = Number(env.HANDMADE_AI_TIMEOUT_MS) || 90000,
    maxImageBytes = MAX_IMAGE_BYTES,
} = {}) {
    async function runOne(prompt, requestId, attempt) {
        const requestStartedAt = Date.now();
        const accountId = String(env.CLOUDFLARE_ACCOUNT_ID || '').trim();
        const token = String(env.CLOUDFLARE_API_TOKEN || '').trim();
        const endpoint = `${API_ORIGIN}/accounts/${accountId}/ai/run/${MODEL}`;
        serviceLog(requestId, 'cloudflare-inference-start', requestStartedAt, { attempt, timeoutMs });
        let response;
        try {
            response = await fetchImpl(endpoint, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json, image/jpeg, image/png, image/webp',
                },
                body: JSON.stringify({ prompt, steps: 4 }),
                signal: AbortSignal.timeout(timeoutMs),
            });
        } catch (error) {
            const classified = classifyCloudflareError({ originalError: error, timeoutMs });
            serviceLog(requestId, 'cloudflare-inference-failed', requestStartedAt, {
                attempt,
                providerHttpStatus: classified.providerHttpStatus,
                providerCode: classified.providerCode,
                providerMessageHint: classified.providerMessageHint,
                errorCategory: classified.errorCategory,
                diagnosticCode: classified.diagnosticCode,
                code: classified.code,
            });
            throw classified;
        }

        const contentType = String(response.headers?.get?.('content-type') || '').split(';')[0].trim().toLowerCase();
        let body;
        try {
            const responseLimit = response.ok && contentType.startsWith('image/')
                ? maxImageBytes
                : response.ok ? Math.ceil(maxImageBytes / 3) * 4 + 64 * 1024 : MAX_ERROR_BODY_BYTES;
            body = await readLimited(response, responseLimit);
        } catch (error) {
            const classified = isTimeoutError(error)
                ? classifyCloudflareError({ originalError: error, timeoutMs })
                : error?.code?.startsWith?.('AI_') ? error
                    : classifyCloudflareError({ status: response.status, timeoutMs, originalError: error });
            serviceLog(requestId, 'cloudflare-response-read-failed', requestStartedAt, {
                attempt,
                providerHttpStatus: response.status,
                providerCode: classified.providerCode,
                providerMessageHint: classified.providerMessageHint,
                errorCategory: classified.errorCategory,
                diagnosticCode: classified.diagnosticCode || 'CLOUDFLARE_RESPONSE_READ_FAILED',
                code: classified.code,
            });
            throw classified;
        }

        let payload;
        if (!response.ok || contentType === 'application/json' || contentType.endsWith('+json')) {
            try { payload = JSON.parse(body.toString('utf8')); } catch { payload = null; }
        }
        if (!response.ok || payload?.success === false) {
            const provider = providerErrors(payload);
            const classified = classifyCloudflareError({ status: response.status, ...provider, timeoutMs });
            serviceLog(requestId, 'cloudflare-inference-failed', requestStartedAt, {
                attempt,
                providerHttpStatus: response.status,
                providerCode: classified.providerCode,
                providerMessageHint: classified.providerMessageHint,
                errorCategory: classified.errorCategory,
                diagnosticCode: classified.diagnosticCode,
                code: classified.code,
            });
            throw classified;
        }

        const image = decodeImage(body, contentType, maxImageBytes);
        serviceLog(requestId, 'cloudflare-inference-complete', requestStartedAt, {
            attempt,
            providerHttpStatus: response.status,
            bytes: image.buffer.length,
            mime: image.mime,
        });
        return image;
    }

    async function generate({ prompt, prompts, count = 3, requestId = crypto.randomUUID() } = {}) {
        const totalStartedAt = Date.now();
        serviceLog(requestId, 'provider-request-start', totalStartedAt, { timeoutMs });
        if (!['true', '1'].includes(String(env.HANDMADE_AI_ENABLED || '').toLowerCase())) {
            throw serviceError('AI_GENERATION_DISABLED', 403, 'Tạo ảnh AI đang tắt.');
        }
        if (String(env.HANDMADE_AI_PROVIDER || '').toLowerCase() !== 'cloudflare-workers-ai') {
            throw serviceError('AI_PROVIDER_NOT_CONFIGURED', 503, 'Chưa cấu hình Cloudflare Workers AI làm dịch vụ tạo ảnh.');
        }
        if (env.HANDMADE_AI_QUOTA_APPROVED !== 'true') {
            throw serviceError('AI_QUOTA_APPROVAL_REQUIRED', 403, 'Chưa bật quyền sử dụng hạn mức AI Cloudflare trên máy chủ.');
        }
        if (!/^[a-f\d]{32}$/i.test(String(env.CLOUDFLARE_ACCOUNT_ID || '').trim()) || !String(env.CLOUDFLARE_API_TOKEN || '').trim()) {
            throw serviceError('AI_CLOUDFLARE_CONFIG_REQUIRED', 503, 'Cấu hình Cloudflare Workers AI chưa đầy đủ trên máy chủ.');
        }
        if (typeof prompt !== 'string' || !prompt.trim() || prompt.trim().length > MAX_PROMPT_LENGTH) {
            throw serviceError('AI_PROMPT_INVALID', 400, 'Mô tả tạo ảnh phải dài từ 1 đến 2.048 ký tự.');
        }
        const requested = Math.max(1, Math.min(Number.isInteger(count) ? count : 3, 3));
        if (prompts !== undefined && (!Array.isArray(prompts) || prompts.length !== requested || prompts.some((candidate) => typeof candidate !== 'string' || !candidate.trim() || candidate.trim().length > MAX_PROMPT_LENGTH))) {
            throw serviceError('AI_PROMPT_INVALID', 400, 'Danh sách mô tả biến thể không hợp lệ.');
        }
        const items = [];
        let lastError;
        for (let index = 0; index < requested; index += 1) {
            try {
                const currentPrompt = (prompts?.[index] || prompt).trim();
                const image = await runOne(currentPrompt, requestId, index + 1);
                items.push({ ...image, seed: null, prompt: currentPrompt });
            } catch (error) {
                lastError = error?.code?.startsWith?.('AI_') ? error : classifyCloudflareError({ originalError: error, timeoutMs });
                if (items.length) break;
                serviceLog(requestId, 'provider-request-failed', totalStartedAt, {
                    providerHttpStatus: lastError.providerHttpStatus,
                    providerCode: lastError.providerCode,
                    providerMessageHint: lastError.providerMessageHint,
                    errorCategory: lastError.errorCategory,
                    diagnosticCode: lastError.diagnosticCode,
                    code: lastError.code,
                });
                throw lastError;
            }
        }
        serviceLog(requestId, 'provider-request-complete', totalStartedAt, {
            count: items.length,
            ...(lastError?.code ? { code: lastError.code } : {}),
        });
        return { items, partial: items.length < requested, message: lastError?.message || null, code: lastError?.code || null };
    }

    return { generate };
}

module.exports = {
    MODEL,
    API_ORIGIN,
    MAX_IMAGE_BYTES,
    MAX_PROMPT_LENGTH,
    createHandmadeCloudflareImageService,
    imageType,
    classifyCloudflareError,
    decodeImage,
};
