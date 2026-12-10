// Imports
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const app = express();
const jwt = require('jsonwebtoken');
const session = require('express-session');
const { io } = require('socket.io-client');
const SQLiteStore = require('connect-sqlite3')(session);
const { db, get, all, run } = require('./lib/db');
const { createRateLimiter } = require('./lib/rate-limit');
const config = require('./lib/config');
const { isTeacherToken } = require('./lib/teacher-access');

// Database is opened in lib/db.js

//Constants
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'your_secret_key';
const AUTH_URL = process.env.AUTH_URL || 'http://localhost:420/oauth';
const RAW_THIS_URL = process.env.THIS_URL || `http://localhost:${PORT}`;
const API_KEY = process.env.API_KEY || 'your_api_key';

function normalizeThisUrlBase(url) {
    const raw = String(url || '').trim();
    if (!raw) return `http://localhost:${PORT}`;
    const noTrailingSlash = raw.replace(/\/+$/, '');
    return noTrailingSlash.replace(/\/login$/i, '');
}

function ensureLoginPath(urlBase) {
    const base = String(urlBase || '').replace(/\/+$/, '');
    return base + '/login';
}

const THIS_URL = normalizeThisUrlBase(RAW_THIS_URL);
const LOGIN_REDIRECT_URL = ensureLoginPath(THIS_URL);
const apiRateLimiter = createRateLimiter({
    windowMs: config.apiRateLimitWindowMs,
    max: config.apiRateLimitMax,
    message: 'Too many API requests, please try again shortly'
});

// Debug: log env on startup
console.log('[DEBUG] Env loaded:', {
    PORT,
    AUTH_URL,
    THIS_URL,
    LOGIN_REDIRECT_URL,
    SESSION_SECRET_SET: !!SESSION_SECRET,
    API_KEY_SET: !!API_KEY,
    oauthRedirectUrl: `${AUTH_URL}/oauth?redirectURL=${encodeURIComponent(LOGIN_REDIRECT_URL)}`
});

// Middleware
app.set('view engine', 'ejs');
app.use(express.static('public'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use((req, res, next) => {
    res.locals.thisUrl = THIS_URL;
    next();
});

app.use(session({
    store: new SQLiteStore({ db: 'sessions.db', dir: './db' }),
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false
}))

function isAuthenticated(req, res, next) {
    if (!req.session.user) {
        console.log('[DEBUG] isAuthenticated: no session.user, redirecting to /login');
        return res.redirect('/login');
    }
    if (req.session.userId == null) {
        get('SELECT id FROM users WHERE username = ?', [req.session.user])
            .then((row) => { if (row) req.session.userId = row.id; next(); })
            .catch(() => next());
    } else next();
};

// Expose a simple teacher flag to views based on Formbar permissions
app.use((req, res, next) => {
  res.locals.isTeacher = isTeacherToken(req.session && req.session.token);
  next();
});

app.use(async (req, res, next) => {
    res.locals.navCourses = [];
    res.locals.navClasses = [];
    if (!req.session || !req.session.userId || req.method !== 'GET' || !req.accepts('html')) {
        return next();
    }

    try {
        res.locals.navClasses = await all(
            `SELECT c.id, c.name, c.sort_order, cm.role
             FROM classes c
             JOIN class_members cm ON cm.class_id = c.id
             WHERE cm.user_id = ?
             ORDER BY c.sort_order, c.name COLLATE NOCASE, c.id`,
            [req.session.userId]
        );

        if (res.locals.navClasses.length) {
            const classIds = res.locals.navClasses.map((classItem) => classItem.id);
            const placeholders = classIds.map(() => '?').join(',');
            const [classCourses, classQuizzes] = await Promise.all([
                all(
                    `SELECT cc.class_id, c.id, c.name
                     FROM class_courses cc
                     JOIN courses c ON c.id = cc.course_id
                     WHERE cc.class_id IN (${placeholders})
                     ORDER BY cc.class_id, c.sort_order, c.name COLLATE NOCASE, c.id`,
                    classIds
                ),
                all(
                    `SELECT cq.class_id, cq.quiz_id, cq.title_override, q.name, q.course_id
                     FROM class_quizzes cq
                     JOIN quizzes q ON q.id = cq.quiz_id
                     WHERE cq.class_id IN (${placeholders})
                     ORDER BY cq.class_id, cq.assigned_at DESC, q.name COLLATE NOCASE, q.id`,
                    classIds
                )
            ]);
            const classById = new Map(res.locals.navClasses.map((classItem) => [classItem.id, {
                ...classItem,
                courses: [],
                quizzes: []
            }]));
            classCourses.forEach((course) => classById.get(course.class_id).courses.push(course));
            classQuizzes.forEach((quiz) => classById.get(quiz.class_id).quizzes.push(quiz));
            res.locals.navClasses = Array.from(classById.values());
        }

        if (res.locals.isTeacher) {
            res.locals.navCourses = await all(
                'SELECT id, name, sort_order FROM courses WHERE owner_id = ? ORDER BY sort_order, name COLLATE NOCASE, id',
                [req.session.userId]
            );

            if (!res.locals.navCourses.length) {
                const importUser = await get('SELECT id FROM users WHERE username = ?', ['import-user']);
                if (importUser) {
                    res.locals.navCourses = await all(
                        'SELECT id, name, sort_order FROM courses WHERE owner_id = ? ORDER BY sort_order, name COLLATE NOCASE, id',
                        [importUser.id]
                    );
                }
            }
        }
        next();
    } catch (err) {
        console.error('Error loading shared navigation:', err.message);
        next();
    }
});

// Debug endpoint first - no auth, for testing
app.get('/debug', async (req, res) => {
    const oauthUrl = `${AUTH_URL}/oauth?redirectURL=${encodeURIComponent(LOGIN_REDIRECT_URL)}`;
    let fetchResult = { status: null, ok: null, error: null };
    try {
        const resp = await fetch(oauthUrl, { redirect: 'manual' });
        fetchResult = { status: resp.status, ok: resp.ok };
    } catch (e) {
        fetchResult.error = e.message;
    }
    res.json({
        env: { PORT, AUTH_URL, THIS_URL, LOGIN_REDIRECT_URL, oauthUrl },
        session: req.session ? { user: req.session.user, userId: req.session.userId } : null,
        fetchOAuth: fetchResult
    });
});

const apiRouter = require('./routes/api');
app.use('/api', apiRateLimiter, apiRouter);
const progressRouter = require('./routes/progress');
app.use(progressRouter);

// Login/logout must be before isAuthenticated middleware to avoid redirect loops
app.get('/login', async (req, res) => {
    const oauthUrl = `${AUTH_URL}/oauth?redirectURL=${encodeURIComponent(LOGIN_REDIRECT_URL)}`;
    console.log('[DEBUG] GET /login', { hasToken: !!req.query.token, sessionUser: !!req.session?.user, queryKeys: Object.keys(req.query || {}) });

    if (!req.query.token && req.session.user) {
        return res.redirect('/');
    }

    if (req.query.token) {
        let tokenData = jwt.decode(req.query.token);
        console.log('[DEBUG] Token decoded:', tokenData ? { displayName: tokenData.displayName, id: tokenData.id, sub: tokenData.sub } : 'null');
        if (!tokenData) {
            console.log('[DEBUG] Invalid token, redirecting to OAuth');
            return res.redirect(oauthUrl);
        }
        req.session.token = tokenData;
        req.session.user = tokenData.displayName;
        const formbarId = tokenData.id != null ? tokenData.id : tokenData.sub;

        try {
            // Save or update user: find by formbar_id or username, set formbar_id if missing
            const existingByFormbar = formbarId != null
                ? await get('SELECT id FROM users WHERE formbar_id = ?', [formbarId])
                : null;
            const existingByUsername = await get('SELECT id, formbar_id FROM users WHERE username = ?', [tokenData.displayName]);

            if (existingByFormbar) {
                req.session.userId = existingByFormbar.id;
                if (existingByUsername && existingByUsername.id !== existingByFormbar.id) {
                    await run('UPDATE users SET username = ? WHERE id = ?', [tokenData.displayName, existingByFormbar.id]);
                } else if (!existingByUsername) {
                    await run('UPDATE users SET username = ? WHERE id = ?', [tokenData.displayName, existingByFormbar.id]);
                }
            } else if (existingByUsername) {
                req.session.userId = existingByUsername.id;
                if (formbarId != null && existingByUsername.formbar_id == null) {
                    await run('UPDATE users SET formbar_id = ? WHERE id = ?', [formbarId, existingByUsername.id]);
                }
            } else {
                await run('INSERT INTO users (username, formbar_id) VALUES (?, ?)', [tokenData.displayName, formbarId ?? null]);
                const row = await get('SELECT id FROM users WHERE username = ?', [tokenData.displayName]);
                if (row) req.session.userId = row.id;
            }
            console.log('[DEBUG] User saved, session.userId=', req.session.userId);
            req.session.save((err) => {
                if (err) console.error('[DEBUG] Session save error:', err);
                console.log('[DEBUG] Redirecting to / after login');
                res.redirect('/');
            });
        } catch (err) {
            console.error('[DEBUG] DB error:', err.message);
            res.redirect('/');
        }
    } else {
        console.log('[DEBUG] No token, redirecting to OAuth:', oauthUrl);
        res.redirect(oauthUrl);
    }
});

app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/');
});

app.get('/', async (req, res) => {
    if (!req.session || !req.session.user) {
        return res.render('index', { user: null });
    }

    try {
        if (req.session.userId == null) {
            const userRow = await get('SELECT id FROM users WHERE username = ?', [req.session.user]);
            if (!userRow) {
                return res.status(401).render('index', { user: null });
            }
            req.session.userId = userRow.id;
        }

        const userId = req.session.userId;
        const isTeacher = res.locals.isTeacher;
        let courses;

        if (isTeacher) {
            courses = await all(
                'SELECT id, name, owner_id FROM courses WHERE owner_id = ? ORDER BY sort_order, name COLLATE NOCASE, id',
                [userId]
            );
            if (!courses.length) {
                const importUser = await get('SELECT id FROM users WHERE username = ?', ['import-user']);
                courses = importUser
                    ? await all(
                        'SELECT id, name, owner_id FROM courses WHERE owner_id = ? ORDER BY sort_order, name COLLATE NOCASE, id',
                        [importUser.id]
                    )
                    : [];
            }
        } else {
            courses = await all(
                `SELECT DISTINCT c.id, c.name, c.owner_id
                 FROM courses c
                 JOIN class_courses cc ON cc.course_id = c.id
                 JOIN class_members cm ON cm.class_id = cc.class_id
                 WHERE cm.user_id = ? AND cm.role = 'student'
                 ORDER BY c.name COLLATE NOCASE, c.id`,
                [userId]
            );
        }

        const classes = await all(
            `SELECT c.id, c.name, cm.role,
                    (SELECT COUNT(*) FROM class_members students
                     WHERE students.class_id = c.id AND students.role = 'student') AS student_count,
                    (SELECT COUNT(*) FROM class_courses cc
                     WHERE cc.class_id = c.id) AS course_count,
                    (SELECT COUNT(*) FROM class_quizzes cq
                     WHERE cq.class_id = c.id) AS quiz_count
             FROM classes c
             JOIN class_members cm ON cm.class_id = c.id
             WHERE cm.user_id = ?
             ORDER BY CASE WHEN cm.role = 'teacher' THEN 0 ELSE 1 END,
                      c.sort_order, c.name COLLATE NOCASE, c.id`,
            [userId]
        );

        if (courses.length) {
            const courseIds = courses.map((course) => course.id);
            const placeholders = courseIds.map(() => '?').join(',');
            const [tasks, units, vocabCounts, quizzes, unitTasks, unitVocab, unitQuizzes] = await Promise.all([
                all(`SELECT id, course_id, name, sort_order, task_number
                     FROM tasks WHERE course_id IN (${placeholders})
                     ORDER BY course_id, sort_order, name COLLATE NOCASE, id`, courseIds),
                all(`SELECT id, course_id, name, sort_order
                     FROM units WHERE course_id IN (${placeholders})
                     ORDER BY course_id, sort_order, name COLLATE NOCASE, id`, courseIds),
                all(`SELECT course_id, COUNT(*) AS count
                     FROM vocab_terms WHERE course_id IN (${placeholders}) GROUP BY course_id`, courseIds),
                all(`SELECT id, course_id, name, sort_order
                     FROM quizzes WHERE course_id IN (${placeholders})
                     ORDER BY course_id, sort_order, name COLLATE NOCASE, id`, courseIds),
                all(`SELECT ut.unit_id, t.id, t.name, t.sort_order, t.task_number
                     FROM unit_tasks ut
                     JOIN tasks t ON t.id = ut.task_id
                     WHERE t.course_id IN (${placeholders})
                     ORDER BY ut.unit_id, ut.sort_order, t.sort_order, t.id`, courseIds),
                all(`SELECT uv.unit_id, v.id, v.term, v.definition
                     FROM unit_vocab uv
                     JOIN vocab_terms v ON v.id = uv.vocab_term_id
                     JOIN units u ON u.id = uv.unit_id
                     WHERE u.course_id IN (${placeholders})
                     ORDER BY uv.unit_id, uv.sort_order, v.sort_order, v.id`, courseIds),
                all(`SELECT DISTINCT u.id AS unit_id, q.id, q.name, q.sort_order
                     FROM units u
                     JOIN unit_tasks ut ON ut.unit_id = u.id
                     JOIN tasks t ON t.id = ut.task_id
                     JOIN questions question ON question.task_id = t.id
                     JOIN quiz_questions qq ON qq.question_id = question.id
                     JOIN quizzes q ON q.id = qq.quiz_id AND q.course_id = u.course_id
                     WHERE u.course_id IN (${placeholders})
                     ORDER BY u.id, q.sort_order, q.name COLLATE NOCASE, q.id`, courseIds)
            ]);
            const courseById = new Map(courses.map((course) => [course.id, {
                ...course,
                tasks: [],
                units: [],
                quizzes: []
            }]));
            const unitById = new Map();

            units.forEach((unitRow) => {
                const unit = { ...unitRow, tasks: [], vocab: [], quizzes: [] };
                unitById.set(unit.id, unit);
                courseById.get(unit.course_id).units.push(unit);
            });
            tasks.forEach((task) => courseById.get(task.course_id).tasks.push(task));
            quizzes.forEach((quiz) => courseById.get(quiz.course_id).quizzes.push(quiz));
            unitTasks.forEach((task) => {
                const unit = unitById.get(task.unit_id);
                if (unit) unit.tasks.push(task);
            });
            unitVocab.forEach((vocabTerm) => {
                const unit = unitById.get(vocabTerm.unit_id);
                if (unit) unit.vocab.push(vocabTerm);
            });
            unitQuizzes.forEach((quiz) => {
                const unit = unitById.get(quiz.unit_id);
                if (unit) unit.quizzes.push(quiz);
            });

            const vocabCountByCourse = new Map(vocabCounts.map((row) => [row.course_id, row.count]));
            courses = Array.from(courseById.values()).map((course) => ({
                ...course,
                taskCount: course.tasks.length,
                unitCount: course.units.length,
                vocabCount: vocabCountByCourse.get(course.id) || 0,
                quizCount: course.quizzes.length
            }));
        }

        res.render('dashboard', {
            user: req.session.user,
            isTeacher,
            classes,
            courses,
            totals: {
                classes: classes.length,
                courses: courses.length,
                tasks: courses.reduce((sum, course) => sum + course.taskCount, 0),
                quizzes: courses.reduce((sum, course) => sum + course.quizCount, 0)
            }
        });
    } catch (err) {
        console.error('Error loading dashboard:', err.message);
        res.status(500).send('Unable to load your dashboard.');
    }
});

const teacherRouter = require('./routes/teacher');
app.use(isAuthenticated, teacherRouter);

// Start server
app.listen(PORT, () => {
    console.log(`Server is running at http://localhost:${PORT}`);
});