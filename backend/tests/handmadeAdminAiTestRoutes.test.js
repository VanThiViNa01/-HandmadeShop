const test = require('node:test');
const assert = require('node:assert/strict');
const { requireAdmin } = require('../src/middleware/adminMiddleware');
const { createHandmadeAdminAiTestRoutes } = require('../src/routes/handmadeAdminAiTestRoutes');

test('test API routes require admin and default-disabled POST exits before upload middleware', async () => {
    const env = { HANDMADE_AI_ADMIN_TEST_ENABLED: 'false' };
    let uploads = 0;
    const authenticate = function authenticate(_req, _res, next) { next(); };
    const upload = function upload(_req, _res, next) { uploads += 1; next(); };
    const controller = {
        capability: function capability() {},
        create: function create() {},
        image: function image() {},
        savePreview: function savePreview() {},
        savedPreviews: function savedPreviews() {},
        savedImage: function savedImage() {},
    };
    const router = createHandmadeAdminAiTestRoutes({
        env,
        authenticate,
        authorizeAdmin: requireAdmin,
        upload,
        controller,
    });
    assert.deepEqual(router.stack.slice(0, 2).map((layer) => layer.handle), [authenticate, requireAdmin]);
    const capabilityRoute = router.stack.find((layer) => layer.route?.path === '/capability');
    const imageRoute = router.stack.find((layer) => layer.route?.path === '/:testId/images/:index');
    const savedImageRoute = router.stack.find((layer) => layer.route?.path === '/saved/:savedId/images/:index');
    const savedListRoute = router.stack.find((layer) => layer.route?.path === '/saved');
    const postRoute = router.stack.find((layer) => layer.route?.path === '/');
    assert.equal(capabilityRoute.route.methods.get, true);
    assert.equal(imageRoute.route.methods.get, true);
    assert.equal(savedImageRoute.route.methods.get, true);
    assert.equal(savedListRoute.route.methods.get, true);
    assert.equal(postRoute.route.methods.post, true);
    assert.deepEqual(postRoute.route.stack.map((layer) => layer.handle), [postRoute.route.stack[0].handle, upload, controller.create]);
    let statusCode = 200, nextCalled = false;
    const res = { status(code) { statusCode = code; return this; }, json() { return this; } };
    await postRoute.route.stack[0].handle({}, res, () => { nextCalled = true; });
    assert.equal(statusCode, 404);
    assert.equal(nextCalled, false);
    env.HANDMADE_AI_ADMIN_TEST_ENABLED = 'true';
    await postRoute.route.stack[0].handle({}, res, () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(uploads, 0);
});
