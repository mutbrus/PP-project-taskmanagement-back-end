const { createNotification } = require('../notifications/notification');

const safeNumber = (value, fallback = 0) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
};
const clampPercent = (value) => Math.max(0, Math.min(100, Math.round(safeNumber(value))));
const normalizeTaskState = (statusId, percentComplete) => {
  let normalizedStatusId = Number(statusId || 1);
  let normalizedPercent = clampPercent(percentComplete);

  if (normalizedPercent >= 100) {
    normalizedStatusId = 4;
    normalizedPercent = 100;
  } else if (normalizedStatusId === 4) {
    normalizedPercent = 100;
  } else if (normalizedStatusId === 1) {
    normalizedPercent = 0;
  } else {
    normalizedPercent = Math.min(normalizedPercent, 99);
  }

  return { status_id: normalizedStatusId, percent_complete: normalizedPercent };
};
const validPriority = (value) => ['Low', 'Medium', 'High'].includes(value);
const validRisk = (value) => ['Low', 'Medium', 'High'].includes(value);
const validStatusId = (value) => Number.isInteger(Number(value)) && Number(value) >= 1 && Number(value) <= 5;
const logActivity = async (req, { userId = null, projectId = null, taskId = null, action = 'info', message = '' }) => {
  try {
    await req.db.query('INSERT INTO activity_log (user_id, project_id, task_id, action, message, created_at) VALUES (?, ?, ?, ?, ?, NOW())', [userId, projectId, taskId, action, message]);
  } catch (err) {
    console.error('Activity log error:', err.message);
  }
};
const normalizeAssigneeIds = async (req, assigneeIds = []) => {
  if (!Array.isArray(assigneeIds)) assigneeIds = assigneeIds ? [assigneeIds] : [];
  const converted = [];

  for (const id of assigneeIds) {
    if (id === null || id === undefined || id === '') continue;

    if (!Number.isNaN(Number(id))) {
      converted.push(Number(id));
      continue;
    }

    const [userRows] = await req.db.query('SELECT user_id FROM users WHERE hash = ? LIMIT 1', [id]);
    if (userRows.length) converted.push(userRows[0].user_id);
  }

  return [...new Set(converted)];
};
const requestedAssignees = (body = {}) => {
  if (Array.isArray(body.assignees)) return body.assignees;
  if (Array.isArray(body.assignee_user_id)) return body.assignee_user_id;
  if (body.assignee_user_id !== undefined) return [body.assignee_user_id];
  if (body.assignee !== undefined) return [body.assignee];
  return [];
};

const validateProjectAssignees = async (req, projectId, assigneeIds = []) => {
  if (!assigneeIds.length) return true;
  const [rows] = await req.db.query(
    'SELECT user_id FROM project_members WHERE project_id = ? AND user_id IN (?)',
    [projectId, assigneeIds]
  );
  return rows.length === assigneeIds.length;
};

const attachAssignees = async (req, rows = []) => {
  if (!rows.length) return rows;
  const taskIds = rows.map((task) => task.task_id);
  const [assigneeRows] = await req.db.query(
    `SELECT ta.task_id, u.user_id, u.full_name, u.email
     FROM task_assignees ta
     JOIN users u ON u.user_id = ta.user_id
     WHERE ta.task_id IN (?)`,
    [taskIds]
  );

  const byTask = assigneeRows.reduce((acc, row) => {
    const key = String(row.task_id);
    if (!acc[key]) acc[key] = [];
    acc[key].push(row.user_id);
    return acc;
  }, {});
  const detailsByTask = assigneeRows.reduce((acc, row) => {
    const key = String(row.task_id);
    if (!acc[key]) acc[key] = [];
    acc[key].push({
      user_id: row.user_id,
      full_name: row.full_name,
      email: row.email,
      avatar: (row.full_name || row.email || 'U').slice(0, 2).toUpperCase(),
    });
    return acc;
  }, {});

  return rows.map((task) => ({
    ...task,
    assignee_ids: byTask[String(task.task_id)] || [],
    assignees: detailsByTask[String(task.task_id)] || [],
    assigneeDetails: detailsByTask[String(task.task_id)] || [],
  }));
};

exports.getList = async (req, res) => {
  const { projectId } = req.params;

  try {
    const { status, priority, assignee, sortBy, sortOrder, search } = req.query;
    const page = parseInt(req.query.page, 10) || 1;
    const size = parseInt(req.query.size, 10) || 10;
    const safePage = page > 0 ? page : 1;
    const safeSize = size > 0 ? size : 10;
    const offset = (safePage - 1) * safeSize;

    const whereClause = ['t.project_id = ?'];
    const queryValues = [projectId];
    let joins = '';

    if (status) {
      whereClause.push('t.status_id = ?');
      queryValues.push(status);
    }

    if (priority) {
      whereClause.push('t.priority = ?');
      queryValues.push(priority);
    }

    if (search) {
      whereClause.push('(t.title LIKE ? OR t.description LIKE ?)');
      queryValues.push(`%${search}%`, `%${search}%`);
    }

    if (assignee) {
      joins = 'JOIN task_assignees ta ON t.task_id = ta.task_id';
      whereClause.push('ta.user_id = ?');
      queryValues.push(assignee);
    }

    const sortableColumns = {
      dueDate: 't.due_date',
      createdAt: 't.created_at',
      title: 't.title',
      priority: "FIELD(t.priority, 'High', 'Medium', 'Low')",
    };
    const sortColumn = sortableColumns[sortBy] || 't.created_at';
    const order = sortOrder && sortOrder.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const whereString = whereClause.join(' AND ');

    const countSql = `SELECT COUNT(DISTINCT t.task_id) as total FROM tasks t ${joins} WHERE ${whereString}`;
    const dataSql = `
      SELECT DISTINCT t.*
      FROM tasks t
      ${joins}
      WHERE ${whereString}
      ORDER BY ${sortColumn} ${order}
      LIMIT ? OFFSET ?;
    `;

    const [[countRows], [tasks]] = await Promise.all([
      req.db.query(countSql, queryValues),
      req.db.query(dataSql, [...queryValues, safeSize, offset]),
    ]);

    const tasksWithAssignees = await attachAssignees(req, tasks);

    return res.json(req.f.json.success({
      tasks: tasksWithAssignees,
      pagination: {
        totalItems: countRows[0]?.total || 0,
        totalPage: Math.ceil((countRows[0]?.total || 0) / safeSize),
        currentPage: safePage,
        pageSize: safeSize,
      },
    }));
  } catch (err) {
    console.error('Error fetching tasks: ', err);
    return res.json(req.f.json.error('Failed to fetch tasks.'));
  }
};

exports.getSingle = async (req, res) => {
  const { projectId, taskId } = req.params;

  try {
    const [taskRows] = await req.db.query(
      'SELECT * FROM tasks WHERE task_id = ? AND project_id = ? LIMIT 1',
      [taskId, projectId]
    );

    if (taskRows.length === 0) return res.json(req.f.json.fail(404, 'Task not found in this project.'));

    const [task] = await attachAssignees(req, taskRows);
    return res.json(req.f.json.success(task));
  } catch (err) {
    console.error('Error fetching task', err);
    return res.json(req.f.json.error('Failed to fetch task.'));
  }
};

exports.create = async (req, res) => {
  const { projectId } = req.params;
  const title = req.body.title?.trim();
  const description = req.body.description || null;
  const due_date = req.body.due_date || null;
  const priority = req.body.priority || 'Medium';
  const requestedStatusId = Number(req.body.status_id || 1);
  const creator_id = req.user_id;
  const parent_task_id = req.body.parent_task_id || null;
  const estimated_hours = safeNumber(req.body.estimated_hours);
  const actual_hours = safeNumber(req.body.actual_hours);
  const taskState = normalizeTaskState(requestedStatusId, req.body.percent_complete);
  const risk_level = req.body.risk_level || 'Low';
  const task_hash = req.f.generate();

  if (!title || !creator_id) return res.json(req.f.json.fail(400, 'Title is required.'));
  if (!validStatusId(requestedStatusId)) return res.json(req.f.json.fail(400, 'Invalid task status.'));
  if (!validPriority(priority)) return res.json(req.f.json.fail(400, 'Invalid task priority.'));
  if (!validRisk(risk_level)) return res.json(req.f.json.fail(400, 'Invalid task risk level.'));

  await req.db.beginTransaction();
  try {
    if (parent_task_id) {
      const [parentTaskRow] = await req.db.query('SELECT project_id FROM tasks WHERE task_id = ?', [parent_task_id]);
      if (parentTaskRow.length === 0) {
        await req.db.rollback();
        return res.json(req.f.json.fail(404, 'Parent task not found'));
      }

      if (String(parentTaskRow[0].project_id) !== String(projectId)) {
        await req.db.rollback();
        return res.json(req.f.json.fail(400, 'Parent task must belong to the same project.'));
      }
    }

    const insertQuery = `
      INSERT INTO tasks (
        project_id, task_hash, title, description, status_id, priority,
        creator_id, due_date, parent_task_id, estimated_hours, actual_hours, percent_complete, risk_level,
        created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,NOW(),NOW())`;

    const [taskRows] = await req.db.query(insertQuery, [
      projectId,
      task_hash,
      title,
      description,
      taskState.status_id,
      priority,
      creator_id,
      due_date,
      parent_task_id,
      estimated_hours,
      actual_hours,
      taskState.percent_complete,
      risk_level,
    ]);

    const newTaskId = taskRows.insertId;
    const assigneeIds = await normalizeAssigneeIds(req, requestedAssignees(req.body));

    if (assigneeIds.length > 0) {
      const assigneesAreMembers = await validateProjectAssignees(req, projectId, assigneeIds);
      if (!assigneesAreMembers) {
        await req.db.rollback();
        return res.json(req.f.json.fail(400, 'Task assignees must be members of this project.'));
      }

      const assigneeValues = assigneeIds.map((userId) => [newTaskId, userId]);
      await req.db.query('INSERT IGNORE INTO task_assignees (task_id, user_id) VALUES ?', [assigneeValues]);
      await Promise.all(assigneeIds
        .filter((assigneeId) => Number(assigneeId) !== Number(creator_id))
        .map((assigneeId) => createNotification(req, {
          userId: assigneeId,
          projectId,
          taskId: newTaskId,
          type: 'task_assigned',
          message: `You were assigned to task: ${title}`,
        })));
    }

    await logActivity(req, { userId: creator_id, projectId, taskId: newTaskId, action: 'task_created', message: `Created task: ${title}` });
    await req.db.commit();

    const [newTaskRows] = await req.db.query('SELECT * FROM tasks WHERE task_id = ?', [newTaskId]);
    const [newTask] = await attachAssignees(req, newTaskRows);
    return res.json(req.f.json.success(newTask));
  } catch (err) {
    await req.db.rollback();
    console.error('Database error', err);
    return res.json(req.f.json.error('Database error'));
  }
};

exports.update = async (req, res) => {
  const { projectId, taskId } = req.params;
  const userId = req.user_id;

  if (Object.keys(req.body).length === 0) {
    return res.json(req.f.json.fail(400, 'Request body cannot be empty for an update.'));
  }

  await req.db.beginTransaction();
  try {
    const [memberRows] = await req.db.query(
      'SELECT role FROM project_members WHERE user_id = ? AND project_id = ?',
      [userId, projectId]
    );
    const [assigneeRows] = await req.db.query('SELECT user_id FROM task_assignees WHERE task_id = ?', [taskId]);

    if (memberRows.length === 0) {
      await req.db.rollback();
      return res.json(req.f.json.fail(403, 'Access Denied: You are not a member of this project.'));
    }

    const userProjectRole = memberRows[0].role;
    const isAssigned = assigneeRows.some((assignee) => Number(assignee.user_id) === Number(userId));

    if (userProjectRole !== 'manager' && !isAssigned) {
      await req.db.rollback();
      return res.json(req.f.json.fail(403, 'Permission Denied: You must be a project manager or assigned to this task to update it.'));
    }

    const updateFields = [];
    const queryValues = [];
    const addField = (fieldName, value) => {
      if (value !== undefined) {
        updateFields.push(`${fieldName} = ?`);
        queryValues.push(value);
      }
    };

    addField('title', req.body.title?.trim());
    addField('description', req.body.description);
    addField('due_date', req.body.due_date);
    if (req.body.priority !== undefined && !validPriority(req.body.priority)) {
      await req.db.rollback();
      return res.json(req.f.json.fail(400, 'Invalid task priority.'));
    }
    if (req.body.status_id !== undefined && !validStatusId(req.body.status_id)) {
      await req.db.rollback();
      return res.json(req.f.json.fail(400, 'Invalid task status.'));
    }
    if (req.body.risk_level !== undefined && !validRisk(req.body.risk_level)) {
      await req.db.rollback();
      return res.json(req.f.json.fail(400, 'Invalid task risk level.'));
    }

    const hasStatusOrProgress = req.body.status_id !== undefined || req.body.percent_complete !== undefined;
    let nextState = null;

    if (hasStatusOrProgress) {
      const [currentRows] = await req.db.query('SELECT status_id, percent_complete FROM tasks WHERE task_id = ? AND project_id = ? LIMIT 1', [taskId, projectId]);
      if (currentRows.length === 0) {
        await req.db.rollback();
        return res.json(req.f.json.fail(404, 'Task not found in this project.'));
      }

      nextState = normalizeTaskState(
        req.body.status_id !== undefined ? req.body.status_id : currentRows[0].status_id,
        req.body.percent_complete !== undefined ? req.body.percent_complete : currentRows[0].percent_complete
      );
    }

    addField('priority', req.body.priority);
    addField('status_id', nextState?.status_id);
    addField('estimated_hours', req.body.estimated_hours !== undefined ? safeNumber(req.body.estimated_hours) : undefined);
    addField('actual_hours', req.body.actual_hours !== undefined ? safeNumber(req.body.actual_hours) : undefined);
    addField('percent_complete', nextState?.percent_complete);
    addField('risk_level', req.body.risk_level);

    if (updateFields.length > 0) {
      updateFields.push('updated_at = NOW()');
      await req.db.query(
        `UPDATE tasks SET ${updateFields.join(', ')} WHERE task_id = ? AND project_id = ?`,
        [...queryValues, taskId, projectId]
      );
    }

    if (Array.isArray(req.body.assignees) || Array.isArray(req.body.assignee_user_id)) {
      const oldAssigneeIds = assigneeRows.map((row) => Number(row.user_id));
      await req.db.query('DELETE FROM task_assignees WHERE task_id = ?', [taskId]);
      const assigneeIds = await normalizeAssigneeIds(req, requestedAssignees(req.body));
      if (assigneeIds.length > 0) {
        const assigneesAreMembers = await validateProjectAssignees(req, projectId, assigneeIds);
        if (!assigneesAreMembers) {
          await req.db.rollback();
          return res.json(req.f.json.fail(400, 'Task assignees must be members of this project.'));
        }

        const assigneeValues = assigneeIds.map((id) => [taskId, id]);
        await req.db.query('INSERT IGNORE INTO task_assignees (task_id, user_id) VALUES ?', [assigneeValues]);
        const newlyAssigned = assigneeIds.filter((id) => !oldAssigneeIds.includes(Number(id)) && Number(id) !== Number(userId));
        await Promise.all(newlyAssigned.map((assigneeId) => createNotification(req, {
          userId: assigneeId,
          projectId,
          taskId,
          type: 'task_assigned',
          message: `You were assigned to task: ${req.body.title?.trim() || 'Task updated'}`,
        })));
      }
    }

    await logActivity(req, { userId, projectId, taskId, action: 'task_updated', message: `Updated task: ${req.body.title?.trim() || taskId}` });
    await req.db.commit();

    const [updatedTaskRows] = await req.db.query('SELECT * FROM tasks WHERE task_id = ? AND project_id = ?', [taskId, projectId]);
    if (updatedTaskRows.length === 0) return res.json(req.f.json.fail(404, 'Task not found in this project.'));

    const [updatedTask] = await attachAssignees(req, updatedTaskRows);
    return res.json(req.f.json.success(updatedTask));
  } catch (err) {
    await req.db.rollback();
    console.error('Error updating task', err);
    return res.json(req.f.json.error('Failed to update task.'));
  }
};

exports.delete = async (req, res) => {
  const { projectId, taskId } = req.params;

  await req.db.beginTransaction();
  try {
    await req.db.query('DELETE FROM task_assignees WHERE task_id = ?', [taskId]);
    await req.db.query('DELETE FROM comments WHERE task_id = ?', [taskId]);

    const [deleteResult] = await req.db.query(
      'DELETE FROM tasks WHERE task_id = ? AND project_id = ?',
      [taskId, projectId]
    );

    if (deleteResult.affectedRows === 0) {
      await req.db.rollback();
      return res.json(req.f.json.fail(404, 'Task not found in this project.'));
    }

    await logActivity(req, { userId: req.user_id, projectId, taskId, action: 'task_deleted', message: `Deleted task ${taskId}` });
    await req.db.commit();
    return res.json(req.f.json.success('Task deleted successfully.'));
  } catch (err) {
    await req.db.rollback();
    console.error('Database', err);
    return res.json(req.f.json.error('Database Error!'));
  }
};

exports.updateStatus = async (req, res) => {
  const { projectId, taskId } = req.params;
  const userId = req.user_id;
  const requestedStatusId = Number(req.body.status_id);
  const requestedPercent = req.body.percent_complete;
  const taskState = normalizeTaskState(requestedStatusId, requestedPercent);

  if (!validStatusId(requestedStatusId)) return res.json(req.f.json.fail(400, 'A valid status ID from 1 to 5 is required.'));

  try {
    const [memberRows] = await req.db.query(
      'SELECT role FROM project_members WHERE user_id = ? AND project_id = ?',
      [userId, projectId]
    );
    const [assigneeRows] = await req.db.query('SELECT user_id FROM task_assignees WHERE task_id = ?', [taskId]);

    if (memberRows.length === 0) return res.json(req.f.json.fail(403, 'Access Denied: You are not a member of this project.'));

    const userProjectRole = memberRows[0].role;
    const isAssigned = assigneeRows.some((assignee) => Number(assignee.user_id) === Number(userId));

    if (userProjectRole !== 'manager' && !isAssigned) {
      return res.json(req.f.json.fail(403, 'Permission Denied: You must be a project manager or assigned to this task to update its status.'));
    }

    const [currentTaskRows] = await req.db.query(
      'SELECT percent_complete FROM tasks WHERE task_id = ? AND project_id = ? LIMIT 1',
      [taskId, projectId]
    );
    if (currentTaskRows.length === 0) return res.json(req.f.json.fail(404, 'Task not found in this project.'));

    const finalState = req.body.percent_complete === undefined
      ? normalizeTaskState(taskState.status_id, currentTaskRows[0].percent_complete)
      : taskState;

    const [result] = await req.db.query(
      'UPDATE tasks SET status_id = ?, percent_complete = ?, updated_at = NOW() WHERE task_id = ? AND project_id = ?',
      [finalState.status_id, finalState.percent_complete, taskId, projectId]
    );

    if (result.affectedRows === 0) return res.json(req.f.json.fail(404, 'Task not found in this project.'));

    await Promise.all(assigneeRows
      .filter((assignee) => Number(assignee.user_id) !== Number(userId))
      .map((assignee) => createNotification(req, {
        userId: assignee.user_id,
        projectId,
        taskId,
        type: 'task_status',
        message: `Task status was updated.`,
      })));

    await logActivity(req, { userId, projectId, taskId, action: 'status_updated', message: `Updated task status to ${finalState.status_id}` });
    const [updatedTaskRows] = await req.db.query('SELECT * FROM tasks WHERE task_id = ?', [taskId]);
    const [updatedTask] = await attachAssignees(req, updatedTaskRows);
    return res.json(req.f.json.success(updatedTask));
  } catch (err) {
    console.error('Error updating status ID', err);
    return res.json(req.f.json.error('Failed to update task status'));
  }
};
