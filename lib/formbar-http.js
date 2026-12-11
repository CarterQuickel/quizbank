/**
 * Shared Formbar RC HTTP helpers.
 * Client (OAuth) and API (REST/sockets) are separate hosts on Formbar RC.
 */
const crypto = require('crypto');
const axios = require('axios');

const ANONYMOUS_CLIENT_HEADER = 'X-Anonymous-Client-Id';
const ANONYMOUS_CLIENT_ID_RE = /^[a-f0-9]{32}$/;

function stripTrailingSlash(value) {
    return String(value || '').replace(/\/+$/, '');
}

function stripOauthSuffix(value) {
    return stripTrailingSlash(value).replace(/\/oauth$/i, '');
}

/**
 * Formbar web client host used for `/oauth?redirectURL=...`.
 * Prefer FORMBAR_CLIENT_URL; AUTH_URL remains a legacy alias.
 */
function getFormbarClientUrl() {
    const raw =
        process.env.FORMBAR_CLIENT_URL ||
        process.env.AUTH_URL ||
        'https://formbeta.yorktechapps.com';
    return stripOauthSuffix(raw) || 'https://formbeta.yorktechapps.com';
}

/**
 * Formbar API host used for `/api/v1` REST and Socket.IO.
 */
function getFormbarApiUrl() {
    const raw = process.env.FORMBAR_API_URL || '';
    if (raw) return stripTrailingSlash(raw);

    // Legacy single-host installs used AUTH_URL for both OAuth and API.
    const legacy = process.env.AUTH_URL;
    if (legacy) {
        const base = stripOauthSuffix(legacy);
        if (base && !/formbeta\.yorktechapps\.com$/i.test(base)) {
            return base;
        }
    }
    return 'https://formbarapi.yorktechapps.com';
}

/**
 * REST base including `/api/v1` (no trailing slash).
 */
function getFormbarApiBase() {
    const apiUrl = getFormbarApiUrl();
    if (!apiUrl) return null;
    if (/\/api\/v1$/i.test(apiUrl)) return apiUrl;
    if (/\/api$/i.test(apiUrl)) return `${apiUrl}/v1`;
    return `${apiUrl}/api/v1`;
}

function createAnonymousClientId() {
    return crypto.randomBytes(16).toString('hex');
}

function normalizeAnonymousClientId(value) {
    const trimmed = String(value || '').trim();
    return ANONYMOUS_CLIENT_ID_RE.test(trimmed) ? trimmed : null;
}

let anonymousClientId =
    normalizeAnonymousClientId(process.env.FORMBAR_ANONYMOUS_CLIENT_ID) ||
    createAnonymousClientId();

function setAnonymousClientId(value) {
    const normalized = normalizeAnonymousClientId(value);
    anonymousClientId = normalized || createAnonymousClientId();
}

function getAnonymousClientId() {
    return anonymousClientId;
}

function readAnonymousClientIdFromHeaders(headers) {
    if (!headers) return null;
    if (typeof headers.get === 'function') {
        return headers.get(ANONYMOUS_CLIENT_HEADER) || null;
    }
    // axios / plain object headers (case-insensitive lookup)
    const entries = Object.entries(headers);
    for (const [key, value] of entries) {
        if (String(key).toLowerCase() === ANONYMOUS_CLIENT_HEADER.toLowerCase()) {
            return Array.isArray(value) ? value[0] : value;
        }
    }
    return null;
}

function rememberAnonymousClientIdFromHeaders(headers) {
    const raw = readAnonymousClientIdFromHeaders(headers);
    const normalized = normalizeAnonymousClientId(raw);
    if (normalized && normalized !== anonymousClientId) {
        setAnonymousClientId(normalized);
    }
    return normalized;
}

/**
 * Build auth headers for Formbar API calls (server API_KEY or caller-supplied credential).
 */
function buildFormbarAuthHeaders({ apiKey, bearerToken, extra = {} } = {}) {
    const headers = {
        Accept: 'application/json',
        [ANONYMOUS_CLIENT_HEADER]: getAnonymousClientId(),
        ...extra
    };
    if (bearerToken) {
        headers.Authorization = `Bearer ${bearerToken}`;
    }
    if (apiKey) {
        // Set ONLY one casing. Node's fetch Headers treats API/api as the same name and
        // joins duplicates into "key, key", which Formbar then rejects as Invalid API key.
        headers.api = apiKey;
    }
    return headers;
}

/**
 * Native fetch against Formbar `/api/v1` with one 428 anonymous-client retry.
 * @param {string} pathName path under /api/v1 or absolute path starting with /
 * @param {RequestInit & { body?: object }} [options]
 * @param {{ apiKey?: string, bearerToken?: string, fetchImpl?: typeof fetch }} [auth]
 */
async function formbarFetch(pathName, options = {}, auth = {}) {
    const base = getFormbarApiBase();
    if (!base) {
        const err = new Error('Formbar API URL is not configured');
        err.code = 'FORMBAR_UNCONFIGURED';
        throw err;
    }

    const fetchImpl = auth.fetchImpl || globalThis.fetch.bind(globalThis);
    const url = pathName.startsWith('http')
        ? pathName
        : `${base}${pathName.startsWith('/') ? pathName : `/${pathName}`}`;

    let body = options.body;
    const jsonBody =
        body != null && typeof body === 'object' && !(body instanceof Buffer)
            ? JSON.stringify(body)
            : body;

    async function sendOnce(clientId) {
        const headers = buildFormbarAuthHeaders({
            apiKey: auth.apiKey,
            bearerToken: auth.bearerToken,
            extra: {
                ...(jsonBody != null ? { 'Content-Type': 'application/json' } : {}),
                ...(options.headers || {}),
                ...(clientId ? { [ANONYMOUS_CLIENT_HEADER]: clientId } : {})
            }
        });

        const response = await fetchImpl(url, {
            ...options,
            headers,
            body: jsonBody
        });

        let payload = null;
        const text = await response.text();
        if (text) {
            try {
                payload = JSON.parse(text);
            } catch {
                payload = { raw: text };
            }
        }
        return { response, payload };
    }

    let clientId = normalizeAnonymousClientId(anonymousClientId) || createAnonymousClientId();
    setAnonymousClientId(clientId);
    clientId = anonymousClientId;

    let { response, payload } = await sendOnce(clientId);
    const responseClientId = rememberAnonymousClientIdFromHeaders(response.headers);

    if (!response.ok && response.status === 428 && responseClientId) {
        clientId = responseClientId;
        ({ response, payload } = await sendOnce(clientId));
        rememberAnonymousClientIdFromHeaders(response.headers);
    }

    return { ok: response.ok, status: response.status, payload, response };
}

/**
 * Axios request against Formbar `/api/v1` with one 428 anonymous-client retry.
 * @param {import('axios').AxiosRequestConfig} config
 * @param {{ apiKey?: string, bearerToken?: string }} [auth]
 */
async function formbarAxios(config = {}, auth = {}) {
    const base = getFormbarApiBase();
    if (!base) {
        const err = new Error('Formbar API URL is not configured');
        err.code = 'FORMBAR_UNCONFIGURED';
        throw err;
    }

    const url = config.url && String(config.url).startsWith('http')
        ? config.url
        : `${base}${String(config.url || '').startsWith('/') ? config.url : `/${config.url || ''}`}`;

    async function sendOnce(clientId) {
        const headers = buildFormbarAuthHeaders({
            apiKey: auth.apiKey,
            bearerToken: auth.bearerToken,
            extra: {
                'Content-Type': 'application/json',
                ...(config.headers || {}),
                ...(clientId ? { [ANONYMOUS_CLIENT_HEADER]: clientId } : {})
            }
        });
        return axios({
            ...config,
            url,
            headers,
            validateStatus: () => true
        });
    }

    let clientId = normalizeAnonymousClientId(anonymousClientId) || createAnonymousClientId();
    setAnonymousClientId(clientId);
    clientId = anonymousClientId;

    let response = await sendOnce(clientId);
    const responseClientId = rememberAnonymousClientIdFromHeaders(response.headers);

    if (response.status === 428 && responseClientId) {
        clientId = responseClientId;
        response = await sendOnce(clientId);
        rememberAnonymousClientIdFromHeaders(response.headers);
    }

    if (response.status >= 400) {
        const err = new Error(
            (response.data && (response.data.error?.message || response.data.message || response.data.error)) ||
                `Formbar API ${response.status}`
        );
        err.response = response;
        err.status = response.status;
        throw err;
    }

    return response;
}

module.exports = {
    ANONYMOUS_CLIENT_HEADER,
    getFormbarClientUrl,
    getFormbarApiUrl,
    getFormbarApiBase,
    createAnonymousClientId,
    normalizeAnonymousClientId,
    getAnonymousClientId,
    setAnonymousClientId,
    buildFormbarAuthHeaders,
    formbarFetch,
    formbarAxios
};
