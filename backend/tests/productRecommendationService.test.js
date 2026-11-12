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

test('for-you ranking uses only supplied behavior product data and excludes those products', () => {
    const ranked = rankForYouProducts({ signals: [item(1, { signal_strength: 3 })], candidates: [item(1), item(2), item(3, { category_id: 2, name: 'Different', description: 'other', price: 300000 })] });
    assert.equal(ranked[0].id, 2);
    assert.ok(ranked.every((row) => !('email' in row) && !('user_id' in row)));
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
