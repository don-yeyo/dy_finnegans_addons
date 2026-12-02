/**
 * Devuelve la versión actual del backend.
 * GET /api/system/version
 */
const getVersion = (req, res) => {
    const pkg = require('../package.json');
    const clientVersion = req.query.v;

    const response = {
        serverVersion: pkg.version,
        needsUpdate: clientVersion ? pkg.version !== clientVersion : false
    };

    res.json(response);
};

/**
 * Devuelve la identidad y permisos calculados en el servidor a partir del JWT verificado.
 * GET /api/system/me
 */
const getMe = (req, res) => {
    if (!req.user) {
        return res.status(401).json({ authenticated: false, error: 'Sesión no autenticada.' });
    }

    res.json({
        authenticated: true,
        user: {
            email: req.user.email,
            name: req.user.name,
            provider: req.user.provider,
            permissions: req.user.permissions
        }
    });
};

module.exports = {
    getVersion,
    getMe
};
