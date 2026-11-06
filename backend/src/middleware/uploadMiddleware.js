const fs = require("fs");
const path = require("path");
const multer = require("multer");
const { imageMetadataMatches, validateImageContent } = require("../utils/imageValidation");

const uploadsRoot = require("../config/uploadRoot");
const customRequestUploadDir = path.join(uploadsRoot, "custom-requests");
const designSampleUploadDir = path.join(uploadsRoot, "design-samples");
const productUploadDir = path.join(uploadsRoot, "products");
const categoryUploadDir = path.join(uploadsRoot, "categories");

[customRequestUploadDir, designSampleUploadDir, productUploadDir, categoryUploadDir].forEach((uploadDir) => {
    if (!fs.existsSync(uploadDir)) {
        fs.mkdirSync(uploadDir, { recursive: true });
    }
});

const createStorage = (uploadDir) => multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const safeName = file.originalname
            .toLowerCase()
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9.]+/g, "-")
            .replace(/^-+|-+$/g, "");

        cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}-${safeName}`);
    }
});

const imageFileFilter = (req, file, cb) => {
    if (!imageMetadataMatches(file.mimetype, file.originalname)) {
        return cb(new Error('MIME và phần mở rộng phải cùng là JPG/JPEG, PNG hoặc WEBP.'));
    }
    return cb(null, true);
};

// Only inspect/remove files created by this upload. Existing images are never scanned or rewritten.
const validateUploadedImages = async (req) => {
    const files = req.file ? [req.file] : (req.files || []);
    try {
        for (const file of files) {
            const buffer = await fs.promises.readFile(file.path);
            if (!validateImageContent(buffer, file.mimetype, file.originalname)) {
                throw new Error('Nội dung ảnh không hợp lệ hoặc không khớp định dạng JPG/JPEG, PNG, WEBP.');
            }
        }
    } catch (error) {
        await Promise.all(files.map((file) => fs.promises.unlink(file.path).catch(() => {})));
        delete req.file;
        delete req.files;
        throw error;
    }
};

const createImageUpload = (uploadDir) => multer({
    storage: createStorage(uploadDir),
    fileFilter: imageFileFilter,
    limits: {
        fileSize: 5 * 1024 * 1024
    }
});

const uploadCustomRequestImages = createImageUpload(customRequestUploadDir);
const uploadDesignSampleImage = createImageUpload(designSampleUploadDir);
const uploadProductImage = createImageUpload(productUploadDir);
const uploadCategoryImage = createImageUpload(categoryUploadDir);
const uploadCombinedRequestImages = multer({
    storage: multer.memoryStorage(),
    fileFilter: imageFileFilter,
    limits: { fileSize: 5 * 1024 * 1024, files: 5 }
});
const uploadAiReferenceImages = multer({
    storage: multer.memoryStorage(),
    fileFilter: imageFileFilter,
    limits: { fileSize: 5 * 1024 * 1024, files: 5 }
});
const uploadOptionalAiReference = multer({
    storage: multer.memoryStorage(),
    fileFilter: imageFileFilter,
    limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 4, fieldSize: 16 * 1024, parts: 5 }
});

const handleUploadError = (res, error, fileSizeMessage, fallbackMessage) => {
    if (error instanceof multer.MulterError && error.code === "LIMIT_FILE_SIZE") {
        return res.status(400).json({
            success: false,
            message: fileSizeMessage
        });
    }

    return res.status(400).json({
        success: false,
        message: error.message || fallbackMessage
    });
};

const handleCustomRequestImagesUpload = (req, res, next) => {
    uploadCustomRequestImages.array("images", 5)(req, res, async (error) => {
        if (!error) {
            try { await validateUploadedImages(req); return next(); }
            catch (validationError) { error = validationError; }
        }

        return handleUploadError(
            res,
            error,
            "Mỗi ảnh tham khảo tối đa 5MB",
            "Ảnh tham khảo không hợp lệ"
        );
    });
};

const handleCombinedRequestImagesUpload = (req, res, next) => {
    uploadCombinedRequestImages.array("images", 5)(req, res, (error) => {
        if (error) return handleUploadError(res, error, "Mỗi ảnh tham khảo tối đa 5MB", "Ảnh tham khảo không hợp lệ");
        const files = req.files || [];
        if (files.some(file => !validateImageContent(file.buffer, file.mimetype, file.originalname))) {
            return res.status(400).json({ success: false, message: "Ảnh tham khảo không hợp lệ" });
        }
        return next();
    });
};

const handleAiReferenceImagesUpload = (req, res, next) => {
    uploadAiReferenceImages.array("images", 5)(req, res, (error) => {
        if (error) return handleUploadError(res, error, "Mỗi ảnh tham khảo tối đa 5MB", "Ảnh tham khảo không hợp lệ");
        const files = req.files || [];
        if (files.some(file => !validateImageContent(file.buffer, file.mimetype, file.originalname))) {
            return res.status(400).json({ success: false, code: 'AI_REFERENCE_INVALID', message: "Ảnh tham khảo không hợp lệ" });
        }
        return next();
    });
};

// Customer preview accepts an optional single reference in memory only; original
// customer attachments still use the existing disk-backed request upload route.
const handleOptionalAiReferenceUpload = (req, res, next) => {
    uploadOptionalAiReference.single("reference")(req, res, (error) => {
        if (error) return handleUploadError(res, error, "Ảnh tham khảo tối đa 5MB", "Ảnh tham khảo không hợp lệ");
        if (req.file && !validateImageContent(req.file.buffer, req.file.mimetype, req.file.originalname)) {
            return res.status(400).json({ success: false, code: 'AI_REFERENCE_INVALID', message: 'Ảnh tham khảo không hợp lệ.' });
        }
        return next();
    });
};

// Isolated admin image-generation test accepts exactly one validated reference image.
const handleAdminAiTestReferenceUpload = (req, res, next) => {
    uploadAiReferenceImages.single("reference")(req, res, (error) => {
        if (error) return handleUploadError(res, error, "Ảnh tham khảo tối đa 5MB", "Ảnh tham khảo không hợp lệ");
        const file = req.file;
        if (!file || !validateImageContent(file.buffer, file.mimetype, file.originalname)) {
            return res.status(400).json({ success: false, code: "AI_REFERENCE_INVALID", message: "Vui lòng tải lên một ảnh JPG, PNG hoặc WEBP hợp lệ." });
        }
        return next();
    });
};

const handleCombinedDesignSamplesUpload = (req, res, next) => {
    uploadDesignSampleImage.array("images", 3)(req, res, async (error) => {
        if (!error) {
            try { await validateUploadedImages(req); return next(); }
            catch (validationError) { error = validationError; }
        }
        const files = req.files || [];
        await Promise.all(files.map(file => fs.promises.unlink(file.path).catch(() => {})));
        return handleUploadError(res, error, "Mỗi ảnh mẫu tối đa 5MB", "Ảnh mẫu thiết kế không hợp lệ");
    });
};

const handleDesignSampleUpload = (req, res, next) => {
    uploadDesignSampleImage.single("image")(req, res, async (error) => {
        if (!error) {
            try { await validateUploadedImages(req); return next(); }
            catch (validationError) { error = validationError; }
        }

        return handleUploadError(
            res,
            error,
            "Ảnh mẫu thiết kế tối đa 5MB",
            "Ảnh mẫu thiết kế không hợp lệ"
        );
    });
};

const handleProductImageUpload = (req, res, next) => {
    uploadProductImage.single("image")(req, res, async (error) => {
        if (!error) {
            try { await validateUploadedImages(req); return next(); }
            catch (validationError) { error = validationError; }
        }

        return handleUploadError(
            res,
            error,
            "Ảnh sản phẩm tối đa 5MB",
            "Ảnh sản phẩm không hợp lệ"
        );
    });
};

const handleCategoryImageUpload = (req, res, next) => {
    uploadCategoryImage.single("image")(req, res, async (error) => {
        if (!error) {
            try { await validateUploadedImages(req); return next(); }
            catch (validationError) { error = validationError; }
        }

        return handleUploadError(
            res,
            error,
            "Ảnh danh mục tối đa 5MB",
            "Ảnh danh mục không hợp lệ"
        );
    });
};

module.exports = {
    uploadCustomRequestImages,
    handleCustomRequestImagesUpload,
    handleDesignSampleUpload,
    handleCombinedDesignSamplesUpload,
    handleCombinedRequestImagesUpload,
    handleAiReferenceImagesUpload,
    handleOptionalAiReferenceUpload,
    handleAdminAiTestReferenceUpload,
    handleProductImageUpload,
    handleCategoryImageUpload
};
