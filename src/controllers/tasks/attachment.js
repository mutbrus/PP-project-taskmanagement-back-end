const path = require('path');
const fs = require('fs');

const ensureUploadDir = () => {
  const uploadDir = path.join(process.cwd(), 'uploads', 'attachments');
  fs.mkdirSync(uploadDir, { recursive: true });
  return uploadDir;
};

const canAccessTask = async (req, taskId) => {
  const [rows] = await req.db.query(
    `SELECT t.task_id, t.project_id, pm.role
     FROM tasks t
     JOIN project_members pm ON pm.project_id = t.project_id
     WHERE t.task_id = ? AND pm.user_id = ?
     LIMIT 1`,
    [taskId, req.user_id]
  );
  return rows[0] || null;
};

exports.storage = {
  destination: (_req, _file, cb) => cb(null, ensureUploadDir()),
  filename: (_req, file, cb) => {
    const safeBase = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safeBase}`);
  },
};

exports.list = async (req, res) => {
  try {
    const access = await canAccessTask(req, req.params.taskId);
    if (!access) return res.json(req.f.json.fail(403, 'You do not have access to this task.'));

    const [rows] = await req.db.query(
      `SELECT attachment_id, task_id, file_name, file_url, file_size, mime_type, uploaded_by, created_at
       FROM attachments WHERE task_id = ? ORDER BY created_at DESC`,
      [req.params.taskId]
    );

    return res.json(req.f.json.success(rows.map(row => ({
      id: row.attachment_id,
      taskId: row.task_id,
      name: row.file_name,
      url: row.file_url,
      size: row.file_size,
      mimeType: row.mime_type,
      uploadedBy: row.uploaded_by,
      createdAt: row.created_at,
    }))));
  } catch (err) {
    console.error('Attachment list error:', err);
    return res.json(req.f.json.error('Failed to load attachments.'));
  }
};

exports.upload = async (req, res) => {
  try {
    const access = await canAccessTask(req, req.params.taskId);
    if (!access) return res.json(req.f.json.fail(403, 'You do not have access to this task.'));
    if (!req.file) return res.json(req.f.json.fail(400, 'No file uploaded.'));
    if (req.file.size <= 0) return res.json(req.f.json.fail(400, 'Uploaded file is empty.'));

    const fileUrl = `/uploads/attachments/${req.file.filename}`;
    const [result] = await req.db.query(
      `INSERT INTO attachments (task_id, file_name, file_url, file_size, mime_type, uploaded_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW())`,
      [req.params.taskId, req.file.originalname, fileUrl, req.file.size, req.file.mimetype, req.user_id]
    );

    const data = {
      id: result.insertId,
      taskId: Number(req.params.taskId),
      name: req.file.originalname,
      url: fileUrl,
      size: req.file.size,
      mimeType: req.file.mimetype,
      uploadedBy: req.user_id,
      createdAt: new Date().toISOString(),
    };

    return res.json(req.f.json.success(data));
  } catch (err) {
    console.error('Attachment upload error:', err);
    return res.json(req.f.json.error('Failed to upload attachment.'));
  }
};

exports.remove = async (req, res) => {
  try {
    const [rows] = await req.db.query(
      `SELECT a.file_url, a.task_id, t.project_id, pm.role
       FROM attachments a
       JOIN tasks t ON t.task_id = a.task_id
       JOIN project_members pm ON pm.project_id = t.project_id
       WHERE a.attachment_id = ? AND pm.user_id = ?
       LIMIT 1`,
      [req.params.attachmentId, req.user_id]
    );

    if (!rows.length) return res.json(req.f.json.fail(404, 'Attachment not found.'));

    const [result] = await req.db.query(
      'DELETE FROM attachments WHERE attachment_id = ? AND task_id = ?',
      [req.params.attachmentId, req.params.taskId]
    );
    if (result.affectedRows === 0) return res.json(req.f.json.fail(404, 'Attachment not found.'));

    const diskPath = path.join(process.cwd(), rows[0].file_url.replace(/^\//, ''));
    fs.promises.unlink(diskPath).catch(() => {});

    return res.json(req.f.json.success('Attachment deleted.'));
  } catch (err) {
    console.error('Attachment delete error:', err);
    return res.json(req.f.json.error('Failed to delete attachment.'));
  }
};
