// Read-only mastery summaries for the student-facing pages.
const { get, all } = require('./db');

// Same cut-off the mastery AI coach uses: tasks at or below this still need work.
const MASTERED_ABOVE = 0.91;

async function getTaskMastery(userId, taskId) {
    if (!taskId) return null;
    const row = await get(
        `SELECT t.id, t.name, COALESCE(tm.mastery, 0) AS mastery
         FROM tasks t
         LEFT JOIN task_mastery tm ON tm.task_id = t.id AND tm.course_id = t.course_id AND tm.user_id = ?
         WHERE t.id = ?`,
        [userId, taskId]
    );
    return row ? { id: row.id, name: row.name, pct: Math.round(row.mastery * 100) } : null;
}

async function getCourseMastery(userId, courseId) {
    if (!courseId) return null;
    const rows = await all(
        `SELECT t.id AS task_id, COALESCE(tm.mastery, 0) AS mastery, u.id AS unit_id, u.name AS unit_name
         FROM tasks t
         LEFT JOIN unit_tasks ut ON ut.task_id = t.id
         LEFT JOIN units u ON u.id = ut.unit_id
         LEFT JOIN task_mastery tm ON tm.task_id = t.id AND tm.course_id = t.course_id AND tm.user_id = ?
         WHERE t.course_id = ?
         ORDER BY u.sort_order, u.id, t.sort_order, t.id`,
        [userId, courseId]
    );
    return summarizeMastery(rows.map((r) => ({
        taskId: r.task_id, mastery: r.mastery, unitId: r.unit_id, unitName: r.unit_name
    })));
}

/** rows: [{ taskId, mastery, unitId, unitName }]. A task in two units counts once overall. */
function summarizeMastery(rows) {
    const tasks = new Map();
    const units = new Map();
    rows.forEach((r) => {
        tasks.set(r.taskId, r.mastery || 0);
        const key = r.unitId || 0;
        if (!units.has(key)) units.set(key, { name: r.unitName || 'Ungrouped', sum: 0, count: 0 });
        const unit = units.get(key);
        unit.sum += r.mastery || 0;
        unit.count += 1;
    });
    const values = Array.from(tasks.values());
    const share = (n) => (values.length ? Math.round((n / values.length) * 100) : 0);
    const mastered = share(values.filter((v) => v > MASTERED_ABOVE).length);
    const learning = share(values.filter((v) => v > 0 && v <= MASTERED_ABOVE).length);
    return {
        average: values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 100) : 0,
        mastered,
        learning,
        notStarted: values.length ? Math.max(0, 100 - mastered - learning) : 0,
        units: Array.from(units.values()).map((u) => ({ name: u.name, pct: Math.round((u.sum / u.count) * 100) }))
    };
}

module.exports = { getTaskMastery, getCourseMastery, summarizeMastery };
