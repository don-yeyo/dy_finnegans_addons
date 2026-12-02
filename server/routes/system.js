const express = require('express');
const router = express.Router();
const { getVersion, getMe } = require('../controllers/systemController');
const { requireAuth } = require('../middleware/authMiddleware');

router.get('/version', getVersion);
router.get('/me', requireAuth, getMe);

module.exports = router;
