const { Router } = require('express');
const auth = require('../middlewares/auth');
const m = require('../middlewares/middleware');
const notificationController = require('../controllers/notifications/notification');

const router = Router();

router.get('/', m.db, auth, notificationController.list);
router.post('/read-all', m.db, auth, notificationController.markAllRead);
router.patch('/:notificationId/read', m.db, auth, notificationController.markOneRead);

module.exports = router;
