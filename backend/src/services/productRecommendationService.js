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

const priceSimilarity = (reference, candidate) => {
    const referencePrice = Number(reference?.price);
    const candidatePrice = Number(candidate?.price);
    if (!Number.isFinite(referencePrice) || referencePrice <= 0 || !Number.isFinite(candidatePrice)) return 0;
    return Math.abs(candidatePrice - referencePrice) / referencePrice <= 0.2 ? 2 : 0;
};

const baseSimilarityScore = (reference, candidate) => {
    let score = 0;
    if (Number(reference?.category_id) > 0 && Number(reference.category_id) === Number(candidate.category_id)) score += 4;
    const referenceText = `${reference?.name || ''} ${reference?.description || ''}`;
    const candidateText = `${candidate?.name || ''} ${candidate?.description || ''}`;
    score += textSimilarity(referenceText, candidateText);
    score += priceSimilarity(reference, candidate);
    if (Number(candidate.total_sold || 0) > 0 || Number(candidate.favorite_count || 0) > 0) score += 1;
    return score;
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

    return pool
        .map((product) => {
            const id = Number(product.id);
            const hasNonViewInteraction = references.some((reference) =>
                Number(reference.id) === id && reference.behavior_type !== 'view');
            const hasViewInteraction = references.some((reference) =>
                Number(reference.id) === id && reference.behavior_type === 'view');
            const score = references.reduce((total, reference) => {
                const strength = Math.max(1, Number(reference.signal_strength) || 1);
                const ageDays = getSignalAgeDays(reference.event_at, now);
                const recency = ageDays === null ? 1 : Math.pow(0.5, ageDays / 45);
                return total + baseSimilarityScore(reference, product) * strength * recency;
            }, 0);
            const repetitionPenalty = recentlyPurchased.has(id)
                ? 0.1
                : hasNonViewInteraction
                    ? 0.45
                    : hasViewInteraction
                        ? VIEWED_PRODUCT_NOVELTY_FACTOR
                        : 1;
            return { product, score: score * repetitionPenalty };
        })
        .sort(compareRanked)
        .slice(0, limitCount)
        .map(({ product, score }) => ({ ...product, recommendation_score: score }));
};

const rankPopularProducts = ({ candidates, limit = 6 }) => eligibleProducts(candidates)
    .map((product) => ({ product, score: Number(product.total_sold || 0) * 2 + Number(product.favorite_count || 0) }))
    .sort(compareRanked)
    .slice(0, Math.min(6, Math.max(1, Number(limit) || 6)))
    .map(({ product, score }) => ({ ...product, recommendation_score: score }));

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

module.exports = { rankSimilarProducts, rankForYouProducts, rankPopularProducts, rankNeedProducts, normalizeText, tokenize };
