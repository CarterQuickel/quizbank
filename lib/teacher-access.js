function getFormbarId(token) {
    if (!token) return null;
    return token.id != null ? token.id : token.sub;
}

function getConfiguredTeacherIds() {
    return String(process.env.TEACHER_FORMBAR_IDS || '')
        .split(',')
        .map((value) => value.trim())
        .filter(Boolean);
}

function isTeacherToken(token) {
    if (!token) return false;

    const permissions = typeof token.permissions === 'number'
        ? token.permissions
        : Number(token.permissions);
    if (Number.isFinite(permissions) && permissions >= 4) return true;

    const formbarId = getFormbarId(token);
    if (formbarId == null) return false;

    return getConfiguredTeacherIds().includes(String(formbarId));
}

module.exports = { getFormbarId, isTeacherToken };
