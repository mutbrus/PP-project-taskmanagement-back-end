const createNotification = async (req, { userId, projectId = null, taskId = null, type = 'info', message }) => {
  if (!userId || !message) return null;
  const [result] = await req.db.query(
    `INSERT INTO notifications (user_id, project_id, task_id, type, message, is_read, created_at)
     VALUES (?, ?, ?, ?, ?, 0, NOW())`,
    [userId, projectId, taskId, type, message]
  );
  return result.insertId;
};

exports.createNotification = createNotification;

exports.list = async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.size, 10) || 50, 100);
    const [rows] = await req.db.query(
      `SELECT notification_id, user_id, project_id, task_id, type, message, is_read, created_at
       FROM notifications
       WHERE user_id = ?
       ORDER BY created_at DESC
       LIMIT ?`,
      [req.user_id, limit]
    );

    return res.json(req.f.json.success(rows.map(row => ({
      id: row.notification_id,
      userId: row.user_id,
      projectId: row.project_id,
      taskId: row.task_id,
      type: row.type,
      text: row.message,
      message: row.message,
      read: Boolean(row.is_read),
      at: row.created_at,
    }))));
  } catch (err) {
    console.error('Notification list error:', err);
    return res.json(req.f.json.error('Failed to fetch notifications.'));
  }
};

exports.markAllRead = async (req, res) => {
  try {
    await req.db.query('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.user_id]);
    return exports.list(req, res);
  } catch (err) {
    console.error('Notification mark all read error:', err);
    return res.json(req.f.json.error('Failed to mark notifications as read.'));
  }
};

exports.markOneRead = async (req, res) => {
  try {
    const [result] = await req.db.query(
      'UPDATE notifications SET is_read = 1 WHERE notification_id = ? AND user_id = ?',
      [req.params.notificationId, req.user_id]
    );
    if (result.affectedRows === 0) return res.json(req.f.json.fail(404, 'Notification not found.'));
    return res.json(req.f.json.success('Notification marked as read.'));
  } catch (err) {
    console.error('Notification mark read error:', err);
    return res.json(req.f.json.error('Failed to mark notification as read.'));
  }
};
