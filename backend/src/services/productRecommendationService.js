const normalizeText = (value) => String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();

const STOP_WORDS = new Set(['va', 'la', 'cho', 'cua', 'voi', 'nhung', 'mot', 'cac', 'ban', 'minh', 'toi', 'shop', 'san', 'pham', 'handmade']);

const tokenize = (value) => normalizeText(value)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !STOP_WORDS.has(word));

const eligibleProducts = (products) => {
    const seen = new Set();
    return (Array.isArray(products) ? products : []).filter((product) => {
        const id = Number(product?.id);
        if (!Number.isSafeInteger(id) || id < 1 || seen.has(id)) return false;
        const stock = Number(product.stock_quantity);
        const price = Number(product.price);
        if (product.status !== 'active' || !Number.isFinite(stock) || stock < 1) return false;
        if (!Number.isFinite(price) || price < 0) return false;
        seen.add(id);
        return true;
    });
};

const compareRanked = (a, b) => b.score - a.score
    || Number(b.product.total_sold || 0) - Number(a.product.total_sold || 0)
    || Number(b.product.favorite_count || 0) - Number(a.product.favorite_count || 0)
    || Number(a.product.id) - Number(b.product.id);

const textSimilarity = (left, right) => {
    const leftWords = new Set(tokenize(left));
    const rightWords = new Set(tokenize(right));
    if (!leftWords.size || !rightWords.size) return 0;
    let overlap = 0;
    for (const word of leftWords) if (rightWords.has(word)) overlap += 1;
    return overlap ? Math.min(3, overlap) : 0;
};

const nameSimilarity = (reference, candidate) => textSimilarity(reference?.name, candidate?.name);
const descriptionSimilarity = (reference, candidate) => Math.min(1, textSimilarity(reference?.description, candidate?.description));

const priceSimilarity = (reference, candidate) => {
    const referencePrice = Number(reference?.price);
    const candidatePrice = Number(candidate?.price);
    if (!Number.isFinite(referencePrice) || referencePrice <= 0 || !Number.isFinite(candidatePrice)) return 0;
    return Math.abs(candidatePrice - referencePrice) / referencePrice <= 0.2 ? 2 : 0;
};

const getSimilarityParts = (reference, candidate) => ({
    category: Number(reference?.category_id) > 0 && Number(reference.category_id) === Number(candidate.category_id) ? 4 : 0,
    name: nameSimilarity(reference, candidate),
    description: descriptionSimilarity(reference, candidate),
    price: priceSimilarity(reference, candidate),
    popularity: Number(candidate.total_sold || 0) > 0 || Number(candidate.favorite_count || 0) > 0 ? 1 : 0,
});

const baseSimilarityScore = (reference, candidate) => {
    const parts = getSimilarityParts(reference, candidate);
    const referenceText = `${reference?.name || ''} ${reference?.description || ''}`;
    const candidateText = `${candidate?.name || ''} ${candidate?.description || ''}`;
    return parts.category + textSimilarity(referenceText, candidateText) + parts.price + parts.popularity;
};

const rankSimilarProducts = ({ reference, candidates, limit = 6 }) => {
    const referenceId = Number(reference?.id);
    return eligibleProducts(candidates)
        .filter((product) => Number(product.id) !== referenceId)
        .map((product) => ({ product, score: baseSimilarityScore(reference, product) }))
        .sort(compareRanked)
        .slice(0, Math.min(6, Math.max(1, Number(limit) || 6)))
        .map(({ product, score }) => ({ ...product, recommendation_score: score }));
};

const getSignalAgeDays = (eventAt, now) => {
    const timestamp = eventAt instanceof Date ? eventAt.getTime() : Date.parse(eventAt);
    if (!Number.isFinite(timestamp)) return null;
    return Math.max(0, (now - timestamp) / 86400000);
};

const VIEWED_PRODUCT_NOVELTY_FACTOR = 0.8;
const SIGNAL_LABELS = {
    favorite: 'sản phẩm bạn yêu thích',
    cart: 'sản phẩm trong giỏ hàng',
    purchase: 'sản phẩm bạn đã mua',
    view: 'sản phẩm bạn đã xem',
};
const SIGNAL_PRIORITY = { purchase: 4, favorite: 3, cart: 2, view: 1 };
const SIGNAL_WEIGHTS = { purchase: 6, favorite: 5, cart: 3, view: 1 };

const getSignalStrength = (signal) => {
    const behavior = signal?.behavior_type;
    const configured = Number(signal?.signal_strength);
    if (Number.isFinite(configured) && configured > 0) return configured;
    return SIGNAL_WEIGHTS[behavior] || 1;
};

const getRecencyWeight = (signal, now) => {
    const ageDays = getSignalAgeDays(signal?.event_at, now);
    return ageDays === null ? 1 : Math.pow(0.5, ageDays / 30);
};

const chooseReason = (product, contributions) => {
    const ranked = contributions
        .filter((item) => item.personalizedScore > 0)
        .sort((a, b) => b.personalizedScore - a.personalizedScore
            || (SIGNAL_PRIORITY[b.behavior] || 0) - (SIGNAL_PRIORITY[a.behavior] || 0)
            || Number(b.eventAt || 0) - Number(a.eventAt || 0));
    const strongest = ranked[0];
    if (!strongest) return { reason_code: 'popular', reason: 'Được nhiều khách hàng yêu thích' };
    if (Number(strongest.reference.id) === Number(product.id)) {
        return {
            reason_code: strongest.behavior,
            reason: `Dựa trên ${SIGNAL_LABELS[strongest.behavior] || 'sở thích của bạn'}`,
        };
    }
    const part = strongest.parts.category > 0
        ? 'category'
        : strongest.parts.name > 0 || strongest.parts.description > 0
            ? 'similarity'
            : strongest.parts.price > 0 ? 'price' : null;
    if (part === 'category') return { reason_code: 'interest_category', reason: 'Thuộc danh mục bạn quan tâm' };
    if (part === 'similarity') return { reason_code: `similar_to_${strongest.behavior}`, reason: `Tương tự ${SIGNAL_LABELS[strongest.behavior] || 'sản phẩm bạn quan tâm'}` };
    if (part === 'price') return { reason_code: 'similar_price', reason: 'Có mức giá gần với sản phẩm bạn quan tâm' };
    return { reason_code: strongest.behavior, reason: `Dựa trên ${SIGNAL_LABELS[strongest.behavior] || 'sở thích của bạn'}` };
};

const diversifyRanked = (ranked, limit) => {
    const categoryLimit = Math.max(1, Math.ceil(limit / 3));
    const selected = [];
    const counts = new Map();
    for (const entry of ranked) {
        const category = Number(entry.product.category_id) || 0;
        if ((counts.get(category) || 0) >= categoryLimit) continue;
        selected.push(entry);
        counts.set(category, (counts.get(category) || 0) + 1);
        if (selected.length === limit) break;
    }
    if (selected.length < limit) {
        const selectedIds = new Set(selected.map(({ product }) => Number(product.id)));
        for (const entry of ranked) {
            if (selectedIds.has(Number(entry.product.id))) continue;
            selected.push(entry);
            if (selected.length === limit) break;
        }
    }
    return selected;
};

const getInterestCategories = ({ signals = [], now = Date.now(), limit = 3 } = {}) => {
    const totals = new Map();
    for (const signal of signals) {
        const categoryId = Number(signal?.category_id);
        const categoryName = String(signal?.category_name || '').trim();
        if (!Number.isSafeInteger(categoryId) || categoryId < 1 || !categoryName) continue;
        const contribution = getSignalStrength(signal) * getRecencyWeight(signal, now);
        const current = totals.get(categoryId) || { category_id: categoryId, category_name: categoryName, score: 0, items: new Set() };
        current.score += contribution;
        current.items.add(Number(signal.id));
        totals.set(categoryId, current);
    }
    return [...totals.values()]
        .filter((item) => item.score >= 2 || item.items.size >= 2)
        .sort((a, b) => b.score - a.score || a.category_id - b.category_id)
        .slice(0, Math.max(1, Math.min(3, Number(limit) || 3)))
        .map(({ category_id, category_name }) => ({ category_id, category_name }));
};

const rankForYouProducts = ({ signals = [], candidates, limit = 6, now = Date.now() }) => {
    const references = signals.filter((item) => item && Number(item.id) > 0);
    if (!references.length) return rankPopularProducts({ candidates, limit });

    const recentlyPurchased = new Set(references
        .filter((reference) => reference.behavior_type === 'purchase' && (getSignalAgeDays(reference.event_at, now) ?? Infinity) <= 30)
        .map((reference) => Number(reference.id)));
    const available = eligibleProducts(candidates);
    const limitCount = Math.min(6, Math.max(1, Number(limit) || 6));
    const alternatives = available.filter((product) => !recentlyPurchased.has(Number(product.id)));
    const pool = alternatives.length >= Math.min(limitCount, available.length) ? alternatives : available;

    const ranked = pool
        .map((product) => {
            const id = Number(product.id);
            const hasNonViewInteraction = references.some((reference) =>
                Number(reference.id) === id && reference.behavior_type !== 'view');
            const hasViewInteraction = references.some((reference) =>
                Number(reference.id) === id && reference.behavior_type === 'view');
            const contributions = references.map((reference) => {
                const strength = getSignalStrength(reference);
                const recency = getRecencyWeight(reference, now);
                const parts = getSimilarityParts(reference, product);
                const personalizedScore = (parts.category + parts.name + parts.description + parts.price) * strength * recency;
                return {
                    reference,
                    behavior: reference.behavior_type || 'view',
                    parts,
                    personalizedScore,
                    eventAt: Date.parse(reference.event_at) || 0,
                    score: (personalizedScore + parts.popularity * strength * recency),
                };
            });
            const score = contributions.reduce((total, item) => total + item.score, 0);
            const personalizedScore = contributions.reduce((total, item) => total + item.personalizedScore, 0);
            const repetitionPenalty = recentlyPurchased.has(id)
                ? 0.1
                : hasNonViewInteraction
                    ? 0.45
                    : hasViewInteraction
                        ? VIEWED_PRODUCT_NOVELTY_FACTOR
                        : 1;
            return { product, score: score * repetitionPenalty, personalizedScore, contributions, repetitionPenalty };
        })
        .filter(({ personalizedScore }) => personalizedScore > 0)
        .sort(compareRanked);
    return diversifyRanked(ranked, limitCount)
        .slice(0, limitCount)
        .map(({ product, score, contributions }) => ({
            ...product,
            recommendation_score: score,
            ...chooseReason(product, contributions),
        }));
};

const rankPopularProducts = ({ candidates, limit = 6 }) => eligibleProducts(candidates)
    .map((product) => ({ product, score: Number(product.total_sold || 0) * 2 + Number(product.favorite_count || 0) }))
    .sort(compareRanked)
    .slice(0, Math.min(6, Math.max(1, Number(limit) || 6)))
    .map(({ product, score }) => ({
        ...product,
        recommendation_score: score,
        reason_code: score > 0 ? 'popular' : 'catalog_fallback',
        reason: Number(product.favorite_count || 0) > 0
            ? 'Được khách hàng yêu thích'
            : Number(product.total_sold || 0) > 0
                ? 'Được khách hàng lựa chọn'
                : 'Sản phẩm được cửa hàng giới thiệu',
    }));

const rankNeedProducts = ({ query, budget = null, candidates, limit = 6 }) => {
    const terms = new Set(tokenize(query));
    if (!terms.size) return [];
    const targetBudget = Number(budget);
    return eligibleProducts(candidates)
        .map((product) => {
            const productWords = new Set(tokenize(`${product.name || ''} ${product.category_name || ''} ${product.description || ''}`));
            let overlap = 0;
            for (const term of terms) if (productWords.has(term)) overlap += 1;
            let score = overlap * 2;
            if (Number.isFinite(targetBudget) && targetBudget > 0 && Number(product.price) <= targetBudget) score += 2;
            if (Number(product.total_sold || 0) > 0 || Number(product.favorite_count || 0) > 0) score += 1;
            return { product, score, overlap };
        })
        .filter(({ score, overlap }) => overlap > 0 && score >= 2)
        .sort(compareRanked)
        .slice(0, Math.min(6, Math.max(1, Number(limit) || 6)))
        .map(({ product, score }) => ({ ...product, recommendation_score: score }));
};

module.exports = { rankSimilarProducts, rankForYouProducts, rankPopularProducts, rankNeedProducts, getInterestCategories, normalizeText, tokenize };
