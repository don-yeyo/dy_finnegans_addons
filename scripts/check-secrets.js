#!/usr/bin/env node
/**
 * Script de verificación anti-secretos para pre-commit / CI.
 * Inspecciona archivos trackeados y en staging de Git buscando archivos sensibles o secretos reales.
 */
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

const FORBIDDEN_FILE_PATTERNS = [
    /(^|\/)\.env($|\.(?!template$|example$).*)/i,
    /\.pem$/i,
    /\.ppk$/i,
    /\.p12$/i,
    /\.pfx$/i,
    /id_rsa/i,
    /id_ed25519/i
];

const TEXT_EXTENSIONS = new Set([
    '.js', '.cjs', '.mjs', '.jsx', '.ts', '.tsx',
    '.json', '.yml', '.yaml', '.env', '.template',
    '.sql', '.sh', '.md', '.txt', '.toml', '.conf'
]);

// Patrones construidos evitando literales contiguos innecesarios
const PRIVATE_KEY_HEADER = ['-----BEGIN ', '(?:RSA |OPENSSH |EC |PGP )?PRIVATE KEY-----'].join('');
const SECRET_LINE_PATTERNS = [
    {
        name: 'Cabecera de clave privada',
        regex: new RegExp(PRIVATE_KEY_HEADER)
    },
    {
        name: 'Token Bearer literal largo',
        regex: /Bearer\s+[A-Za-z0-9\-_]{24,}\.[A-Za-z0-9\-_]{10,}\.[A-Za-z0-9\-_]{10,}/
    },
    {
        name: 'Variable sensible con valor asignado en .env.template o código',
        regex: /^(?:ARBA_WEB_CLAVE_CIT|ARBA_COT_PASSWORD|FINNEGANS_CLIENT_SECRET|FG_PDF_AUTH_CLIENTSECRET|ALERTA_SMTP_PASSWORD|COT_DB_PASSWORD|INTERNAL_WORKER_SECRET)=(?!\s*$)(?!\s*<)(?!\s*REEMPLAZAR)(?!\s*TU_).{4,}$/m
    },
    {
        name: 'Clave de acceso AWS Access Key ID',
        regex: /\bAKIA[0-9A-Z]{16}\b/
    },
    {
        name: 'Token GitHub clásico / fine-grained',
        regex: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/
    }
];

function getCandidateFiles() {
    const tracked = execSync('git ls-files', { cwd: ROOT_DIR, encoding: 'utf8' })
        .split(/\r?\n/)
        .filter(Boolean);
    const staged = execSync('git diff --cached --name-only --diff-filter=ACMR', { cwd: ROOT_DIR, encoding: 'utf8' })
        .split(/\r?\n/)
        .filter(Boolean);
    return Array.from(new Set([...tracked, ...staged]));
}

function shouldScanText(relPath) {
    if (relPath === 'scripts/check-secrets.js') return false;
    const base = path.basename(relPath);
    if (base.startsWith('.env')) return true;
    const ext = path.extname(relPath).toLowerCase();
    return TEXT_EXTENSIONS.has(ext);
}

function main() {
    let files = [];
    try {
        files = getCandidateFiles();
    } catch (err) {
        console.error('[check-secrets] No se pudo listar archivos Git:', err.message);
        process.exit(1);
    }

    const findings = [];

    for (const relPath of files) {
        const normalized = relPath.replace(/\\/g, '/');

        for (const pat of FORBIDDEN_FILE_PATTERNS) {
            if (pat.test(normalized)) {
                findings.push(`${normalized}: archivo sensible prohibido en repositorio`);
            }
        }

        if (!shouldScanText(normalized)) continue;

        const absPath = path.join(ROOT_DIR, relPath);
        if (!fs.existsSync(absPath)) continue;
        const stat = fs.statSync(absPath);
        if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;

        const content = fs.readFileSync(absPath, 'utf8');
        for (const rule of SECRET_LINE_PATTERNS) {
            if (rule.regex.test(content)) {
                findings.push(`${normalized}: posible secreto detectado (${rule.name})`);
            }
        }
    }

    if (findings.length > 0) {
        console.error('[check-secrets] FALLÓ la verificación de secretos:');
        for (const f of findings) {
            console.error(`  - ${f}`);
        }
        process.exit(1);
    }

    console.log(`[check-secrets] OK (${files.length} archivos verificados sin secretos ni credenciales).`);
}

main();
