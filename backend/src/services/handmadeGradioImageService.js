const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Client, handle_file } = require('@gradio/client');
const { validateImageContent } = require('../utils/imageValidation');

const SPACE = 'black-forest-labs/flux-3-image-klein';
const SPACE_ORIGIN = 'https://black-forest-labs-flux-3-image-klein.hf.space';
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;

function imageType(buffer) {
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return { mime: 'image/png', ext: '.png' };
    if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) return { mime: 'image/jpeg', ext: '.jpg' };
    if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
    return null;
}

function serviceError(code, status, message) {
    return Object.assign(new Error(message), { code, status });
}

function isTimeoutError(error) {
    return error?.name === 'TimeoutError' || error?.name === 'AbortError' || /UND_ERR_(CONNECT_)?TIMEOUT/.test(String(error?.code || '')) || /aborted due to timeout|timed out|timeout/i.test(String(error?.message || ''));
}

function serviceLog(requestId, stage, startedAt, details = {}) {
    const code = typeof details.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(details.code) ? details.code : undefined;
    const diagnosticCode = typeof details.diagnosticCode === 'string' && /^[A-Z0-9_]{1,64}$/.test(details.diagnosticCode) ? details.diagnosticCode : undefined;
    const gradioStage = typeof details.gradioStage === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(details.gradioStage) ? details.gradioStage : undefined;
    const gradioCode = typeof details.gradioCode === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(details.gradioCode) ? details.gradioCode : undefined;
    const errorCategory = ['zerogpu_quota', 'rate_limit', 'access', 'input', 'busy', 'timeout', 'network', 'unknown'].includes(details.errorCategory) ? details.errorCategory : undefined;
    const entry = {
        event: 'handmade_ai',
        requestId,
        timestamp: new Date().toISOString(),
        phase: stage,
        stage,
        elapsedMs: startedAt ? Math.max(0, Date.now() - startedAt) : undefined,
        ...(Number.isInteger(details.providerHttpStatus) && details.providerHttpStatus >= 100 && details.providerHttpStatus <= 599
            ? { providerHttpStatus: details.providerHttpStatus } : {}),
        ...(code ? { code } : {}),
        ...(Number.isInteger(details.attempt) ? { attempt: details.attempt } : {}),
        ...(Number.isInteger(details.count) ? { count: details.count } : {}),
        ...(Number.isInteger(details.timeoutMs) ? { timeoutMs: details.timeoutMs } : {}),
        ...(Number.isInteger(details.bytes) ? { bytes: details.bytes } : {}),
        ...(typeof details.mime === 'string' ? { mime: details.mime } : {}),
        ...(diagnosticCode ? { diagnosticCode } : {}),
        ...(gradioStage ? { gradioStage } : {}),
        ...(gradioCode ? { gradioCode } : {}),
        ...(errorCategory ? { errorCategory } : {}),
        ...(typeof details.jobStatus === 'string' ? { jobStatus: details.jobStatus } : {}),
        ...(Number.isInteger(details.eventCount) ? { eventCount: details.eventCount } : {}),
        ...(Number.isInteger(details.dataEventCount) ? { dataEventCount: details.dataEventCount } : {}),
        ...(Number.isInteger(details.statusEventCount) ? { statusEventCount: details.statusEventCount } : {}),
        ...(details.dataShape && typeof details.dataShape === 'object' ? { dataShape: details.dataShape } : {}),
    };
    console.info(JSON.stringify(entry));
}

function describeOutputShape(value) {
    const isUrl = (candidate) => typeof candidate === 'string' && /^https?:\/\//i.test(candidate);
    const hasImageUrl = (candidate) => isUrl(candidate)
        || Boolean(candidate && typeof candidate === 'object' && (
            isUrl(candidate.url)
            || isUrl(candidate.image?.url)
        ));
    const describeValue = (candidate) => {
        if (candidate === null) return { type: 'null', hasImageUrl: false };
        if (Array.isArray(candidate)) return { type: 'array', length: candidate.length, hasImageUrl: candidate.some(hasImageUrl) };
        if (typeof candidate === 'object') {
            const keys = Object.keys(candidate).slice(0, 12).map((key) => key.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40)).filter(Boolean);
            return { type: 'object', fieldNames: keys, hasImageUrl: hasImageUrl(candidate) };
        }
        return { type: typeof candidate, hasImageUrl: hasImageUrl(candidate) };
    };

    if (!Array.isArray(value)) return { ...describeValue(value), elementCount: undefined };
    return {
        type: 'array',
        elementCount: value.length,
        hasImageUrl: value.some(hasImageUrl),
        elements: value.slice(0, 8).map((item, index) => ({ index, ...describeValue(item) })),
        ...(value.length > 8 ? { omittedElementCount: value.length - 8 } : {}),
    };
}

function classifyDownloadError(error) {
    if (error?.code?.startsWith?.('AI_')) return error;
    if (isTimeoutError(error)) return serviceError('AI_IMAGE_DOWNLOAD_TIMEOUT', 504, 'Tải ảnh từ Hugging Face quá thời gian chờ. Hãy thử lại sau cooldown.');
    if (error?.name === 'TypeError' || /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR/.test(String(error?.code || '')) || /fetch failed|network.?error|socket hang up|connection reset/i.test(String(error?.message || ''))) {
        return serviceError('AI_NETWORK_ERROR', 502, 'Lỗi mạng khi tải ảnh từ Hugging Face. Vui lòng kiểm tra kết nối rồi thử lại sau cooldown.');
    }
    return serviceError('AI_IMAGE_DOWNLOAD_FAILED', 502, 'Không thể tải ảnh từ Hugging Face.');
}

function classifyGradioError(error, timeoutMs) {
    if (error?.code?.startsWith?.('AI_')) return error;
    const message = String(error?.message || '');
    const code = typeof error?.gradioCode === 'string' ? error.gradioCode : typeof error?.code === 'string' ? error.code : '';
    const signal = `${code} ${message}`;
    const normalized = signal.toLowerCase();
    const status = Number(error?.status ?? error?.status_code ?? error?.http_status);
    const providerHttpStatus = Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
    const make = (code, status, message, errorCategory, diagnosticCode) => Object.assign(
        serviceError(code, status, message), {
            errorCategory, diagnosticCode,
            ...(providerHttpStatus ? { providerHttpStatus } : {}),
            gradioCode: typeof error?.gradioCode === 'string' ? error.gradioCode : undefined,
            gradioStage: typeof error?.gradioStage === 'string' ? error.gradioStage : undefined,
        },
    );
    if (/(?:zero[\s_-]?gpu|zerogpu).{0,50}quota|quota.{0,50}(?:zero[\s_-]?gpu|zerogpu)/i.test(signal)) {
        return make('AI_QUOTA_EXHAUSTED', 429, 'Hugging Face ZeroGPU đã báo hết quota cho lượt này. Vui lòng thử lại sau.', 'zerogpu_quota', 'GRADIO_ZERO_GPU_QUOTA');
    }
    if (isTimeoutError(error) || /timeout|timed out|aborted/i.test(signal)) return make('AI_GRADIO_TIMEOUT', 504, `Gradio không trả kết quả trong ${Math.ceil(timeoutMs / 1000)} giây chờ job. Có thể Space đang khởi động hoặc hàng đợi ZeroGPU lâu.`, 'timeout', 'GRADIO_TIMEOUT');
    const signalsHttp429 = status === 429 || /(?:http[_ -]?)429|(?:^|\D)429(?:\D|$)/i.test(code);
    if (signalsHttp429 || /(?:rate[_ -]?limit|too many requests|too many concurrent requests)/i.test(signal)) {
        return make('AI_RATE_LIMITED', 429, 'Space Hugging Face đang giới hạn tốc độ yêu cầu. Vui lòng đợi rồi thử lại.', 'rate_limit', signalsHttp429 ? 'GRADIO_HTTP_429' : 'GRADIO_RATE_LIMIT');
    }
    if ([401, 403].includes(status) || /(?:unauthori[sz]ed|forbidden|permission[_ -]?denied|access[_ -]?denied|not authorized|authentication required|gated space)/i.test(signal)) {
        return make('AI_ACCESS_DENIED', 403, 'Hugging Face không cho phép truy cập Space này. Vui lòng kiểm tra quyền tài khoản.', 'access', 'GRADIO_ACCESS_DENIED');
    }
    if (/input[_ -]?(?:validation|error)|invalid[_ -]?input|validation error|invalid value|missing required (?:input|parameter)|required parameter/i.test(signal)) {
        return make('AI_INPUT_INVALID', 400, 'Space không chấp nhận dữ liệu đầu vào. Vui lòng kiểm tra mô tả và thử lại.', 'input', 'GRADIO_INPUT_INVALID');
    }
    if (/currently busy|queue.*full|too many concurrent/.test(normalized)) return make('AI_GRADIO_BUSY', 503, 'Space Hugging Face đang bận. Vui lòng đợi rồi thử lại.', 'busy', 'GRADIO_BUSY');
    if (error?.name === 'TypeError' || /ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|UND_ERR/.test(String(error?.code || '')) || /fetch failed|network.?error|socket hang up|connection reset/i.test(String(error?.message || ''))) {
        return make('AI_NETWORK_ERROR', 502, 'Lỗi mạng khi kết nối Hugging Face. Vui lòng kiểm tra kết nối rồi thử lại sau cooldown.', 'network', 'GRADIO_NETWORK_ERROR');
    }
    return make('AI_GRADIO_FAILED', 502, 'Hugging Face Gradio không hoàn tất yêu cầu tạo ảnh. Vui lòng thử lại sau.', 'unknown', /quota/i.test(normalized) ? 'GRADIO_QUOTA_UNSPECIFIED' : 'GRADIO_UNKNOWN_ERROR');
}

function allowedDownloadUrl(value, previousUrl = SPACE_ORIGIN) {
    let url;
    try { url = new URL(value, previousUrl); } catch { throw serviceError('AI_OUTPUT_URL_INVALID', 502, 'Hugging Face trả về địa chỉ ảnh không hợp lệ.'); }
    const host = url.hostname.toLowerCase();
    const trusted = host === 'huggingface.co' || host.endsWith('.huggingface.co') || host.endsWith('.hf.space');
    if (url.protocol !== 'https:' || !trusted || url.username || url.password) {
        throw serviceError('AI_OUTPUT_URL_INVALID', 502, 'Địa chỉ ảnh trả về không thuộc Hugging Face.');
    }
    return url;
}

async function readLimited(response, maxBytes) {
    const declaredSize = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
        throw serviceError('AI_IMAGE_TOO_LARGE', 502, 'Ảnh AI vượt quá giới hạn 5MB.');
    }
    if (!response.body) throw serviceError('AI_IMAGE_EMPTY', 502, 'Hugging Face không trả nội dung ảnh.');
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
            await reader.cancel().catch(() => {});
            throw serviceError('AI_IMAGE_TOO_LARGE', 502, 'Ảnh AI vượt quá giới hạn 5MB.');
        }
        chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, size);
}

async function fetchImage(url, fetchImpl, deadlineAt, maxBytes = MAX_IMAGE_BYTES) {
    let currentUrl = allowedDownloadUrl(url);
    try {
        for (let count = 0; count <= MAX_REDIRECTS; count += 1) {
            const remainingMs = deadlineAt - Date.now();
            if (remainingMs <= 0) throw serviceError('AI_IMAGE_DOWNLOAD_TIMEOUT', 504, 'Tải ảnh từ Hugging Face quá thời gian chờ. Hãy thử lại sau cooldown.');
            const response = await fetchImpl(currentUrl, { signal: AbortSignal.timeout(remainingMs), redirect: 'manual' });
            if ([301, 302, 303, 307, 308].includes(response.status)) {
                const location = response.headers.get('location');
                if (!location || count === MAX_REDIRECTS) throw serviceError('AI_OUTPUT_REDIRECT_INVALID', 502, 'Không thể tải ảnh AI từ Hugging Face.');
                currentUrl = allowedDownloadUrl(location, currentUrl);
                continue;
            }
            if (!response.ok) {
                if (response.status === 429) throw Object.assign(serviceError('AI_RATE_LIMITED', 429, 'Hugging Face đang giới hạn tốc độ tải ảnh. Vui lòng đợi rồi thử lại.'), { errorCategory: 'rate_limit', diagnosticCode: 'IMAGE_HTTP_429' });
                if ([408, 504].includes(response.status)) throw serviceError('AI_IMAGE_DOWNLOAD_TIMEOUT', 504, 'Hugging Face trả lời quá thời gian khi tải ảnh. Vui lòng thử lại sau cooldown.');
                throw serviceError('AI_OUTPUT_DOWNLOAD_FAILED', 502, 'Không thể tải ảnh AI về máy chủ.');
            }
            const mime = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
            if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
                throw serviceError('AI_OUTPUT_TYPE_INVALID', 502, 'Hugging Face trả về nội dung không phải ảnh JPG, PNG hoặc WEBP.');
            }
            const buffer = await readLimited(response, maxBytes);
            const type = imageType(buffer);
            if (!type || type.mime !== mime || !validateImageContent(buffer, mime, `result${type.ext}`)) {
                throw serviceError('AI_OUTPUT_INVALID', 502, 'Ảnh AI bị lỗi hoặc không đúng định dạng.');
            }
            return { buffer, ...type };
        }
        throw serviceError('AI_OUTPUT_DOWNLOAD_FAILED', 502, 'Không thể tải ảnh AI về máy chủ.');
    } catch (error) {
        throw classifyDownloadError(error);
    }
}

function createHandmadeGradioImageService({
    env = process.env,
    connect = (token, options = {}) => Client.connect(SPACE, {
        ...options,
        ...(token ? { token } : {}),
    }),
    handleFile = handle_file,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    timeoutMs = Number(env.HANDMADE_AI_TIMEOUT_MS) || 90000,
    maxImageBytes = MAX_IMAGE_BYTES,
} = {}) {
    let clientPromise;
    let apiInfoPromise;

    async function getClient(requestId) {
        if (!clientPromise) {
            const connectStartedAt = Date.now();
            serviceLog(requestId, 'gradio-connect-start', connectStartedAt);
            clientPromise = connect(env.HF_TOKEN || undefined, { events: ['data', 'status'] }).catch((error) => {
                clientPromise = null;
                const classified = classifyGradioError(error, timeoutMs);
                serviceLog(requestId, 'gradio-connect-failed', connectStartedAt, { code: classified.code });
                const code = classified.code === 'AI_GRADIO_TIMEOUT' ? 'AI_PROVIDER_TIMEOUT' : classified.code === 'AI_NETWORK_ERROR' ? 'AI_NETWORK_ERROR' : 'AI_PROVIDER_UNAVAILABLE';
                throw serviceError(code, classified.status || 503, code === 'AI_PROVIDER_TIMEOUT' ? 'Kết nối Hugging Face quá thời gian chờ.' : code === 'AI_NETWORK_ERROR' ? 'Lỗi mạng khi kết nối Hugging Face. Vui lòng kiểm tra kết nối.' : 'Không kết nối được Hugging Face Space.');
            });
        }
        const client = await clientPromise;
        if (!apiInfoPromise) {
            const apiInfoStartedAt = Date.now();
            serviceLog(requestId, 'gradio-api-info-start', apiInfoStartedAt);
            apiInfoPromise = client.view_api().then((apiInfo) => {
                serviceLog(requestId, 'gradio-api-info-ready', apiInfoStartedAt);
                return apiInfo;
            }).catch((error) => {
                apiInfoPromise = null;
                clientPromise = null;
                const classified = classifyGradioError(error, timeoutMs);
                serviceLog(requestId, 'gradio-api-info-failed', apiInfoStartedAt, { code: classified.code });
                const code = classified.code === 'AI_GRADIO_TIMEOUT' ? 'AI_API_INFO_TIMEOUT' : classified.code === 'AI_NETWORK_ERROR' ? 'AI_NETWORK_ERROR' : 'AI_API_SCHEMA_UNAVAILABLE';
                throw serviceError(code, classified.status || 503, code === 'AI_API_INFO_TIMEOUT' ? 'Đọc API Hugging Face quá thời gian chờ.' : code === 'AI_NETWORK_ERROR' ? 'Lỗi mạng khi đọc API của Hugging Face.' : 'Không đọc được API của Hugging Face Space.');
            });
        }
        const apiInfo = await apiInfoPromise;
        const endpoint = apiInfo?.named_endpoints?.['/generate'];
        if (!endpoint) throw serviceError('AI_ENDPOINT_UNAVAILABLE', 503, 'Space Hugging Face hiện không công bố endpoint /generate.');
        return { client, endpoint };
    }

    async function runOne(client, endpoint, prompt, referenceFiles, seed, deadlineAt, requestId, attempt) {
        const params = new Set((endpoint.parameters || []).map((item) => item.parameter_name));
        if (!params.has('prompt')) throw serviceError('AI_ENDPOINT_SCHEMA_CHANGED', 503, 'Endpoint /generate không còn nhận mô tả prompt.');
        if (referenceFiles.length) {
            const galleryParameter = (endpoint.parameters || []).find((item) => item.parameter_name === 'input_images');
            const galleryType = galleryParameter?.python_type?.type || '';
            const supportsImageFileData = /dict\(image:\s*filepath\b/.test(galleryType);
            if (!galleryParameter || galleryParameter.component !== 'Gallery' || !supportsImageFileData) {
                throw serviceError('AI_REFERENCE_UNSUPPORTED', 422, 'API hiện không xác nhận kiểu Gallery/ảnh tham khảo; ảnh của bạn chưa được gửi đi.');
            }
        }
        // The current Space API describes Gallery values as dicts containing image FileData,
        // and omits a serializer field. Nested Files are uploaded by @gradio/client and
        // replaced with Gradio FileData objects at the same `image` property.
        const gallery = referenceFiles.map((file) => ({
            image: handleFile(new File([file.buffer], file.originalname || 'reference.png', { type: file.mimetype })),
            caption: null,
        }));
        const values = {
            prompt,
            input_images: gallery,
            mode_choice: 'Distilled (16 steps)',
            seed,
            randomize_seed: false,
            width: 1024,
            height: 1024,
            num_inference_steps: 16,
            guidance_scale: 1,
            prompt_upsampling: false,
        };
        const payload = Object.fromEntries(Object.entries(values).filter(([key]) => params.has(key)));
        const jobStartedAt = Date.now();
        serviceLog(requestId, 'gradio-job-start', jobStartedAt, { attempt, timeoutMs });
        let job;
        try { job = client.submit('/generate', payload); }
        catch (error) {
            const classified = classifyGradioError(error, timeoutMs);
            serviceLog(requestId, 'gradio-job-failed', jobStartedAt, { attempt, code: classified.code });
            throw classified;
        }
        let timer;
        let eventCount = 0;
        let dataEventCount = 0;
        let statusEventCount = 0;
        let jobStatus = 'running';
        const generation = (async () => {
            let result;
            for await (const event of job) {
                eventCount += 1;
                if (event.type === 'status' && event.stage === 'error') {
                    statusEventCount += 1;
                    const message = typeof event.message === 'string' ? event.message : 'Space từ chối yêu cầu tạo ảnh.';
                    const error = Object.assign(new Error(message), {
                        gradioCode: event.code,
                        gradioStage: event.stage,
                        status: event.status ?? event.status_code ?? event.http_status,
                    });
                    const classified = classifyGradioError(error, timeoutMs);
                    jobStatus = classified.errorCategory === 'zerogpu_quota' ? 'quota_exhausted' : 'failed';
                    serviceLog(requestId, 'gradio-status-event', jobStartedAt, {
                        attempt, jobStatus, eventCount, dataEventCount, statusEventCount,
                        gradioStage: event.stage, gradioCode: event.code,
                        providerHttpStatus: classified.providerHttpStatus,
                        code: classified.code, errorCategory: classified.errorCategory, diagnosticCode: classified.diagnosticCode,
                    });
                    throw classified;
                }
                if (event.type === 'status') {
                    statusEventCount += 1;
                    if (event.stage === 'complete') jobStatus = 'completed';
                    serviceLog(requestId, 'gradio-status-event', jobStartedAt, {
                        attempt, jobStatus, eventCount, dataEventCount, statusEventCount,
                        gradioStage: event.stage, gradioCode: event.code,
                    });
                }
                if (event.type === 'data') {
                    dataEventCount += 1;
                    result = event.data;
                    serviceLog(requestId, 'gradio-data-event', jobStartedAt, {
                        attempt, jobStatus: 'output_received', eventCount, dataEventCount, statusEventCount,
                        dataShape: describeOutputShape(event.data),
                    });
                }
            }
            if (jobStatus === 'timeout') return;
            jobStatus = dataEventCount ? 'completed' : 'completed_without_data';
            serviceLog(requestId, 'gradio-job-complete', jobStartedAt, {
                attempt, jobStatus, eventCount, dataEventCount, statusEventCount,
                ...(dataEventCount ? { dataShape: describeOutputShape(result) } : {}),
            });
            let invalidOutputCode;
            if (dataEventCount === 0) invalidOutputCode = 'AI_NO_DATA_EVENT';
            else if (!Array.isArray(result)) invalidOutputCode = 'AI_OUTPUT_NOT_ARRAY';
            else if (result.length === 0) invalidOutputCode = 'AI_OUTPUT_EMPTY';
            else if (!result[0]) invalidOutputCode = 'AI_IMAGE_OUTPUT_EMPTY';
            if (invalidOutputCode) {
                jobStatus = 'invalid_output';
                serviceLog(requestId, 'gradio-output-invalid', jobStartedAt, {
                    attempt, jobStatus, eventCount, dataEventCount, statusEventCount,
                    diagnosticCode: invalidOutputCode,
                    ...(dataEventCount ? { dataShape: describeOutputShape(result) } : {}),
                });
                throw serviceError('AI_INVALID_RESPONSE', 502, 'Space không trả về ảnh.');
            }
            serviceLog(requestId, 'gradio-result', jobStartedAt, {
                attempt, jobStatus, eventCount, dataEventCount, statusEventCount,
                dataShape: describeOutputShape(result),
            });
            return result;
        })();
        const timeout = new Promise((_, reject) => {
            const remainingMs = Math.max(0, deadlineAt - Date.now());
            timer = setTimeout(() => {
                jobStatus = 'timeout';
                serviceLog(requestId, 'gradio-job-timeout', jobStartedAt, {
                    attempt, jobStatus, eventCount, dataEventCount, statusEventCount,
                    code: 'AI_GRADIO_TIMEOUT',
                });
                Promise.resolve(job.cancel()).catch(() => {});
                reject(serviceError('AI_GRADIO_TIMEOUT', 504, `Gradio không trả kết quả trong ${Math.ceil(timeoutMs / 1000)} giây chờ job. Có thể Space đang khởi động hoặc hàng đợi ZeroGPU lâu.`));
            }, remainingMs);
        });
        try { return await Promise.race([generation, timeout]); }
        catch (error) {
            const classified = classifyGradioError(error, timeoutMs);
            if (jobStatus === 'running') {
                jobStatus = classified.code === 'AI_GRADIO_TIMEOUT'
                    ? 'timeout'
                    : classified.code === 'AI_QUOTA_EXHAUSTED'
                        ? 'quota_exhausted'
                        : 'failed';
            }
            serviceLog(requestId, 'gradio-job-failed', jobStartedAt, {
                attempt, code: classified.code, errorCategory: classified.errorCategory, diagnosticCode: classified.diagnosticCode,
                gradioCode: classified.gradioCode || error?.gradioCode,
                gradioStage: classified.gradioStage || error?.gradioStage,
                providerHttpStatus: classified.providerHttpStatus,
                jobStatus, eventCount, dataEventCount, statusEventCount,
            });
            throw classified;
        }
        finally { clearTimeout(timer); }
    }

    async function outputBuffer(output, deadlineAt, requestId, attempt) {
        const downloadStartedAt = Date.now();
        serviceLog(requestId, 'image-download-start', downloadStartedAt, { attempt, timeoutMs });
        try {
            let url;
            if (typeof output === 'string') url = output;
            else if (output && typeof output.url === 'string') url = output.url;
            else if (output && typeof output.path === 'string') {
                const candidate = path.resolve(output.path);
                const tempRoot = path.resolve(os.tmpdir());
                if (candidate.startsWith(`${tempRoot}${path.sep}`)) {
                    const stat = await fs.stat(candidate).catch(() => null);
                    if (stat?.isFile() && stat.size <= maxImageBytes) {
                        const buffer = await fs.readFile(candidate);
                        const type = imageType(buffer);
                        if (type && validateImageContent(buffer, type.mime, `result${type.ext}`)) {
                            serviceLog(requestId, 'image-download-complete', downloadStartedAt, { attempt, bytes: buffer.length, mime: type.mime });
                            return { buffer, ...type };
                        }
                    }
                }
            }
            if (!url) throw serviceError('AI_INVALID_RESPONSE', 502, 'Space trả về ảnh không đọc được.');
            const image = await fetchImage(url, fetchImpl, deadlineAt, maxImageBytes);
            serviceLog(requestId, 'image-download-complete', downloadStartedAt, { attempt, bytes: image.buffer.length, mime: image.mime });
            return image;
        } catch (error) {
            const classified = classifyDownloadError(error);
            serviceLog(requestId, 'image-download-failed', downloadStartedAt, { attempt, code: classified.code });
            throw classified;
        }
    }

    async function generate({ prompt, referenceFiles = [], count = 3, requestId = crypto.randomUUID() } = {}) {
        const totalStartedAt = Date.now();
        serviceLog(requestId, 'provider-request-start', totalStartedAt, { timeoutMs });
        if (!['true', '1'].includes(String(env.HANDMADE_AI_ENABLED || '').toLowerCase())) {
            throw serviceError('AI_GENERATION_DISABLED', 403, 'Tạo ảnh AI đang tắt.');
        }
        if (String(env.HANDMADE_AI_PROVIDER || '').toLowerCase() !== 'huggingface-gradio') {
            throw serviceError('AI_PROVIDER_NOT_CONFIGURED', 503, 'Chưa cấu hình provider Hugging Face Gradio.');
        }
        if (env.HANDMADE_AI_QUOTA_APPROVED !== 'true') {
            throw serviceError('AI_QUOTA_APPROVAL_REQUIRED', 403, 'Hãy bật rõ ràng quyền dùng quota ZeroGPU miễn phí trước khi tạo ảnh.');
        }
        if (!env.HF_TOKEN) throw serviceError('AI_HF_TOKEN_REQUIRED', 503, 'Cấu hình HF_TOKEN của tài khoản Hugging Face miễn phí trên backend trước khi tạo ảnh.');
        if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 5000) throw serviceError('AI_PROMPT_INVALID', 400, 'Mô tả tạo ảnh phải dài từ 1 đến 5.000 ký tự.');
        const requested = Math.max(1, Math.min(Number.isInteger(count) ? count : 3, 3));
        let connected;
        try { connected = await getClient(requestId); }
        catch (error) {
            const classified = error?.code?.startsWith?.('AI_') ? error : classifyGradioError(error, timeoutMs);
            serviceLog(requestId, 'provider-request-failed', totalStartedAt, { code: classified.code });
            throw classified;
        }
        const { client, endpoint } = connected;
        const items = [];
        const seeds = new Set();
        let lastError;
        for (let index = 0; index < requested; index += 1) {
            let seed;
            do { seed = crypto.randomInt(0, 2147483647); } while (seeds.has(seed));
            seeds.add(seed);
            try {
                const deadlineAt = Date.now() + timeoutMs;
                const data = await runOne(client, endpoint, prompt.trim(), referenceFiles, seed, deadlineAt, requestId, index + 1);
                // The prior 30-second cap was shorter than the configured 90-second job wait.
                // Give the returned temporary HF file URL that same explicit, bounded timeout.
                const image = await outputBuffer(data[0], Date.now() + timeoutMs, requestId, index + 1);
                if (image.buffer.length > maxImageBytes) throw serviceError('AI_IMAGE_TOO_LARGE', 502, 'Ảnh AI vượt quá giới hạn 5MB.');
                items.push({ ...image, seed: Number.isInteger(data[1]) ? data[1] : seed, prompt: typeof data[2] === 'string' ? data[2] : prompt.trim() });
            } catch (error) {
                lastError = error;
                if (items.length) break;
                serviceLog(requestId, 'provider-request-failed', totalStartedAt, {
                    code: lastError.code || 'AI_UNKNOWN_ERROR', errorCategory: lastError.errorCategory,
                    diagnosticCode: lastError.diagnosticCode, gradioCode: lastError.gradioCode,
                    gradioStage: lastError.gradioStage,
                });
                throw lastError;
            }
        }
        serviceLog(requestId, 'provider-request-complete', totalStartedAt, { count: items.length, ...(lastError?.code ? { code: lastError.code } : {}) });
        return { items, partial: items.length < requested, message: lastError?.message || null, code: lastError?.code || null };
    }

    return { generate };
}

module.exports = { SPACE, MAX_IMAGE_BYTES, createHandmadeGradioImageService, imageType, classifyGradioError, allowedDownloadUrl, readLimited };
