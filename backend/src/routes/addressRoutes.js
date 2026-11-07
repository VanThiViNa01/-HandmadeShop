const express = require('express');
const db = require('../config/database');
const { verifyToken } = require('../middleware/authMiddleware');
const { createAddressController } = require('../controllers/addressController');

const router = express.Router();
const controller = createAddressController({ db });

router.use(verifyToken);
router.get('/', controller.list);
router.post('/', controller.create);
router.put('/:id', controller.update);
router.delete('/:id', controller.remove);
router.patch('/:id/default', controller.setDefault);

module.exports = router;
