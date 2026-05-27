const { Router } = require('express')
const auth = require('../middlewares/auth')
const m = require('../middlewares/middleware');

const taskController = require('../controllers/tasks/task')
const commentController = require('../controllers/tasks/comment');
const attachmentController = require('../controllers/tasks/attachment');
const multer = require('multer');

const router = Router();
const upload = multer({
  storage: multer.diskStorage(attachmentController.storage),
  limits: { fileSize: 10 * 1024 * 1024 },
});

router.get('/get', m.db, auth, taskController.getSingle);
router.post('/create', m.db, auth, taskController.create);

router.get('/:taskId/comments', m.db, auth, commentController.get);
router.post('/:taskId/comments', m.db, auth, commentController.add);
router.put('/:taskId/comments/:commentId', m.db, auth, commentController.update);
router.delete('/:taskId/comments/:commentId', m.db, auth, commentController.remove);

router.get('/:taskId/attachments', m.db, auth, attachmentController.list);
router.post('/:taskId/attachments', m.db, auth, upload.single('file'), attachmentController.upload);
router.delete('/:taskId/attachments/:attachmentId', m.db, auth, attachmentController.remove);

module.exports = router;