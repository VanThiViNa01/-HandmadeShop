const { MODEL, MAX_PROMPT_LENGTH, ESTIMATED_USD_PER_IMAGE, ESTIMATED_VND_PER_USD, validateReferenceImage, buildVariantPrompts, createHandmadeCloudflareKleinTestService } = require('../services/handmadeCloudflareKleinTestService');
const defaultStore = require('../services/handmadeAdminAiTestStore');
const { createHandmadeAdminAiTestLedger, DAILY_LIMIT, LIFETIME_BUDGET_VND } = require('../services/handmadeAdminAiTestLedger');

const defaultLedger = createHandmadeAdminAiTestLedger();
const activeAdmins = new Set();
const EXTENSION_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' };

function createHandmadeAdminAiTestController({ env = process.env, service = createHandmadeCloudflareKleinTestService({ env }), store = defaultStore, ledger = defaultLedger } = {}) {
    const isEnabled = () => String(env.HANDMADE_AI_ADMIN_TEST_ENABLED || '').toLowerCase() === 'true';
    const denyNonAdmin = (req, res) => req.user?.role === 'admin' ? null : res.status(req.user ? 403 : 401).json({ success: false, code: req.user ? 'ADMIN_ONLY' : 'AUTH_REQUIRED', message: 'Chế độ thử nghiệm này chỉ dành cho quản trị viên.' });

    async function capability(req, res) {
        const denied = denyNonAdmin(req, res);
        if (denied) return denied;
        let usage;
        let latestResult = null;
        try {
            usage = await ledger.summary();
            const latestRun = typeof ledger.latestPreviewForAdmin === 'function'
                ? await ledger.latestPreviewForAdmin(req.user.id)
                : null;
            if (latestRun) {
                let preview = null;
                if (typeof store.restoreLegacyPreview === 'function') {
                    preview = await store.restoreLegacyPreview(latestRun).catch(() => null);
                }
                if (!preview) preview = await store.getOwnedPreview(req.user.id, latestRun.testId);
                if (preview) latestResult = {
                    ...preview,
                    partial: latestRun.status === 'partial',
                    estimatedCostUsd: Number(latestRun.estimatedCostUsd) || 0,
                    estimatedCostVnd: Number(latestRun.estimatedCostVnd) || 0,
                    finishedAt: latestRun.finishedAt || null,
                };
            }
        }
        catch {
            return res.status(503).json({ success: false, code: 'AI_TEST_LEDGER_UNAVAILABLE', message: 'Không đọc được sổ giới hạn thử nghiệm; tính năng đang tạm khóa.' });
        }
        return res.json({ success: true, data: {
            enabled: isEnabled(), model: MODEL, dailyLimit: DAILY_LIMIT,
            estimatedUsdPerImage: ESTIMATED_USD_PER_IMAGE,
            estimatedVndPerImage: Math.ceil(ESTIMATED_USD_PER_IMAGE * ESTIMATED_VND_PER_USD),
            estimatedUsdPerBatch: Number((3 * ESTIMATED_USD_PER_IMAGE).toFixed(8)),
            estimatedVndPerBatch: 3 * Math.ceil(ESTIMATED_USD_PER_IMAGE * ESTIMATED_VND_PER_USD),
            previewTtlMinutes: Math.round(defaultStore.TTL_MS / 60000), usage, latestResult,
        } });
    }

    async function create(req, res) {
        res.set('Cache-Control', 'no-store');
        const denied = denyNonAdmin(req, res);
        if (denied) return denied;
        const adminId = String(req.user?.id ?? '');
        const idempotencyKey = req.get?.('Idempotency-Key') || req.headers?.['idempotency-key'];
        if (!isEnabled()) return res.status(404).json({ success: false, code: 'AI_ADMIN_TEST_DISABLED', message: 'Chế độ thử nghiệm AI đang tắt.' });
        const accountId = String(env.CLOUDFLARE_ACCOUNT_ID || '').trim();
        const token = String(env.CLOUDFLARE_API_TOKEN || '').trim();
        if (!/^[a-f\d]{32}$/i.test(accountId) || !token) return res.status(503).json({ success: false, code: 'AI_PROVIDER_NOT_CONFIGURED', message: 'Cloudflare AI chưa được cấu hình trên máy chủ.' });
        const description = typeof req.body?.description === 'string' ? req.body.description.normalize('NFC').trim() : '';
        if (!description || description.length > MAX_PROMPT_LENGTH) return res.status(400).json({ success: false, code: 'AI_PROMPT_INVALID', message: `Mô tả phải dài từ 1 đến ${MAX_PROMPT_LENGTH} ký tự.` });
        if (!req.file) return res.status(400).json({ success: false, code: 'AI_REFERENCE_REQUIRED', message: 'Vui lòng tải lên một ảnh tham khảo.' });
        try {
            validateReferenceImage(req.file);
            buildVariantPrompts(description);
        } catch (error) {
            return res.status(error.status || 400).json({ success: false, code: error.code || 'AI_INPUT_INVALID', message: error.message });
        }
        if (!adminId) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', message: 'Bạn cần đăng nhập lại.' });
        if (activeAdmins.has(adminId)) return res.status(429).json({ success: false, code: 'AI_TEST_BUSY', message: 'Đang có lượt thử chạy. Hãy đợi lượt đó hoàn tất.' });

        let reservation;
        try { reservation = await ledger.reserve(adminId, idempotencyKey); }
        catch {
            return res.status(503).json({ success: false, code: 'AI_TEST_LEDGER_UNAVAILABLE', message: 'Không thể ghi nhận lượt thử an toàn; chưa gọi dịch vụ tạo ảnh.' });
        }
        if (!reservation.allowed) {
            const messages = {
                AI_TEST_IDEMPOTENCY_REQUIRED: 'Thiếu mã chống gửi trùng. Tải lại trang thử nghiệm rồi thử lại.',
                AI_TEST_DAILY_LIMIT: `Đã đạt giới hạn ${reservation.dailyLimit} lượt thử hôm nay.`,
                AI_TEST_BUDGET_REACHED: 'Đã đạt ngân sách thử nghiệm tối đa 100.000đ.',
            };
            return res.status(reservation.code === 'AI_TEST_IDEMPOTENCY_REQUIRED' ? 400 : 429).json({ success: false, code: reservation.code, message: messages[reservation.code] || 'Không thể bắt đầu lượt thử.' });
        }
        if (reservation.replay) {
            const prior = reservation.run;
            if (prior.status === 'reserved') return res.status(409).json({ success: false, code: 'AI_TEST_BUSY', message: 'Lượt thử cùng mã đang được xử lý.' });
            if (prior.testId) {
                const preview = await store.getOwnedPreview(adminId, prior.testId);
                if (preview) return res.status(200).json({ success: true, data: { ...preview, partial: prior.status === 'partial', estimatedCostVnd: prior.estimatedCostVnd, estimatedCostUsd: prior.estimatedCostUsd, replayed: true } });
            }
            return res.status(409).json({ success: false, code: 'AI_TEST_ALREADY_PROCESSED', message: 'Lượt này đã được xử lý. Không gửi lại để tránh phát sinh thêm inference.' });
        }

        activeAdmins.add(adminId);
        let generation;
        let saved;
        try {
            generation = await service.generate({ description, referenceImage: req.file, requestId: reservation.run.id });
            saved = await store.save(adminId, generation.outputs, { runId: reservation.run.id });
            const run = await ledger.finish(idempotencyKey, { status: generation.partial ? 'partial' : 'complete', attempts: generation.attempts, testId: saved.id });
            console.info(JSON.stringify({ event: 'admin_ai_test_complete', requestId: reservation.run.id, model: MODEL, attempts: generation.attempts, outputCount: saved.options.length, estimatedCostUsd: run.estimatedCostUsd, estimatedCostVnd: run.estimatedCostVnd, partial: generation.partial }));
            return res.status(201).json({ success: true, data: {
                ...saved, partial: generation.partial, failure: generation.failure,
                estimatedCostUsd: run.estimatedCostUsd, estimatedCostVnd: run.estimatedCostVnd,
                usage: await ledger.summary(),
            }, message: generation.partial ? `Đã tạo ${saved.options.length} ảnh; lượt sau gặp lỗi nên đã dừng.` : 'Đã tạo đủ 3 ảnh thử nghiệm.' });
        } catch (error) {
            const attempts = Math.max(0, Math.min(3, Number(error.attempts) || 0));
            const billedAttempts = attempts || Number(generation?.attempts) || 0;
            let run;
            try { run = await ledger.finish(idempotencyKey, { status: 'failed', attempts: billedAttempts, errorCode: error.code }); }
            catch { run = null; }
            console.info(JSON.stringify({ event: 'admin_ai_test_failed', requestId: reservation.run.id, model: MODEL, attempts: billedAttempts, code: error.code || 'AI_TEST_FAILED', estimatedCostVnd: run?.estimatedCostVnd || 0 }));
            const status = [400, 404, 429, 502, 503, 504].includes(error.status) ? error.status : 502;
            return res.status(status).json({ success: false, code: error.code || 'AI_TEST_FAILED', message: error.message || 'Không thể tạo ảnh thử nghiệm.' });
        } finally {
            activeAdmins.delete(adminId);
        }
    }

    async function image(req, res) {
        const denied = denyNonAdmin(req, res);
        if (denied) return denied;
        const index = Number(req.params.index);
        const found = await store.getOwnedImage(req.user.id, req.params.testId, index);
        if (!found) return res.status(404).json({ success: false, code: 'AI_TEST_IMAGE_NOT_FOUND', message: 'Ảnh thử nghiệm đã hết hạn hoặc không tồn tại.' });
        const mime = EXTENSION_MIME[found.ext];
        if (!mime) return res.status(404).json({ success: false, code: 'AI_TEST_IMAGE_NOT_FOUND', message: 'Ảnh thử nghiệm không tồn tại.' });
        res.set({ 'Content-Type': mime, 'Content-Length': String(found.buffer.length), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.status(200).end(found.buffer);
    }

    async function savePreview(req, res) {
        res.set('Cache-Control', 'no-store');
        const denied = denyNonAdmin(req, res);
        if (denied) return denied;
        const previewId = typeof req.body?.previewId === 'string' ? req.body.previewId : '';
        if (!previewId) return res.status(400).json({ success: false, code: 'AI_TEST_PREVIEW_REQUIRED', message: 'Không tìm thấy lượt thử cần lưu.' });
        try {
            const saved = await store.savePermanently(req.user.id, previewId);
            if (!saved) return res.status(404).json({ success: false, code: 'AI_TEST_PREVIEW_NOT_FOUND', message: 'Ảnh thử đã hết hạn hoặc không thuộc tài khoản của bạn.' });
            return res.status(200).json({ success: true, data: saved, message: 'Đã lưu ảnh thử nghiệm vào kho riêng.' });
        } catch {
            return res.status(500).json({ success: false, code: 'AI_TEST_SAVE_FAILED', message: 'Chưa thể lưu ảnh thử nghiệm. Vui lòng thử lại sau.' });
        }
    }

    async function savedPreviews(req, res) {
        res.set('Cache-Control', 'private, no-store');
        const denied = denyNonAdmin(req, res);
        if (denied) return denied;
        try {
            const items = await store.listSaved(req.user.id);
            return res.json({ success: true, data: items });
        } catch {
            return res.status(503).json({ success: false, code: 'AI_TEST_SAVED_UNAVAILABLE', message: 'Chưa thể đọc kho ảnh đã lưu.' });
        }
    }

    async function savedImage(req, res) {
        const denied = denyNonAdmin(req, res);
        if (denied) return denied;
        const index = Number(req.params.index);
        const found = await store.getOwnedSavedImage(req.user.id, req.params.savedId, index);
        if (!found) return res.status(404).json({ success: false, code: 'AI_TEST_SAVED_IMAGE_NOT_FOUND', message: 'Ảnh đã lưu không tồn tại hoặc không thuộc tài khoản của bạn.' });
        const mime = EXTENSION_MIME[found.ext];
        if (!mime) return res.status(404).json({ success: false, code: 'AI_TEST_SAVED_IMAGE_NOT_FOUND', message: 'Ảnh đã lưu không tồn tại.' });
        res.set({ 'Content-Type': mime, 'Content-Length': String(found.buffer.length), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.status(200).end(found.buffer);
    }

    return { capability, create, image, savePreview, savedPreviews, savedImage };
}

module.exports = { createHandmadeAdminAiTestController };
