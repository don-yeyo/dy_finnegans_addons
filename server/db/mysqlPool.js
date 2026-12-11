const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');

let sharedPool = null;

/**
 * Lee la configuración de conexión MySQL desde variables de entorno.
 */
function getMysqlConfig() {
    const host = String(process.env.COT_DB_HOST || '').trim();
    const port = parseInt(process.env.COT_DB_PORT, 10) || 3306;
    const database = String(process.env.COT_DB_NAME || 'dy_cot_automation').trim();
    const user = String(process.env.COT_DB_USER || '').trim();
    const password = String(process.env.COT_DB_PASSWORD || '');
    const connectionLimit = Math.max(2, parseInt(process.env.COT_DB_CONNECTION_LIMIT, 10) || 10);
    const connectTimeout = Math.max(1000, parseInt(process.env.COT_DB_CONNECT_TIMEOUT_MS, 10) || 10000);

    return {
        host,
        port,
        database,
        user,
        password,
        waitForConnections: true,
        connectionLimit,
        queueLimit: 0,
        connectTimeout,
        timezone: 'Z',
        charset: 'utf8mb4',
        multipleStatements: false
    };
}

/**
 * Devuelve o inicializa el pool singleton de MySQL para la automatización COT.
 */
function getPool() {
    if (sharedPool) return sharedPool;
    const cfg = getMysqlConfig();
    if (!cfg.host || !cfg.user || !cfg.database) {
        throw new Error('Configuración MySQL incompleta: verifique COT_DB_HOST, COT_DB_USER y COT_DB_NAME.');
    }
    sharedPool = mysql.createPool(cfg);
    return sharedPool;
}

/**
 * Ejecuta de forma idempotente las sentencias DDL de server/db/schema.sql.
 */
async function initSchema(poolOverride = null) {
    const pool = poolOverride || getPool();
    const schemaPath = path.join(__dirname, 'schema.sql');
    const rawSql = fs.readFileSync(schemaPath, 'utf8');
    const statements = rawSql
        .split(/;\s*(?:\r?\n|$)/)
        .map(s => s.replace(/^\s*--.*$/gm, '').trim())
        .filter(Boolean);

    for (const stmt of statements) {
        await pool.query(stmt);
    }
}

/**
 * Verifica conectividad real ejecutando SELECT 1 sobre MySQL.
 */
async function healthCheck(poolOverride = null) {
    const pool = poolOverride || getPool();
    await pool.query('SELECT 1 AS ok');
    return true;
}

/**
 * Cierra ordenadamente el pool de conexiones MySQL.
 */
async function closePool() {
    if (!sharedPool) return;
    const toClose = sharedPool;
    sharedPool = null;
    await toClose.end();
}

module.exports = {
    getMysqlConfig,
    getPool,
    initSchema,
    healthCheck,
    closePool
};
