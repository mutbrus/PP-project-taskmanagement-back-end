exports.add = async (req, res) => {
  const { taskId } = req.params;
  const commenterId = req.user_id;
  const { content } = req.body;

  if (!content || content.trim() === '') return res.json(req.f.json.fail(400, 'Comment content cannot be empty.'));

  try {
    const [taskRows] = await req.db.query('SELECT project_id FROM tasks WHERE task_id = ?', [taskId]);
    if (taskRows.length === 0) return res.json(req.f.json.fail(404, 'The specified task does not exist.'));

    const [memberRows] = await req.db.query('SELECT role FROM project_members WHERE user_id = ? AND project_id = ?', [commenterId, taskRows[0].project_id]);
    if (memberRows.length === 0) return res.json(req.f.json.fail(403, "Access denied: you are not a member of this task's project."));

    const [result] = await req.db.query('INSERT INTO comments (task_id, user_id, content, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())', [taskId, commenterId, content.trim()]);
    const [rows] = await req.db.query(
      `SELECT c.comment_id, c.task_id, c.user_id, c.content, c.created_at, c.updated_at, u.full_name AS author_name
       FROM comments c JOIN users u ON u.user_id = c.user_id
       WHERE c.comment_id = ?`,
      [result.insertId]
    );

    return res.json(req.f.json.success(rows[0]));
  } catch (err) {
    console.error('Error adding comment:', err);
    return res.json(req.f.json.error(err.message));
  }
};

exports.get = async (req, res) => {
  const { taskId } = req.params;
  const userId = req.user_id;

  try {
    const [taskRows] = await req.db.query('SELECT project_id FROM tasks WHERE task_id = ?', [taskId]);
    if (taskRows.length === 0) return res.json(req.f.json.fail(404, 'The specified task does not exist.'));

    const [memberRows] = await req.db.query('SELECT role FROM project_members WHERE user_id = ? AND project_id = ?', [userId, taskRows[0].project_id]);
    if (memberRows.length === 0) return res.json(req.f.json.fail(403, "Access denied: you are not a member of this task's project."));

    const [comments] = await req.db.query(
      `SELECT c.comment_id, c.task_id, c.user_id, c.content, c.created_at, c.updated_at, u.full_name AS author_name
       FROM comments c JOIN users u ON c.user_id = u.user_id
       WHERE c.task_id = ?
       ORDER BY c.created_at ASC`,
      [taskId]
    );

    return res.json(req.f.json.success(comments));
  } catch (err) {
    console.error('Error fetching comments:', err);
    return res.json(req.f.json.error(err.message));
  }
};

exports.update = async (req, res) => {
  const { commentId } = req.params;
  const userId = req.user_id;
  const { content } = req.body;

  if (!content || !content.trim()) return res.json(req.f.json.fail(400, 'Content is required.'));

  try {
    const [commentRows] = await req.db.query('SELECT user_id FROM comments WHERE comment_id = ?', [commentId]);
    if (commentRows.length === 0) return res.json(req.f.json.fail(404, 'Comment not found.'));
    if (Number(commentRows[0].user_id) !== Number(userId)) return res.json(req.f.json.fail(403, 'You can only edit your own comments.'));

    await req.db.query('UPDATE comments SET content = ?, updated_at = NOW() WHERE comment_id = ?', [content.trim(), commentId]);
    const [rows] = await req.db.query(
      `SELECT c.comment_id, c.task_id, c.user_id, c.content, c.created_at, c.updated_at, u.full_name AS author_name
       FROM comments c JOIN users u ON u.user_id = c.user_id
       WHERE c.comment_id = ?`,
      [commentId]
    );
    return res.json(req.f.json.success(rows[0]));
  } catch (error) {
    console.error('Error updating comment:', error);
    return res.json(req.f.json.error('Failed to update comment.'));
  }
};

exports.remove = async (req, res) => {
  const { commentId } = req.params;
  const userId = req.user_id;

  try {
    const [rows] = await req.db.query(
      `SELECT c.user_id AS author_id, t.project_id
       FROM comments c JOIN tasks t ON c.task_id = t.task_id
       WHERE c.comment_id = ?`,
      [commentId]
    );
    if (rows.length === 0) return res.json(req.f.json.fail(404, 'Comment not found.'));

    const [memberRows] = await req.db.query('SELECT role FROM project_members WHERE user_id = ? AND project_id = ?', [userId, rows[0].project_id]);
    const role = memberRows[0]?.role;
    if (Number(rows[0].author_id) !== Number(userId) && role !== 'manager') {
      return res.json(req.f.json.fail(403, 'You must be the author or project manager to delete this comment.'));
    }

    await req.db.query('DELETE FROM comments WHERE comment_id = ?', [commentId]);
    return res.json(req.f.json.success('Comment deleted.'));
  } catch (error) {
    console.error('Error deleting comment.', error);
    return res.json(req.f.json.error('Failed to delete comment.'));
  }
};
