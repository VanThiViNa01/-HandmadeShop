const express = require('express');
const { createRecommendationController } = require('../controllers/recommendationController');

const createRecommendationRoutes = (dependencies) => {
    const router = express.Router();
    const controller = createRecommendationController(dependencies);
    router.get('/for-you', controller.getForYou);
    router.get('/by-need', controller.getByNeed);
    router.get('/similar/:productId', controller.getSimilar);
    return router;
};

module.exports = createRecommendationRoutes;
