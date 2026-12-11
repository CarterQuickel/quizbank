const { get, run } = require('./db');
const { getFormbarApiBase, formbarFetch } = require('./formbar-http');

function getApiKey(req) {
    const apiHeader = req.headers && (req.headers.api || req.headers['x-api-key']);
    if (apiHeader) return String(apiHeader).trim();

    const authorization = req.headers && req.headers.authorization;
    if (typeof authorization === 'string' && /^Bearer\s+/i.test(authorization)) {
        return authorization.replace(/^Bearer\s+/i, '').trim();
    }

    return req.query && req.query.api_key ? String(req.query.api_key).trim() : '';
}

function hasBearerHeader(req) {
    const authorization = req.headers && req.headers.authorization;
    return typeof authorization === 'string' && /^Bearer\s+/i.test(authorization);
}

function unwrapFormbarUser(payload) {
    if (!payload || typeof payload !== 'object') return null;
    return (
        payload.user ||
        (payload.data && payload.data.user) ||
        payload.data ||
        payload
    );
}

/**
 * Validate a Formbar credential against RC `/api/v1/user/me` (with `/me` fallback).
 * OAuth JWTs must use Bearer only — never send them as the `api` header.
 */
async function fetchFormbarMe(credential, preferBearer) {
    const base = getFormbarApiBase();
    if (!base || !credential) return null;

    const auth = preferBearer
        ? { bearerToken: credential }
        : { apiKey: credential };

    const paths = ['/user/me', '/me'];
    for (const pathName of paths) {
        try {
            const result = await formbarFetch(pathName, { method: 'GET' }, auth);
            if (result.status === 404) continue;
            if (!result.ok) {
                console.warn(
                    '[FormbarAuth] /user/me failed:',
                    result.status,
                    result.payload?.error?.message || result.payload?.message || result.payload?.error || ''
                );
                return null;
            }
            return result.payload;
        } catch (err) {
            if (err.status === 404) continue;
            throw err;
        }
    }
    return null;
}

async function findOrCreateLocalUser(formbarId, displayName) {
    let localUser = await get('SELECT id, username, formbar_id FROM users WHERE formbar_id = ?', [formbarId]);
    if (localUser) return localUser;

    const candidateName = displayName ? String(displayName).trim() : `formbar_${formbarId}`;
    const byUsername = await get('SELECT id, username, formbar_id FROM users WHERE username = ?', [candidateName]);
    if (byUsername && byUsername.formbar_id == null) {
        await run('UPDATE users SET formbar_id = ? WHERE id = ?', [formbarId, byUsername.id]);
        return { ...byUsername, formbar_id: formbarId };
    }

    const uniqueName = byUsername ? `${candidateName}_${formbarId}` : candidateName;
    await run('INSERT INTO users (username, formbar_id) VALUES (?, ?)', [uniqueName, formbarId]);
    return await get('SELECT id, username, formbar_id FROM users WHERE formbar_id = ?', [formbarId]);
}

async function authenticateFormbarApiKey(apiKey, options = {}) {
    if (!getFormbarApiBase() || !apiKey) return null;

    const payload = await fetchFormbarMe(apiKey, !!options.preferBearer);
    if (!payload) return null;

    const user = unwrapFormbarUser(payload);
    const formbarId = user && (user.id ?? user.userId ?? user._id);
    if (formbarId == null) return null;
    const permissions = user && user.permissions != null
        ? user.permissions
        : (payload && payload.permissions != null ? payload.permissions : null);
    const displayName = user && (user.displayName || user.username || user.name);

    const localUser = await findOrCreateLocalUser(formbarId, displayName);
    return localUser ? { ...localUser, formbarId, permissions } : null;
}

/**
 * Verify an OAuth redirect token via Formbar API (Bearer) and return the user payload.
 * Matches Formbar RC Passport docs: Authorization Bearer only, no api header.
 */
async function verifyFormbarOAuthToken(token) {
    if (!token) return null;
    const base = getFormbarApiBase();
    if (!base) return null;

    // Use a plain fetch for login (same as Formbar docs / Art of the Blade).
    // Avoid attaching API-key or anonymous-client machinery that can break Bearer auth.
    const response = await fetch(`${base}/user/me`, {
        headers: {
            Authorization: `Bearer ${String(token)}`,
            Accept: 'application/json'
        }
    });
    if (!response.ok) {
        console.warn('[FormbarAuth] OAuth Bearer /user/me failed:', response.status);
        return null;
    }

    let payload = null;
    try {
        payload = await response.json();
    } catch {
        return null;
    }
    if (!payload || payload.success === false) return null;
    const user = unwrapFormbarUser(payload);
    if (!user || user.id == null) return null;
    return user;
}

async function apiAuthentication(req, res, next) {
    const apiKey = getApiKey(req);
    if (!apiKey) return next();

    try {
        const user = await authenticateFormbarApiKey(apiKey, { preferBearer: hasBearerHeader(req) });
        if (!user) return res.status(401).json({ error: 'Invalid Formbar API key' });
        req.apiUser = user;
        req.apiKey = apiKey;
        next();
    } catch (err) {
        console.error('Error authenticating Formbar API key:', err.message);
        res.status(502).json({ error: 'Unable to authenticate with Formbar' });
    }
}

function getAuthenticatedUserId(req) {
    return (req.apiUser && req.apiUser.id) || (req.session && req.session.userId) || null;
}

module.exports = {
    apiAuthentication,
    getAuthenticatedUserId,
    getApiKey,
    findOrCreateLocalUser,
    authenticateFormbarApiKey,
    verifyFormbarOAuthToken,
    fetchFormbarMe
};
