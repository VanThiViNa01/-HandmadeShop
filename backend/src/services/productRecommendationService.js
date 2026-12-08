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

const getRecommendationSearchTerms = (query) => {
    const tokens = [...new Set(tokenize(query))];
    const distinctiveTokens = tokens.filter((token) => token !== 'len');
    return distinctiveTokens.length ? distinctiveTokens : tokens;
};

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
const RECENT_VIEW_REASON_HOURS = 24;
const DIRECT_VIEW_BONUS_MULTIPLIER = 3;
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
const SEARCH_SIGNAL_STRENGTH = 4;
const MAX_FOR_YOU_PRODUCTS = 10;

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
const isRecentDirectView = (signal, now) => {
    const ageDays = getSignalAgeDays(signal?.event_at, now);
    return signal?.behavior_type === 'view'
        && ageDays !== null
        && ageDays * 24 <= RECENT_VIEW_REASON_HOURS;
};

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

const chooseReason = (product, contributions, now = Date.now()) => {
    const ranked = contributions
        .filter((item) => item.personalizedScore > 0)
        .sort((a, b) => b.personalizedScore - a.personalizedScore
            || (SIGNAL_PRIORITY[b.behavior] || 0) - (SIGNAL_PRIORITY[a.behavior] || 0)
            || Number(b.eventAt || 0) - Number(a.eventAt || 0));
    const strongest = ranked[0];
    if (!strongest) return { reason_code: 'popular', reason: 'Được nhiều khách hàng yêu thích' };
    if (Number(strongest.reference.id) === Number(product.id)) {
        if (isRecentDirectView(strongest.reference, now)) {
            return { reason_code: 'recently_viewed_product', reason: 'Bạn vừa xem sản phẩm này' };
        }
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

const normalizeSearches = (searches) => (Array.isArray(searches) ? searches : [])
    .slice(0, 20)
    .map((search) => ({
        query: String(search?.query || '').trim().slice(0, 100),
        event_at: search?.event_at || null,
        search_count: Math.min(5, Math.max(1, Math.floor(Number(search?.search_count) || 1))),
    }))
        .filter((search) => getRecommendationSearchTerms(search.query).length > 0);

const getSearchCategoryScores = ({ searches = [], candidates = [], now = Date.now() } = {}) => {
    const byCategory = new Map();
    const available = eligibleProducts(candidates);
    for (const search of normalizeSearches(searches)) {
        const terms = new Set(getRecommendationSearchTerms(search.query));
        const timestamp = Date.parse(search.event_at);
        const ageDays = Number.isFinite(timestamp) ? Math.max(0, (now - timestamp) / 86400000) : 0;
        const recency = Math.pow(0.5, ageDays / 21);
        const matchedByCategory = new Map();
        for (const product of available) {
            const words = new Set(tokenize(productText(product)));
            let overlap = 0;
            for (const term of terms) if (words.has(term)) overlap += 1;
            if (!overlap) continue;
            const categoryId = Number(product.category_id);
            const current = matchedByCategory.get(categoryId);
            if (!current || overlap > current.overlap) {
                matchedByCategory.set(categoryId, { overlap, category_name: product.category_name });
            }
        }
        for (const [categoryId, match] of matchedByCategory) {
            const contribution = Math.min(3, match.overlap) * SEARCH_SIGNAL_STRENGTH * search.search_count * recency;
            const current = byCategory.get(categoryId) || { category_id: categoryId, category_name: match.category_name, score: 0, search_count: 0 };
            current.score += contribution;
            current.search_count += 1;
            byCategory.set(categoryId, current);
        }
    }
    return byCategory;
};

const getInterestCategoryScores = ({ signals = [], searches = [], candidates = [], now = Date.now() } = {}) => {
    const totals = new Map();
    for (const signal of getLatestSignals(signals)) {
        const categoryId = Number(signal?.category_id);
        const categoryName = String(signal?.category_name || '').trim();
        if (!Number.isSafeInteger(categoryId) || categoryId < 1 || !categoryName) continue;
        const channel = getAgeDays(signal, now) <= RECENT_DEMAND_DAYS ? 'recent_demand' : 'long_term';
        const contribution = getEffectiveSignalWeight(signal, now, channel);
        const current = totals.get(categoryId) || { category_id: categoryId, category_name: categoryName, score: 0, items: new Set(), search_count: 0 };
        current.score += contribution;
        current.items.add(Number(signal.id));
        totals.set(categoryId, current);
    }
    for (const [categoryId, searchInterest] of getSearchCategoryScores({ searches, candidates, now })) {
        const current = totals.get(categoryId);
        if (!current) {
            totals.set(categoryId, { ...searchInterest, items: new Set() });
            continue;
        }
        current.score += searchInterest.score;
        current.search_count += searchInterest.search_count;
        if (!current.category_name) current.category_name = searchInterest.category_name;
        totals.set(categoryId, current);
    }
    return [...totals.values()]
        .filter((item) => item.score > 0)
        .sort((a, b) => b.score - a.score || a.category_id - b.category_id)
        .slice(0, 10);
};

const getInterestCategories = (options = {}) => getInterestCategoryScores(options)
    .map(({ category_id, category_name }) => ({ category_id, category_name }));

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

const rankForYouProductsWithMeta = ({ signals = [], searches = [], candidates, limit = MAX_FOR_YOU_PRODUCTS, now = Date.now() }) => {
    const references = getLatestSignals(signals);
    const available = eligibleProducts(candidates);
    const limitCount = Math.min(MAX_FOR_YOU_PRODUCTS, Math.max(1, Number(limit) || MAX_FOR_YOU_PRODUCTS));
    const searchHistory = normalizeSearches(searches);
    const categoryScores = getInterestCategoryScores({ signals: references, searches: searchHistory, candidates: available, now });
    if (!categoryScores.length) {
        return {
            data: rankPopularProducts({ candidates: available, limit: limitCount }),
            mode: 'popular',
            strategy: 'popular_fallback',
            allocation: { by_category: [], popular_fallback: 0 },
        };
    }

    const recentOrderIds = new Set(references
        .filter((signal) => ['order', 'purchase'].includes(signal.behavior_type) && getAgeDays(signal, now) <= 30)
        .map((signal) => Number(signal.id)));
    const notRecentlyOrdered = available.filter((product) => !recentOrderIds.has(Number(product.id)));
    const candidatePool = notRecentlyOrdered.length ? notRecentlyOrdered : available;
    const selected = [];
    const selectedIds = new Set();
    const selectedByCategory = new Map();
    const categoryCandidates = new Map();
    const searchTerms = searchHistory.map((search) => ({
        ...search,
        terms: new Set(getRecommendationSearchTerms(search.query)),
        weight: SEARCH_SIGNAL_STRENGTH * search.search_count * Math.pow(0.5, getAgeDays({ event_at: search.event_at }, now) / 21),
    }));

    for (const candidate of candidatePool) {
        const categoryId = Number(candidate.category_id);
        const contributions = references.map((reference) => {
            const channel = getAgeDays(reference, now) <= RECENT_DEMAND_DAYS ? 'recent_demand' : 'long_term';
            const weight = getEffectiveSignalWeight(reference, now, channel);
            const parts = getSimilarityParts(reference, candidate);
            const personalizedScore = (parts.category + parts.name + parts.description) * weight;
            return {
                reference,
                behavior: reference.behavior_type,
                parts,
                personalizedScore,
                eventAt: Date.parse(reference.event_at) || 0,
                score: personalizedScore,
            };
        });
        const searchContributions = searchTerms.map((search) => {
            const words = new Set(tokenize(productText(candidate)));
            let overlap = 0;
            for (const term of search.terms) if (words.has(term)) overlap += 1;
            return { search, overlap, score: Math.min(3, overlap) * search.weight };
        }).filter((item) => item.overlap > 0);
        const signalScore = contributions.reduce((total, item) => total + item.score, 0);
        const searchScore = searchContributions.reduce((total, item) => total + item.score, 0);
        const personalizedScore = signalScore + searchScore;
        if (personalizedScore <= 0) continue;

        const sameProductSignals = references.filter((reference) => Number(reference.id) === Number(candidate.id));
        const repetitionPenalty = sameProductSignals.some((signal) => signal.behavior_type !== 'view')
            ? 0.45
            : sameProductSignals.length ? VIEWED_PRODUCT_NOVELTY_FACTOR : 1;
        const recentDirectViewBoost = sameProductSignals
            .filter((signal) => isRecentDirectView(signal, now))
            .reduce((strongestWeight, signal) => Math.max(
                strongestWeight,
                getEffectiveSignalWeight(signal, now, 'recent_demand'),
            ), 0) * DIRECT_VIEW_BONUS_MULTIPLIER;

        const strongestSignal = contributions
            .filter((item) => item.personalizedScore > 0)
            .sort((a, b) => b.personalizedScore - a.personalizedScore)[0];
        const strongestSearch = searchContributions.sort((a, b) => b.score - a.score)[0];
        let reason;
        if (strongestSearch && (!strongestSignal || strongestSearch.score > strongestSignal.personalizedScore)) {
            reason = { reason_code: 'recent_search', reason: 'Dựa trên tìm kiếm gần đây' };
        } else {
            reason = chooseReason(candidate, contributions, now);
        }
        const allocationCategoryId = strongestSearch && (!strongestSignal || strongestSearch.score > strongestSignal.personalizedScore)
            ? categoryId
            : Number(strongestSignal?.reference?.category_id) || categoryId;
        const score = personalizedScore * repetitionPenalty + recentDirectViewBoost
            + Number(candidate.total_sold || 0) * 0.01 + Number(candidate.favorite_count || 0) * 0.01;
        const bucket = categoryCandidates.get(allocationCategoryId) || [];
        bucket.push({ product: candidate, score, ...reason });
        categoryCandidates.set(allocationCategoryId, bucket);
    }

    const availableCategoryScores = categoryScores
        .filter((entry) => categoryCandidates.has(Number(entry.category_id)))
        .map((entry) => ({
            ...entry,
            // A square-root weight remembers repeat interests without letting one old-heavy category dominate.
            allocation_weight: Math.sqrt(Math.max(0, entry.score)),
        }));

    for (const entries of categoryCandidates.values()) {
        entries.sort((a, b) => b.score - a.score
            || Number(b.product.total_sold || 0) - Number(a.product.total_sold || 0)
            || Number(a.product.id) - Number(b.product.id));
    }

    // Keep the latest in-stock item the customer opened visible after returning
    // home. Only this single direct-view anchor is placed ahead of the flexible
    // multi-interest allocation, so nearby items and earlier interests keep room.
    const latestDirectView = references
        .filter((signal) => isRecentDirectView(signal, now))
        .sort((a, b) => (Date.parse(b.event_at) || 0) - (Date.parse(a.event_at) || 0))[0];
    if (latestDirectView && selected.length < limitCount) {
        const latestViewId = Number(latestDirectView.id);
        const directEntry = [...categoryCandidates.values()]
            .flat()
            .find((entry) => Number(entry.product.id) === latestViewId);
        if (directEntry) {
            const directCategoryId = Number(directEntry.product.category_id) || 0;
            selectedIds.add(latestViewId);
            selectedByCategory.set(directCategoryId, (selectedByCategory.get(directCategoryId) || 0) + 1);
            selected.push({
                ...directEntry.product,
                recommendation_score: directEntry.score,
                reason_code: 'recently_viewed_product',
                reason: 'Bạn vừa xem sản phẩm này',
            });
        }
    }

    while (selected.length < limitCount) {
        const eligibleCategories = availableCategoryScores
            .filter((entry) => (categoryCandidates.get(Number(entry.category_id)) || []).some((candidate) => !selectedIds.has(Number(candidate.product.id))));
        if (!eligibleCategories.length) break;
        const category = eligibleCategories.sort((a, b) => {
            const aCount = selectedByCategory.get(Number(a.category_id)) || 0;
            const bCount = selectedByCategory.get(Number(b.category_id)) || 0;
            return b.allocation_weight / (bCount + 1) - a.allocation_weight / (aCount + 1)
                || b.score - a.score
                || Number(a.category_id) - Number(b.category_id);
        })[0];
        const entry = (categoryCandidates.get(Number(category.category_id)) || []).find((candidate) => !selectedIds.has(Number(candidate.product.id)));
        if (!entry) break;
        selectedIds.add(Number(entry.product.id));
        selectedByCategory.set(Number(category.category_id), (selectedByCategory.get(Number(category.category_id)) || 0) + 1);
        selected.push({ ...entry.product, recommendation_score: entry.score, reason_code: entry.reason_code, reason: entry.reason });
    }

    // Preserve explicit, category-backed complements when the directly related
    // categories cannot fill all slots (for example, yarn and crochet tools).
    const complementary = rankComplementaryProducts({
        signals: references,
        candidates: candidatePool.filter((product) => !selectedIds.has(Number(product.id))),
        now,
    });
    for (const entry of complementary) {
        if (selected.length >= limitCount) break;
        const categoryId = Number(entry.product.category_id) || 0;
        if (selectedIds.has(Number(entry.product.id))) continue;
        selectedIds.add(Number(entry.product.id));
        selectedByCategory.set(categoryId, (selectedByCategory.get(categoryId) || 0) + 1);
        selected.push({
            ...entry.product,
            recommendation_score: entry.score,
            reason_code: entry.reason_code,
            reason: entry.reason,
        });
    }

    const fallback = rankPopularProducts({ candidates: available.filter((product) => !selectedIds.has(Number(product.id))), limit: limitCount - selected.length });
    for (const product of fallback) {
        if (selected.length >= limitCount || selectedIds.has(Number(product.id))) break;
        selectedIds.add(Number(product.id));
        selected.push(product);
    }

    const personalizedCount = [...selectedByCategory.values()].reduce((sum, count) => sum + count, 0);
    const allocation = {
        by_category: [...selectedByCategory.entries()].map(([category_id, count]) => ({
            category_id,
            category_name: categoryScores.find((entry) => Number(entry.category_id) === category_id)?.category_name
                || selected.find((product) => Number(product.category_id) === category_id)?.category_name
                || '',
            count,
        })),
        popular_fallback: Math.max(0, selected.length - personalizedCount),
    };

    return {
        data: selected,
        mode: selected.length ? 'personalized' : 'popular',
        strategy: selectedByCategory.size ? 'accumulated_multi_interest' : 'popular_fallback',
        allocation,
    };
};

const rankForYouProducts = (options) => rankForYouProductsWithMeta(options).data;

const rankPopularProducts = ({ candidates, limit = MAX_FOR_YOU_PRODUCTS }) => eligibleProducts(candidates)
    .map((product) => ({ product, score: Number(product.total_sold || 0) * 2 + Number(product.favorite_count || 0) }))
    .sort(compareRanked)
    .slice(0, Math.min(MAX_FOR_YOU_PRODUCTS, Math.max(1, Number(limit) || MAX_FOR_YOU_PRODUCTS)))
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
    getInterestCategoryScores,
    getSearchCategoryScores,
    normalizeText,
    tokenize,
    SIGNAL_WEIGHTS,
    MAX_FOR_YOU_PRODUCTS,
};
