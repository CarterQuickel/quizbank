// Imports
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const app = express();
const session = require('express-session');
const { io: ioClient } = require('socket.io-client');
const SQLiteStore = require('connect-sqlite3')(session);
const { get, run } = require('./lib/db');
const { createRateLimiter } = require('./lib/rate-limit');
const config = require('./lib/config');
const {
    getFormbarClientUrl,
    getFormbarApiUrl,
    getAnonymousClientId
} = require('./lib/formbar-http');
const { verifyFormbarOAuthToken, findOrCreateLocalUser } = require('./lib/formbar-auth');

//Constants
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'your_secret_key';
const FORMBAR_CLIENT_URL = getFormbarClientUrl();
const FORMBAR_API_URL = getFormbarApiUrl();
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

const oauthRedirectUrl = `${FORMBAR_CLIENT_URL}/oauth?redirectURL=${encodeURIComponent(LOGIN_REDIRECT_URL)}`;

// Debug: log env on startup
console.log('[DEBUG] Env loaded:', {
    PORT,
    FORMBAR_CLIENT_URL,
    FORMBAR_API_URL,
    THIS_URL,
    LOGIN_REDIRECT_URL,
    SESSION_SECRET_SET: !!SESSION_SECRET,
    API_KEY_SET: !!API_KEY && API_KEY !== 'your_api_key',
    oauthRedirectUrl
});

// Middleware
app.set('view engine', 'ejs');
// Required behind HTTPS reverse proxies so secure session cookies work.
app.set('trust proxy', 1);
app.use(express.static('public'));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use((req, res, next) => {
    res.locals.thisUrl = THIS_URL;
    next();
});

const isProductionHttps =
    String(process.env.NODE_ENV || '').toLowerCase() === 'production' ||
    /^https:\/\//i.test(THIS_URL) ||
    /^https:\/\//i.test(String(process.env.THIS_URL || ''));

app.use(session({
    store: new SQLiteStore({ db: 'sessions.db', dir: './db' }),
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isProductionHttps
    }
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
  const token = req.session && req.session.token ? req.session.token : {};
  const perms = typeof token.permissions === 'number' ? token.permissions : null;
  res.locals.isTeacher = perms != null && perms >= 4; // 4 = Teacher per Formbar docs
  next();
});

// Debug endpoint first - no auth, for testing
app.get('/debug', async (req, res) => {
    let fetchResult = { status: null, ok: null, error: null };
    try {
        const resp = await fetch(oauthRedirectUrl, { redirect: 'manual' });
        fetchResult = { status: resp.status, ok: resp.ok };
    } catch (e) {
        fetchResult.error = e.message;
    }
    res.json({
        env: {
            PORT,
            FORMBAR_CLIENT_URL,
            FORMBAR_API_URL,
            THIS_URL,
            LOGIN_REDIRECT_URL,
            oauthUrl: oauthRedirectUrl
        },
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
    console.log('[DEBUG] GET /login', { hasToken: !!req.query.token, sessionUser: !!req.session?.user, queryKeys: Object.keys(req.query || {}) });

    // Already logged in — do not bounce back through Formbar OAuth.
    if (!req.query.token && req.session?.user && req.session?.userId) {
        return res.redirect('/');
    }

    if (req.query.token) {
        const formbarToken = String(req.query.token);

        try {
            // Formbar RC: verify OAuth token via API Bearer /user/me (do not trust jwt.decode alone).
            const me = await verifyFormbarOAuthToken(formbarToken);
            const displayName = me && (me.displayName || me.username || me.name);
            if (!me || me.id == null || !displayName) {
                // Do NOT redirect back to Formbar OAuth here — that creates an infinite loop
                // when Formbar immediately re-issues a token for an already-logged-in user.
                console.log('[DEBUG] Invalid or unverifiable Formbar token');
                req.session.destroy(() => {});
                return res.status(401).send(
                    'Invalid or expired Formbar login token. Close this tab, open QuizBank again, and retry login.'
                );
            }

            const formbarId = me.id;
            const localUser = await findOrCreateLocalUser(formbarId, displayName);

            req.session.formbarToken = formbarToken;
            req.session.token = me;
            req.session.user = localUser.username || displayName;
            req.session.userId = localUser.id;

            // Keep username in sync with Formbar display name when linked by formbar_id.
            if (localUser.username !== displayName) {
                await run('UPDATE users SET username = ? WHERE id = ?', [displayName, localUser.id]);
                req.session.user = displayName;
            }

            console.log('[DEBUG] User saved, session.userId=', req.session.userId);
            req.session.save((err) => {
                if (err) console.error('[DEBUG] Session save error:', err);
                console.log('[DEBUG] Redirecting to / after login');
                res.redirect('/');
            });
        } catch (err) {
            console.error('[DEBUG] Formbar login error:', err.message);
            return res.status(500).send('Unable to complete Formbar login.');
        }
    } else {
        console.log('[DEBUG] No token, redirecting to OAuth:', oauthRedirectUrl);
        res.redirect(oauthRedirectUrl);
    }
});

app.get('/logout', (req, res) => {
    req.session.destroy();
    res.redirect('/login');
});

// / must be before teacher router so it matches first (original boilerplate behavior)
app.get('/', isAuthenticated, (req, res) => {
    res.render('index', { user: req.session.user });
});

const teacherRouter = require('./routes/teacher');
app.use(isAuthenticated, teacherRouter);

const { cleanupUnusedGenerationPrompts, ensureUploadDir } = require('./lib/prompt-context');
const ONE_HOUR_MS = 60 * 60 * 1000;

function runGenerationPromptCleanup() {
    cleanupUnusedGenerationPrompts()
        .then((result) => {
            if (result && (result.deletedPrompts || result.deletedFiles)) {
                console.log('[prompt-cleanup]', result);
            }
        })
        .catch((err) => console.error('[prompt-cleanup] error:', err));
}

ensureUploadDir();
setTimeout(runGenerationPromptCleanup, 15 * 1000);
setInterval(runGenerationPromptCleanup, ONE_HOUR_MS);

// Optional Formbar API socket (status/logging). Transport connect ≠ valid REST API key.
if (FORMBAR_API_URL && API_KEY && API_KEY !== 'your_api_key' && API_KEY !== 'change-me') {
    const formbarSocket = ioClient(FORMBAR_API_URL, {
        extraHeaders: {
            api: API_KEY,
            'X-Anonymous-Client-Id': getAnonymousClientId()
        },
        reconnectionAttempts: 5
    });

    formbarSocket.on('connect', () => {
        console.log('Connected to Formbar API');
    });

    formbarSocket.on('disconnect', () => {
        console.log('Disconnected from Formbar API');
    });

    formbarSocket.on('connect_error', (err) => {
        console.warn('Formbar API socket connection warning:', err.message);
    });
}

// Start server
app.listen(PORT, () => {
    console.log(`Server is running at http://localhost:${PORT}`);
});
