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
    order: 'sản phẩm bạn vừa đặt',
    purchase: 'sản phẩm bạn đã mua',
    view: 'sản phẩm bạn đã xem',
};
const SIGNAL_PRIORITY = { order: 5, purchase: 4, favorite: 3, cart: 2, view: 1 };
const SIGNAL_WEIGHTS = { order: 7, purchase: 6, favorite: 5, cart: 3, view: 1 };
const RECENT_DEMAND_DAYS = 7;
const ACTIVE_SESSION_HOURS = 2;
const HYBRID_ALLOCATION = Object.freeze({ recent_demand: 3, long_term: 2, discovery: 1 });

// Explicit category-text rules only: these are product complements with a clear use together.
const COMPLEMENT_RULES = Object.freeze([
    {
        id: 'yarn_to_crochet_tools',
        source: /(?:len soi|soi len|cuon len|len cuon|nguyen lieu len)/,
        target: /(?:kim moc|kim dan|dung cu moc len|dung cu dan len|dung cu dan moc)/,
        reason: 'Dụng cụ đan móc phù hợp với nguyên liệu len bạn quan tâm',
    },
    {
        id: 'tools_to_yarn',
        source: /(?:kim moc|kim dan|dung cu moc len|dung cu dan len|dung cu dan moc)/,
        target: /(?:len soi|soi len|cuon len|len cuon|nguyen lieu len)/,
        reason: 'Len sợi có thể dùng cùng dụng cụ đan móc bạn quan tâm',
    },
]);

const getSignalStrength = (signal) => {
    const behavior = signal?.behavior_type;
    const configured = Number(signal?.signal_strength);
    if (Number.isFinite(configured) && configured > 0) return configured;
    return SIGNAL_WEIGHTS[behavior] || 1;
};

const getRecencyWeight = (signal, now, halfLifeDays = 30) => {
    const ageDays = getSignalAgeDays(signal?.event_at, now);
    return ageDays === null ? 1 : Math.pow(0.5, ageDays / halfLifeDays);
};

const getAgeDays = (signal, now) => getSignalAgeDays(signal?.event_at, now) ?? 0;

const getSessionBoost = (signal, now) => {
    const ageHours = getAgeDays(signal, now) * 24;
    if (ageHours <= ACTIVE_SESSION_HOURS) return 3;
    if (ageHours <= 24) return 1.8;
    if (ageHours <= RECENT_DEMAND_DAYS * 24) return 1.25;
    return 1;
};

const getEffectiveSignalWeight = (signal, now, channel) => {
    const halfLife = channel === 'long_term' ? 60 : 30;
    const sessionBoost = channel === 'recent_demand' ? getSessionBoost(signal, now) : 1;
    return getSignalStrength(signal) * getRecencyWeight(signal, now, halfLife) * sessionBoost;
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
        const channel = getAgeDays(signal, now) <= RECENT_DEMAND_DAYS ? 'recent_demand' : 'long_term';
        const contribution = getEffectiveSignalWeight(signal, now, channel);
        const current = totals.get(categoryId) || { category_id: categoryId, category_name: categoryName, score: 0, items: new Set() };
        current.score += contribution;
        current.evidenceScore = (current.evidenceScore || 0) + getSignalStrength(signal) * getRecencyWeight(signal, now, channel === 'long_term' ? 60 : 30);
        current.items.add(Number(signal.id));
        totals.set(categoryId, current);
    }
    return [...totals.values()]
        .filter((item) => item.evidenceScore >= 2 || item.items.size >= 2)
        .sort((a, b) => b.score - a.score || a.category_id - b.category_id)
        .slice(0, Math.max(1, Math.min(3, Number(limit) || 3)))
        .map(({ category_id, category_name }) => ({ category_id, category_name }));
};

const signalText = (signal) => normalizeText(`${signal?.category_name || ''} ${signal?.name || ''} ${signal?.description || ''}`);
const productText = (product) => normalizeText(`${product?.category_name || ''} ${product?.name || ''} ${product?.description || ''}`);

const getLatestSignals = (signals) => {
    const latestByBehaviorAndProduct = new Map();
    for (const signal of signals) {
        if (!signal || !Number.isSafeInteger(Number(signal.id)) || Number(signal.id) < 1) continue;
        const behavior = Object.prototype.hasOwnProperty.call(SIGNAL_WEIGHTS, signal.behavior_type) ? signal.behavior_type : 'view';
        const key = `${Number(signal.id)}:${behavior}`;
        const timestamp = Date.parse(signal.event_at) || 0;
        const current = latestByBehaviorAndProduct.get(key);
        if (!current || timestamp > current.timestamp) latestByBehaviorAndProduct.set(key, { signal: { ...signal, behavior_type: behavior }, timestamp });
    }
    return [...latestByBehaviorAndProduct.values()].map(({ signal }) => signal);
};

const rankSignalChannel = ({ signals, candidates, now, channel }) => eligibleProducts(candidates)
    .map((product) => {
        const contributions = signals.map((reference) => {
            const strength = getEffectiveSignalWeight(reference, now, channel);
            const parts = getSimilarityParts(reference, product);
            const personalizedScore = (parts.category + parts.name + parts.description + parts.price) * strength;
            const popularityScore = parts.popularity * strength;
            return {
                reference,
                behavior: reference.behavior_type,
                parts,
                personalizedScore,
                eventAt: Date.parse(reference.event_at) || 0,
                score: personalizedScore + popularityScore,
            };
        });
        const hasNonViewInteraction = signals.some((reference) => Number(reference.id) === Number(product.id) && reference.behavior_type !== 'view');
        const hasViewInteraction = signals.some((reference) => Number(reference.id) === Number(product.id) && reference.behavior_type === 'view');
        const personalizedScore = contributions.reduce((total, item) => total + item.personalizedScore, 0);
        const repetitionPenalty = hasNonViewInteraction ? 0.45 : hasViewInteraction ? VIEWED_PRODUCT_NOVELTY_FACTOR : 1;
        const score = contributions.reduce((total, item) => total + item.score, 0) * repetitionPenalty;
        return { product, score, personalizedScore, contributions };
    })
    .filter((entry) => entry.personalizedScore > 0)
    .sort(compareRanked);

const getComplementMatch = (signals, product, now) => {
    const target = productText(product);
    const matches = [];
    for (const rule of COMPLEMENT_RULES) {
        if (!rule.target.test(target)) continue;
        for (const signal of signals) {
            if (!rule.source.test(signalText(signal))) continue;
            matches.push({
                rule,
                signal,
                score: getEffectiveSignalWeight(signal, now, getAgeDays(signal, now) <= RECENT_DEMAND_DAYS ? 'recent_demand' : 'long_term'),
            });
        }
    }
    return matches.sort((a, b) => b.score - a.score || b.rule.id.localeCompare(a.rule.id))[0] || null;
};

const rankComplementaryProducts = ({ signals, candidates, now }) => eligibleProducts(candidates)
    .map((product) => ({ product, match: getComplementMatch(signals, product, now) }))
    .filter((entry) => entry.match)
    .map(({ product, match }) => ({
        product,
        score: match.score + Number(product.total_sold || 0) * 0.01 + Number(product.favorite_count || 0) * 0.01,
        reason: match.rule.reason,
        reason_code: `complementary_${match.rule.id}`,
    }))
    .sort(compareRanked);

const rankExplorationProducts = ({ signals, candidates }) => {
    const knownCategories = new Set(signals.map((signal) => Number(signal.category_id)).filter((id) => Number.isSafeInteger(id) && id > 0));
    const outsideInterest = eligibleProducts(candidates).filter((product) => !knownCategories.has(Number(product.category_id)));
    const pool = outsideInterest.length ? outsideInterest : eligibleProducts(candidates);
    return rankPopularProducts({ candidates: pool, limit: 6 }).map((product) => ({
        product,
        score: product.recommendation_score,
        reason: product.reason_code === 'catalog_fallback' ? 'Gợi ý khám phá thêm từ cửa hàng' : product.reason,
        reason_code: product.reason_code === 'catalog_fallback' ? 'catalog_exploration' : 'exploration_popular',
    }));
};

const rankForYouProductsWithMeta = ({ signals = [], candidates, limit = 6, now = Date.now() }) => {
    const references = getLatestSignals(signals);
    const available = eligibleProducts(candidates);
    const limitCount = Math.min(6, Math.max(1, Number(limit) || 6));
    if (!references.length) {
        return {
            data: rankPopularProducts({ candidates: available, limit: limitCount }),
            mode: 'popular',
            strategy: 'popular_fallback',
            allocation: { recent_demand: 0, long_term: 0, discovery: 0 },
        };
    }

    const recentOrderIds = new Set(references
        .filter((signal) => ['order', 'purchase'].includes(signal.behavior_type) && getAgeDays(signal, now) <= 30)
        .map((signal) => Number(signal.id)));
    const notRecentlyOrdered = available.filter((product) => !recentOrderIds.has(Number(product.id)));
    const candidatePool = notRecentlyOrdered.length ? notRecentlyOrdered : available;
    const recentSignals = references.filter((signal) => getAgeDays(signal, now) <= RECENT_DEMAND_DAYS);
    const longTermSignals = references.filter((signal) => getAgeDays(signal, now) > RECENT_DEMAND_DAYS || ['favorite', 'purchase'].includes(signal.behavior_type));
    const stableSignals = longTermSignals.length ? longTermSignals : references;
    const recentRanked = recentSignals.length
        ? rankSignalChannel({ signals: recentSignals, candidates: candidatePool, now, channel: 'recent_demand' })
        : [];
    const longTermRanked = rankSignalChannel({ signals: stableSignals, candidates: candidatePool, now, channel: 'long_term' });
    const complementaryRanked = rankComplementaryProducts({ signals: references, candidates: candidatePool, now });
    const explorationRanked = rankExplorationProducts({ signals: references, candidates: candidatePool });

    const selected = [];
    const selectedIds = new Set();
    const allocation = { recent_demand: 0, long_term: 0, discovery: 0 };
    const push = (entry, group, reasonOverride = null) => {
        const id = Number(entry?.product?.id);
        if (!Number.isSafeInteger(id) || selectedIds.has(id) || selected.length >= limitCount) return false;
        selectedIds.add(id);
        const reason = reasonOverride || (entry.contributions ? chooseReason(entry.product, entry.contributions) : {
            reason_code: entry.reason_code || 'exploration_popular',
            reason: entry.reason || 'Gợi ý khám phá từ danh mục khác',
        });
        selected.push({ ...entry.product, recommendation_score: entry.score, ...reason, recommendation_group: group });
        allocation[group] += 1;
        return true;
    };
    const take = (entries, count, group) => {
        let added = 0;
        for (const entry of entries) {
            if (added >= count || selected.length >= limitCount) break;
            if (push(entry, group)) added += 1;
        }
        return added;
    };

    take(recentRanked, Math.min(HYBRID_ALLOCATION.recent_demand, limitCount), 'recent_demand');
    take(longTermRanked, Math.min(HYBRID_ALLOCATION.long_term, Math.max(0, limitCount - selected.length)), 'long_term');
    if (selected.length < limitCount) {
        const complementaryCount = take(complementaryRanked, Math.min(1, limitCount - selected.length), 'discovery', (entry) => ({ reason_code: entry.reason_code, reason: entry.reason }));
        if (complementaryCount === 0) take(explorationRanked, Math.min(1, limitCount - selected.length), 'discovery', (entry) => ({ reason_code: entry.reason_code, reason: entry.reason }));
    }

    const fillRanked = [...longTermRanked, ...recentRanked]
        .sort((a, b) => b.score - a.score || Number(a.product.id) - Number(b.product.id));
    take(fillRanked.filter((entry) => longTermRanked.includes(entry)), limitCount - selected.length, 'long_term');
    take(fillRanked.filter((entry) => recentRanked.includes(entry)), limitCount - selected.length, 'recent_demand');
    if (selected.length < limitCount) take(explorationRanked, limitCount - selected.length, 'discovery', (entry) => ({ reason_code: entry.reason_code, reason: entry.reason }));

    // Only reuse an item the customer recently ordered if the eligible catalog is too small.
    if (selected.length < limitCount && notRecentlyOrdered.length < limitCount) {
        const repeated = available.filter((product) => recentOrderIds.has(Number(product.id)));
        const fallbackRanked = rankSignalChannel({ signals: references, candidates: repeated, now, channel: 'recent_demand' })
            .map((entry) => ({ ...entry, score: entry.score * 0.05 }));
        take(fallbackRanked, limitCount - selected.length, 'recent_demand');
    }

    return {
        data: selected,
        mode: selected.length ? 'personalized' : 'popular',
        strategy: selected.length ? 'hybrid' : 'popular_fallback',
        allocation,
    };
};

const rankForYouProducts = (options) => rankForYouProductsWithMeta(options).data;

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

module.exports = {
    rankSimilarProducts,
    rankForYouProducts,
    rankForYouProductsWithMeta,
    rankPopularProducts,
    rankNeedProducts,
    getInterestCategories,
    normalizeText,
    tokenize,
    SIGNAL_WEIGHTS,
    HYBRID_ALLOCATION,
};
