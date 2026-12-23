/**
 * Loads everything the class editor needs for one class (teacher view):
 * the teacher's courses/quizzes, what is assigned, and per-student mastery.
 */
const { get, all } = require('./db');
const { syncClassStudents } = require('./formbar-classes');

async function loadClassState(classId, userId, options) {
    const opts = options || {};
    const classItem = await get('SELECT id, name, formbar_class_id, focused_course_id FROM classes WHERE id = ?', [classId]);
    if (!classItem) return null;

    const teacherMembership = await get(
        "SELECT is_active FROM class_members WHERE class_id = ? AND user_id = ? AND role = 'teacher'",
        [classId, userId]
    );
    const isArchivedClass = teacherMembership ? teacherMembership.is_active === 0 : false;

    if (opts.sync && classItem.formbar_class_id) {
        try { await syncClassStudents(classId, classItem.formbar_class_id); } catch (err) { console.error('Class sync failed:', err.message); }
    }
    const courses = await all(
        'SELECT id, name FROM courses WHERE owner_id = ? ORDER BY sort_order, id',
        [userId]
    );
    const assignedCourses = await all(
        "SELECT course_id, COALESCE(mastery_intensity, 'standard') as mastery_intensity FROM class_courses WHERE class_id = ?",
        [classId]
    );
    const assignedCourseIds = new Set(assignedCourses.map(r => r.course_id));
    const masteryIntensityByCourse = {};
    assignedCourses.forEach(r => {
        masteryIntensityByCourse[r.course_id] = (r.mastery_intensity || 'standard').toLowerCase();
    });

    const quizzes = await all(
        `SELECT q.id, q.name, q.course_id
         FROM quizzes q
         JOIN courses c ON q.course_id = c.id
         WHERE c.owner_id = ?
         ORDER BY q.course_id, q.sort_order, q.id`,
        [userId]
    );
    const assignedQuizzes = await all(
        'SELECT quiz_id FROM class_quizzes WHERE class_id = ?',
        [classId]
    );
    const assignedQuizIds = new Set(assignedQuizzes.map(r => r.quiz_id));

    // Build per-student mastery overview for this class across all assigned courses
    const students = await all(
        `SELECT u.id, u.username, u.formbar_id, cm.is_active
         FROM class_members cm
         JOIN users u ON u.id = cm.user_id
         WHERE cm.class_id = ? AND cm.role = 'student'
         ORDER BY cm.is_active DESC, u.username COLLATE NOCASE`,
        [classId]
    );

    let studentMastery = [];
    if (students.length && assignedCourseIds.size > 0) {
        const courseIds = Array.from(assignedCourseIds);
        const studentIds = students.map(s => s.id);

        const coursePlaceholders = courseIds.map(() => '?').join(',');
        const studentPlaceholders = studentIds.map(() => '?').join(',');

        // Precompute total task counts per course so overall mastery can
        // be based on all tasks, not just those with mastery records.
        const allTasks = await all(
            `SELECT id, course_id
             FROM tasks
             WHERE course_id IN (${coursePlaceholders})
             ORDER BY course_id, sort_order, id`,
            courseIds
        );
        const tasksByCourse = {};
        (allTasks || []).forEach(r => {
            if (!tasksByCourse[r.course_id]) tasksByCourse[r.course_id] = 0;
            tasksByCourse[r.course_id] += 1;
        });

        // Map course_id -> name for display
        const courseMeta = {};
        (courses || []).forEach(c => {
            if (assignedCourseIds.has(c.id)) {
                courseMeta[c.id] = { id: c.id, name: c.name };
            }
        });

        const masteryRows = await all(
            `SELECT tm.user_id, tm.course_id, tm.task_id, tm.mastery,
                    t.name as task_name, u.id as unit_id, u.name as unit_name,
                    u.sort_order as unit_order, t.sort_order as task_order
             FROM task_mastery tm
             JOIN tasks t ON tm.task_id = t.id
             LEFT JOIN unit_tasks ut ON ut.task_id = t.id
             LEFT JOIN units u ON ut.unit_id = u.id
             WHERE tm.course_id IN (${coursePlaceholders})
               AND tm.user_id IN (${studentPlaceholders})
             ORDER BY tm.user_id, tm.course_id, unit_order, unit_id, task_order, t.id`,
            [...courseIds, ...studentIds]
        );

        const byStudent = {};
        (masteryRows || []).forEach(r => {
            if (!byStudent[r.user_id]) {
                byStudent[r.user_id] = {
                    courses: {}
                };
            }
            const s = byStudent[r.user_id];
            if (!s.courses[r.course_id]) {
                s.courses[r.course_id] = {
                    id: r.course_id,
                    name: (courseMeta[r.course_id] && courseMeta[r.course_id].name) || ('Course ' + r.course_id),
                    units: {},
                    totalMastery: 0,
                    masteryCount: 0
                };
            }
            const c = s.courses[r.course_id];
            const unitId = r.unit_id || 0;
            const unitName = r.unit_name || 'Ungrouped';
            if (!c.units[unitId]) {
                c.units[unitId] = {
                    id: r.unit_id,
                    name: unitName,
                    tasks: []
                };
            }
            const u = c.units[unitId];
            const m = typeof r.mastery === 'number' ? r.mastery : 0;
            u.tasks.push({
                taskId: r.task_id,
                taskName: r.task_name,
                mastery: m,
                attempts: null,
                taskOrder: r.task_order
            });
            c.totalMastery += m;
            c.masteryCount += 1;
        });

        studentMastery = students.map(st => {
            const s = byStudent[st.id];
            const coursesForStudent = [];
            let totalMasteryAll = 0;
            let totalTasksAll = 0;

            if (s && s.courses) {
                Object.values(s.courses).forEach(c => {
                    const courseTaskCount = tasksByCourse[c.id] || c.masteryCount || 0;
                    const courseOverall =
                        c.totalMastery > 0 && courseTaskCount > 0
                            ? c.totalMastery / courseTaskCount
                            : 0;
                    coursesForStudent.push({
                        id: c.id,
                        name: c.name,
                        overallMastery: courseOverall,
                        units: Object.values(c.units)
                    });
                    totalMasteryAll += c.totalMastery;
                    totalTasksAll += courseTaskCount;
                });
            }

            const overall =
                totalTasksAll > 0 && totalMasteryAll > 0
                    ? totalMasteryAll / totalTasksAll
                    : 0;

            return {
                id: st.id,
                name: st.username,
                overallMastery: overall,
                courses: coursesForStudent,
                formbarId: st.formbar_id,
                isActive: st.is_active !== 0
            };
        });
    } else {
        studentMastery = students.map(st => ({
            id: st.id,
            name: st.username,
            overallMastery: 0,
            courses: [],
            formbarId: st.formbar_id,
            isActive: st.is_active !== 0
        }));
    }

    return {
        classItem,
        isArchivedClass,
        courses,
        assignedCourseIds: Array.from(assignedCourseIds),
        masteryIntensityByCourse,
        quizzes,
        assignedQuizIds: Array.from(assignedQuizIds),
        studentMastery
    };
}

module.exports = { loadClassState };
