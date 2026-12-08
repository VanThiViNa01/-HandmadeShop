const test = require('node:test');
const assert = require('node:assert/strict');
const { rankSimilarProducts, rankForYouProducts, rankForYouProductsWithMeta, rankPopularProducts, rankNeedProducts, getInterestCategories, getInterestCategoryScores } = require('../src/services/productRecommendationService');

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
    const now = Date.parse('2026-11-18T00:00:00Z');
    const reference = item(1);
    const candidate = item(2);
    const combined = rankForYouProducts({
        signals: [
            { ...reference, signal_strength: 3, behavior_type: 'favorite', event_at: '2026-11-18T00:00:00Z' },
            { ...reference, signal_strength: 2, behavior_type: 'cart', event_at: '2026-11-18T00:00:00Z' },
            { ...reference, signal_strength: 5, behavior_type: 'purchase', event_at: '2026-11-18T00:00:00Z' },
        ],
        candidates: [candidate],
        now,
    });
    const purchaseOnly = rankForYouProducts({
        signals: [{ ...reference, signal_strength: 5, behavior_type: 'purchase', event_at: '2026-11-18T00:00:00Z' }],
        candidates: [candidate],
        now,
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

test('older behavior loses influence with a 30 day half-life', () => {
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

test('a recently viewed product is prioritized with an honest reason while close alternatives remain eligible', () => {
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

    assert.equal(ranked[0].id, 25);
    assert.ok(ranked.some((product) => product.id === 26));
    assert.equal(ranked.find((product) => product.id === 25).reason_code, 'recently_viewed_product');
    assert.equal(ranked.find((product) => product.id === 25).reason, 'Bạn vừa xem sản phẩm này');
});

test('need-based search matches real product text and returns no fabricated matches', () => {
    const products = [item(1, { name: 'Móc khóa len hoa', category_name: 'Móc khóa len' }), item(2, { name: 'Bó hoa len' })];
    assert.equal(rankNeedProducts({ query: 'móc khóa len tặng bạn', candidates: products })[0].id, 1);
    assert.deepEqual(rankNeedProducts({ query: 'sản phẩm không tồn tại', candidates: products }), []);
});

test('popular recommendation limit is capped at ten', () => {
    const ranked = rankPopularProducts({ candidates: Array.from({ length: 12 }, (_, index) => item(index + 1, { total_sold: index })), limit: 99 });
    assert.equal(ranked.length, 10);
});

test('recommendation reasons name the strongest real interaction signal', () => {
    const reference = item(1, { category_id: 2, category_name: 'Hoa len', name: 'Bó hoa len pastel' });
    const similar = item(2, { category_id: 2, category_name: 'Hoa len', name: 'Bó hoa len hồng' });
    const ranked = rankForYouProducts({
        signals: [{ ...reference, signal_strength: 5, behavior_type: 'favorite', event_at: '2026-11-18T00:00:00Z' }],
        candidates: [similar],
        now: Date.parse('2026-11-18T00:00:00Z'),
    });
    assert.equal(ranked[0].reason_code, 'interest_category');
    assert.equal(ranked[0].reason, 'Thuộc danh mục bạn quan tâm');
});

test('recent favorites outweigh weaker cart and view signals', () => {
    const favoriteRef = item(10, { category_id: 2, name: 'Hoa len pastel' });
    const cartRef = item(11, { category_id: 3, name: 'Túi len nhỏ', description: 'móc len' });
    const viewedRef = item(12, { category_id: 4, name: 'Móc khóa', description: 'len' });
    const candidate = item(20, { category_id: 8, name: 'Hoa len mini', description: 'len pastel' });
    const ranked = rankForYouProducts({
        signals: [
            { ...favoriteRef, signal_strength: 5, behavior_type: 'favorite', event_at: '2026-11-18T00:00:00Z' },
            { ...cartRef, signal_strength: 3, behavior_type: 'cart', event_at: '2026-11-18T00:00:00Z' },
            { ...viewedRef, signal_strength: 1, behavior_type: 'view', event_at: '2026-11-18T00:00:00Z' },
        ],
        candidates: [candidate],
        now: Date.parse('2026-11-18T00:00:00Z'),
    });
    assert.equal(ranked[0].reason_code, 'similar_to_favorite');
    assert.match(ranked[0].reason, /yêu thích/);
});

test('personalized results diversify categories while retaining a full list when inventory is narrow', () => {
    const references = [item(100, { category_id: 1, name: 'Thú len' })];
    const signals = [{ ...references[0], signal_strength: 5, behavior_type: 'favorite' }];
    const candidates = [
        ...Array.from({ length: 5 }, (_, index) => item(index + 1, { category_id: 1, name: `Thú len ${index}` })),
        item(6, { category_id: 2, category_name: 'Hoa len', name: 'Thú len hoa' }),
        item(7, { category_id: 3, category_name: 'Túi len', name: 'Thú len túi' }),
    ];
    const ranked = rankForYouProducts({ signals, candidates, limit: 6 });
    assert.equal(ranked.length, 6);
    assert.ok(new Set(ranked.map((product) => product.category_id)).size >= 2);
    assert.deepEqual(rankForYouProducts({ signals, candidates: candidates.slice(0, 2), limit: 6 }).length, 2);
});

test('interest categories use private signal aggregates and require sufficient evidence', () => {
    const signals = [
        { ...item(1, { category_id: 4, category_name: 'Hoa len' }), signal_strength: 5, behavior_type: 'favorite', event_at: '2026-11-18T00:00:00Z' },
        { ...item(2, { category_id: 4, category_name: 'Hoa len' }), signal_strength: 1, behavior_type: 'view', event_at: '2026-11-18T00:00:00Z' },
        { ...item(3, { category_id: 5, category_name: 'Thú len' }), signal_strength: 1, behavior_type: 'view', event_at: '2026-11-18T00:00:00Z' },
    ];
    assert.deepEqual(getInterestCategories({ signals, now: Date.parse('2026-11-18T00:00:00Z') }), [
        { category_id: 4, category_name: 'Hoa len' },
        { category_id: 5, category_name: 'Thú len' },
    ]);
    assert.deepEqual(getInterestCategories({ signals: [signals[2]], now: Date.parse('2026-11-18T00:00:00Z') }), [
        { category_id: 5, category_name: 'Thú len' },
    ]);
});

test('popular fallback provides honest popularity reasons without personalization claims', () => {
    const ranked = rankPopularProducts({ candidates: [item(1, { favorite_count: 4 }), item(2, { total_sold: 3 })] });
    assert.deepEqual(ranked.map(({ reason_code }) => reason_code), ['popular', 'popular']);
    assert.ok(ranked.every(({ reason }) => !/bạn|sở thích|quan tâm/i.test(reason)));
});

test('for-you and popular results only include active products that are in stock', () => {
    const reference = item(100);
    const candidates = [
        item(1, { name: 'Thú len tương tự' }),
        item(2, { status: 'inactive', name: 'Thú len đã ẩn' }),
        item(3, { stock_quantity: 0, name: 'Thú len hết hàng' }),
        item(4, { status: 'out_of_stock', stock_quantity: 4, name: 'Thú len ngừng bán' }),
    ];
    const personalized = rankForYouProducts({ signals: [{ ...reference, behavior_type: 'favorite', signal_strength: 5 }], candidates });
    const popular = rankPopularProducts({ candidates });
    assert.deepEqual(personalized.map(({ id }) => id), [1]);
    assert.deepEqual(popular.map(({ id }) => id), [1]);
});

test('two accounts with different signals receive recommendations from their own interests', () => {
    const candidates = [
        item(1, { category_id: 1, category_name: 'Thú bông len', name: 'Thú bông mèo' }),
        item(2, { category_id: 2, category_name: 'Hoa len', name: 'Bó hoa len' }),
    ];
    const first = rankForYouProducts({ signals: [{ ...item(20, { category_id: 1, category_name: 'Thú bông len' }), behavior_type: 'favorite', signal_strength: 5 }], candidates });
    const second = rankForYouProducts({ signals: [{ ...item(21, { category_id: 2, category_name: 'Hoa len' }), behavior_type: 'favorite', signal_strength: 5 }], candidates });
    assert.equal(first[0].category_id, 1);
    assert.equal(second[0].category_id, 2);
});

test('recommendation allocation flexes across accumulated categories and caps at ten', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const signals = [
        { ...item(100, { category_id: 2, category_name: 'Hoa len', name: 'Hoa len pastel' }), behavior_type: 'view', signal_strength: 1, event_at: '2026-11-27T11:30:00Z' },
        { ...item(101, { category_id: 3, category_name: 'Thú len', name: 'Thú len bông' }), behavior_type: 'favorite', signal_strength: 5, event_at: '2026-10-01T12:00:00Z' },
    ];
    const candidates = [
        ...Array.from({ length: 3 }, (_, i) => item(i + 1, { category_id: 2, category_name: 'Hoa len', name: `Hoa len pastel ${i}` })),
        ...Array.from({ length: 2 }, (_, i) => item(i + 4, { category_id: 3, category_name: 'Thú len', name: `Thú len bông ${i}` })),
        item(6, { category_id: 4, category_name: 'Phụ kiện', name: 'Túi đựng len' }),
    ];
    const result = rankForYouProductsWithMeta({ signals, candidates, now });
    assert.equal(result.mode, 'personalized');
    assert.equal(result.strategy, 'accumulated_multi_interest');
    assert.equal(result.data.length, 6);
    assert.ok(result.allocation.by_category.length >= 2);
    assert.equal(result.allocation.by_category.reduce((sum, entry) => sum + entry.count, 0) + result.allocation.popular_fallback, 6);
    assert.ok(result.allocation.popular_fallback >= 0);
});

test('a recent order becomes a strong current need, is distinct from purchase, and is not repeated when alternatives exist', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const flower = item(100, { category_id: 2, category_name: 'Hoa len', name: 'Bó hoa len pastel' });
    const yarn = item(200, { category_id: 5, category_name: 'Len sợi', name: 'Cuộn len cotton' });
    const results = rankForYouProducts({
        signals: [
            { ...flower, behavior_type: 'favorite', signal_strength: 5, event_at: '2026-10-01T12:00:00Z' },
            { ...yarn, behavior_type: 'order', signal_strength: 7, event_at: '2026-11-27T11:45:00Z' },
        ],
        candidates: [
            item(200, { category_id: 5, category_name: 'Len sợi', name: 'Cuộn len cotton' }),
            item(201, { category_id: 5, category_name: 'Len sợi', name: 'Cuộn len cotton màu kem' }),
            item(101, { category_id: 2, category_name: 'Hoa len', name: 'Bó hoa len pastel hồng' }),
        ],
        now,
    });
    assert.equal(results[0].category_id, 5);
    assert.ok(results.findIndex((product) => product.id === 200) > results.findIndex((product) => product.id === 201));
    assert.equal(results[0].reason_code, 'interest_category');
});

test('a category-supported complement fills a remaining slot with an honest reason', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const result = rankForYouProducts({
        signals: [{ ...item(100, { category_id: 5, category_name: 'Len sợi', name: 'Cuộn len cotton' }), behavior_type: 'cart', signal_strength: 3, event_at: '2026-11-27T11:30:00Z' }],
        candidates: [
            item(1, { category_id: 5, category_name: 'Len sợi', name: 'Cuộn len cotton màu kem' }),
            item(2, { category_id: 8, category_name: 'Dụng cụ đan móc', name: 'Bộ kim móc', description: 'Dụng cụ thủ công', price: 400000 }),
            item(3, { category_id: 9, category_name: 'Thú len', name: 'Móc khóa thú bông' }),
        ],
        now,
    });
    const complementary = result.find((product) => product.id === 2);
    assert.ok(complementary);
    assert.equal(complementary.reason_code, 'complementary_yarn_to_crochet_tools');
    assert.match(complementary.reason, /dụng cụ đan móc/i);
});

test('a single recent view is enough to add a category to accumulated interests', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const interests = getInterestCategories({
        signals: [{ ...item(1, { category_id: 7, category_name: 'Hoa len' }), behavior_type: 'view', signal_strength: 1, event_at: '2026-11-27T11:59:00Z' }],
        now,
    });
    assert.deepEqual(interests, [{ category_id: 7, category_name: 'Hoa len' }]);
});

test('viewing products across categories accumulates interests and balances the list by interest strength', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const signals = [
        ...[100, 101, 102, 103].map((id) => ({ ...item(id, { category_id: 1, category_name: 'Thú len' }), behavior_type: 'view', signal_strength: 1, event_at: '2026-11-27T11:30:00Z' })),
        { ...item(200, { category_id: 2, category_name: 'Hoa len' }), behavior_type: 'view', signal_strength: 1, event_at: '2026-11-27T11:20:00Z' },
        { ...item(300, { category_id: 3, category_name: 'Túi len' }), behavior_type: 'view', signal_strength: 1, event_at: '2026-11-27T11:10:00Z' },
    ];
    const candidates = [
        ...Array.from({ length: 8 }, (_, i) => item(10 + i, { category_id: 1, category_name: 'Thú len' })),
        ...Array.from({ length: 6 }, (_, i) => item(30 + i, { category_id: 2, category_name: 'Hoa len' })),
        ...Array.from({ length: 6 }, (_, i) => item(50 + i, { category_id: 3, category_name: 'Túi len' })),
    ];
    const ranked = rankForYouProductsWithMeta({ signals, candidates, now });
    const counts = Object.fromEntries(ranked.allocation.by_category.map(({ category_name, count }) => [category_name, count]));
    assert.equal(ranked.data.length, 10);
    assert.deepEqual(new Set(Object.keys(counts)), new Set(['Thú len', 'Hoa len', 'Túi len']));
    assert.ok(counts['Thú len'] > counts['Hoa len']);
    assert.ok(counts['Thú len'] < 10);
});

test('adding flower and bag views preserves earlier bear and rabbit interests', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const view = (id, categoryId, categoryName, name, minute) => ({
        ...item(id, { category_id: categoryId, category_name: categoryName, name }),
        behavior_type: 'view',
        signal_strength: 1,
        event_at: `2026-11-27T11:${String(minute).padStart(2, '0')}:00Z`,
    });
    const animals = Array.from({ length: 4 }, (_, i) => item(10 + i, {
        category_id: 1,
        category_name: 'Thú len',
        name: ['Gấu len', 'Thỏ len', 'Mèo len', 'Thú len nhỏ'][i],
    }));
    const flowers = Array.from({ length: 3 }, (_, i) => item(20 + i, {
        category_id: 2,
        category_name: 'Hoa len',
        name: ['Hoa tulip', 'Bó hoa len', 'Hoa len nhỏ'][i],
        price: 450000 + i * 100000,
    }));
    const bags = Array.from({ length: 3 }, (_, i) => item(30 + i, {
        category_id: 3,
        category_name: 'Túi len',
        name: ['Túi len nhỏ', 'Túi len hoa', 'Túi len đeo vai'][i],
    }));
    const candidates = [...animals, ...flowers, ...bags];
    const signals = [
        view(10, 1, 'Thú len', 'Gấu len', 50),
        view(11, 1, 'Thú len', 'Thỏ len', 51),
    ];
    const afterAnimals = rankForYouProductsWithMeta({ signals, candidates, now });
    assert.deepEqual(afterAnimals.allocation.by_category.map((entry) => entry.category_name), ['Thú len']);
    assert.ok(afterAnimals.data.some((product) => product.id === 10 && product.reason === 'Bạn vừa xem sản phẩm này'));
    assert.ok(afterAnimals.data.some((product) => product.id === 11 && product.reason === 'Bạn vừa xem sản phẩm này'));

    signals.push(view(20, 2, 'Hoa len', 'Hoa tulip', 52));
    const afterFlowers = rankForYouProductsWithMeta({ signals, candidates, now });
    assert.deepEqual(new Set(afterFlowers.allocation.by_category.map((entry) => entry.category_name)), new Set(['Thú len', 'Hoa len']));
    assert.ok(afterFlowers.data.some((product) => product.id === 20 && product.reason === 'Bạn vừa xem sản phẩm này'));
    assert.ok(afterFlowers.data.some((product) => product.category_id === 1));

    signals.push(view(30, 3, 'Túi len', 'Túi len nhỏ', 53));
    const afterBags = rankForYouProductsWithMeta({ signals, candidates, now, limit: 5 });
    assert.deepEqual(new Set(afterBags.allocation.by_category.map((entry) => entry.category_name)), new Set(['Thú len', 'Hoa len', 'Túi len']));
    assert.equal(afterBags.data.length, 5);
    assert.equal(new Set(afterBags.data.map((product) => product.id)).size, 5);
    assert.equal(afterBags.allocation.by_category.reduce((sum, entry) => sum + entry.count, 0), 5);
    assert.ok(afterBags.data.some((product) => product.id === 30 && product.reason === 'Bạn vừa xem sản phẩm này'));
});

test('repeated deliberate searches strengthen a category signal while remaining capped by the client contract', () => {
    const candidates = [item(1, { category_id: 2, category_name: 'Hoa len', name: 'Bó hoa len pastel' })];
    const once = getInterestCategoryScores({ searches: [{ query: 'hoa len', search_count: 1 }], candidates, now: Date.parse('2026-11-27T12:00:00Z') });
    const repeated = getInterestCategoryScores({ searches: [{ query: 'hoa len', search_count: 3 }], candidates, now: Date.parse('2026-11-27T12:00:00Z') });
    assert.equal(repeated[0].score, once[0].score * 3);
});

test('distinctive search terms prevent the generic word len from spreading a specific category interest', () => {
    const candidates = [
        item(1, { category_id: 1, category_name: 'Hoa len', name: 'Bó hoa len', description: 'Hoa len thủ công' }),
        item(2, { category_id: 2, category_name: 'Thú len', name: 'Gấu len', description: 'Thú bông len' }),
        item(3, { category_id: 3, category_name: 'Túi len', name: 'Túi len nhỏ', description: 'Túi móc len' }),
    ];
    const categoryScores = getInterestCategoryScores({
        searches: [{ query: 'hoa len', search_count: 1 }],
        candidates,
        now: Date.parse('2026-11-27T12:00:00Z'),
    });

    assert.deepEqual(categoryScores.map(({ category_name, score }) => [category_name, score]), [['Hoa len', 4]]);
});

test('search-only recommendations handle accent, case, order, and retain broad len-only discovery', () => {
    const now = Date.parse('2026-11-27T12:00:00Z');
    const candidates = [
        item(1, { category_id: 1, category_name: 'Hoa len', name: 'Bó hoa len' }),
        item(2, { category_id: 2, category_name: 'Thú len', name: 'Gấu len' }),
        item(3, { category_id: 3, category_name: 'Túi len', name: 'Túi len nhỏ' }),
    ];
    const query = (value) => rankForYouProductsWithMeta({
        searches: [{ query: value, event_at: new Date(now).toISOString(), search_count: 1 }],
        candidates,
        limit: 1,
        now,
    });

    assert.equal(query('hoa len').data[0].id, 1);
    assert.equal(query('LEN HOA').data[0].id, 1);
    assert.equal(query('gấu len').data[0].id, 2);
    assert.equal(query('gau len').data[0].id, 2);

    const broad = rankForYouProductsWithMeta({
        searches: [{ query: 'len', event_at: new Date(now).toISOString(), search_count: 1 }],
        candidates,
        limit: 3,
        now,
    });
    assert.equal(broad.mode, 'personalized');
    assert.equal(broad.data.length, 3);
    assert.equal(new Set(broad.data.map(({ id }) => id)).size, 3);
    assert.deepEqual(new Set(broad.allocation.by_category.map(({ category_name }) => category_name)), new Set(['Hoa len', 'Thú len', 'Túi len']));
});
