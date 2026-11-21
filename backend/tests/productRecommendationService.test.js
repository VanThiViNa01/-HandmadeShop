const test = require('node:test');
const assert = require('node:assert/strict');
const { rankSimilarProducts, rankForYouProducts, rankPopularProducts, rankNeedProducts } = require('../src/services/productRecommendationService');

const item = (id, overrides = {}) => ({ id, category_id: 1, category_name: 'Thú bông len', name: `Thú len ${id}`, description: 'Sản phẩm len handmade', price: 100000, stock_quantity: 2, status: 'active', total_sold: 0, favorite_count: 0, ...overrides });

test('same category ranks ahead of a similar priced product in another category', () => {
    const reference = item(1);
    const sameCategory = item(2, { total_sold: 0 });
    const otherCategory = item(3, { category_id: 2, category_name: 'Hoa len', name: 'Món khác', description: 'Khác', price: 150000 });
    const ranked = rankSimilarProducts({ reference, candidates: [otherCategory, sameCategory] });
    assert.deepEqual(ranked.map((row) => row.id), [2, 3]);
    assert.ok(ranked[0].recommendation_score > ranked[1].recommendation_score);
});

test('similar suggestions exclude current item, hidden/out-of-stock items, and duplicate ids', () => {
    const ranked = rankSimilarProducts({
        reference: item(1),
        candidates: [item(1), item(2), item(2), item(3, { status: 'inactive' }), item(4, { stock_quantity: 0 }), item(5, { status: 'out_of_stock' }), { id: 6, category_id: 1, price: 1000 }],
    });
    assert.deepEqual(ranked.map((row) => row.id), [2]);
});

test('tie ordering is stable by popularity then numeric id', () => {
    const candidates = [item(9), item(4), item(7)];
    const one = rankSimilarProducts({ reference: item(1), candidates }).map((row) => row.id);
    const two = rankSimilarProducts({ reference: item(1), candidates: [...candidates].reverse() }).map((row) => row.id);
    assert.deepEqual(one, [4, 7, 9]);
    assert.deepEqual(two, one);
});

test('no behavior uses a popularity fallback without claiming personalization', () => {
    const ranked = rankForYouProducts({ signals: [], candidates: [item(1, { total_sold: 1 }), item(2, { favorite_count: 5 })] });
    assert.equal(ranked[0].id, 2);
    assert.deepEqual(ranked, rankPopularProducts({ candidates: [item(1, { total_sold: 1 }), item(2, { favorite_count: 5 })] }));
});

test('for-you combines favorite, cart, and completed-purchase weights for the same product', () => {
    const reference = item(1);
    const candidate = item(2);
    const combined = rankForYouProducts({
        signals: [
            { ...reference, signal_strength: 3, behavior_type: 'favorite' },
            { ...reference, signal_strength: 2, behavior_type: 'cart' },
            { ...reference, signal_strength: 5, behavior_type: 'purchase' },
        ],
        candidates: [candidate],
    });
    const purchaseOnly = rankForYouProducts({
        signals: [{ ...reference, signal_strength: 5, behavior_type: 'purchase' }],
        candidates: [candidate],
    });
    assert.equal(combined[0].id, 2);
    assert.ok(combined[0].recommendation_score > purchaseOnly[0].recommendation_score);
    assert.ok(combined.every((row) => !('email' in row) && !('user_id' in row)));
});

test('for-you keeps interacted products as low-priority options when inventory is sparse', () => {
    const ranked = rankForYouProducts({
        signals: [{ ...item(1), signal_strength: 3, behavior_type: 'favorite' }],
        candidates: [item(1), item(2)],
    });
    assert.equal(ranked.length, 2);
    assert.ok(ranked.some((product) => product.id === 1));
    assert.equal(ranked[0].id, 2);
});

test('older behavior loses influence with a 45 day half-life', () => {
    const now = Date.parse('2026-11-18T00:00:00Z');
    const reference = item(1);
    const candidate = item(2);
    const fresh = rankForYouProducts({ signals: [{ ...reference, signal_strength: 3, event_at: '2026-11-18T00:00:00Z' }], candidates: [candidate], now });
    const old = rankForYouProducts({ signals: [{ ...reference, signal_strength: 3, event_at: '2026-08-20T00:00:00Z' }], candidates: [candidate], now });
    assert.ok(old[0].recommendation_score < fresh[0].recommendation_score);
});

test('a product view starts at one point and decays from last_counted_at', () => {
    const now = Date.parse('2026-11-19T00:00:00Z');
    const reference = item(1);
    const candidate = item(2);
    const viewed = rankForYouProducts({
        signals: [{ ...reference, signal_strength: 1, behavior_type: 'view', event_at: '2026-11-19T00:00:00Z' }],
        candidates: [candidate],
        now,
    });
    const favorited = rankForYouProducts({
        signals: [{ ...reference, signal_strength: 3, behavior_type: 'favorite', event_at: '2026-11-19T00:00:00Z' }],
        candidates: [candidate],
        now,
    });
    assert.equal(viewed[0].recommendation_score * 3, favorited[0].recommendation_score);
    const olderView = rankForYouProducts({
        signals: [{ ...reference, signal_strength: 1, behavior_type: 'view', event_at: '2026-10-05T00:00:00Z' }],
        candidates: [candidate],
        now,
    });
    assert.ok(olderView[0].recommendation_score < viewed[0].recommendation_score);
});

test('a recently viewed product remains eligible while a close alternative can rank ahead', () => {
    const now = Date.parse('2026-11-19T00:00:00Z');
    const viewedProduct = item(25, {
        name: 'Hoa Bé Ngủ Ngoan',
        description: 'Hoa len móc thủ công quà tặng',
        price: 200000,
    });
    const similarAlternative = item(26, {
        name: 'Hoa Bé Ngủ Ngoan màu hồng',
        description: 'Hoa len móc thủ công quà tặng',
        price: 200000,
    });
    const ranked = rankForYouProducts({
        signals: [{
            ...viewedProduct,
            signal_strength: 1,
            behavior_type: 'view',
            event_at: '2026-11-19T00:00:00Z',
        }],
        candidates: [viewedProduct, similarAlternative],
        now,
    });

    assert.deepEqual(ranked.map((product) => product.id), [26, 25]);
    assert.ok(ranked.find((product) => product.id === 25).recommendation_score > 0);
});

test('need-based search matches real product text and returns no fabricated matches', () => {
    const products = [item(1, { name: 'Móc khóa len hoa', category_name: 'Móc khóa len' }), item(2, { name: 'Bó hoa len' })];
    assert.equal(rankNeedProducts({ query: 'móc khóa len tặng bạn', candidates: products })[0].id, 1);
    assert.deepEqual(rankNeedProducts({ query: 'sản phẩm không tồn tại', candidates: products }), []);
});

test('recommendation limit is capped at six', () => {
    const ranked = rankPopularProducts({ candidates: Array.from({ length: 12 }, (_, index) => item(index + 1, { total_sold: index })), limit: 99 });
    assert.equal(ranked.length, 6);
});
