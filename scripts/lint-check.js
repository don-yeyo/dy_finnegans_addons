#!/usr/bin/env node
/**
 * Verifica sintaxis JS (node --check) sobre todos los archivos .js/.cjs en server/ y scripts/,
 * validando como ESM los entrypoints v2 de server/functions/ y ejecutando eslint en client/ si existe.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync, execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

function collectJsFiles(dir) {
    const results = [];
    if (!fs.existsSync(dir)) return results;

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist' || entry.name === 'scratch') {
            continue;
        }
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            results.push(...collectJsFiles(full));
        } else if (entry.isFile() && /\.(?:js|cjs)$/i.test(entry.name)) {
            results.push(full);
        }
    }
    return results;
}

function main() {
    const targets = [
        ...collectJsFiles(path.join(ROOT_DIR, 'server')),
        ...collectJsFiles(path.join(ROOT_DIR, 'scripts'))
    ];

    let checked = 0;
    for (const file of targets) {
        const rel = path.relative(ROOT_DIR, file).replace(/\\/g, '/');
        if (rel.startsWith('server/functions/')) {
            const source = fs.readFileSync(file, 'utf8');
            execFileSync(process.execPath, ['--input-type=module', '--check'], {
                input: source,
                stdio: ['pipe', 'inherit', 'inherit']
            });
        } else {
            execFileSync(process.execPath, ['--check', file], { stdio: 'inherit' });
        }
        checked++;
    }
    console.log(`[lint-check] Sintaxis Node OK (${checked} archivos verificados).`);

    const clientDir = path.join(ROOT_DIR, 'client');
    const hasEslintConfig = ['eslint.config.js', 'eslint.config.mjs', 'eslint.config.cjs']
        .some(f => fs.existsSync(path.join(clientDir, f)));
    const hasEslintBin = fs.existsSync(path.join(clientDir, 'node_modules', '.bin', 'eslint')) ||
        fs.existsSync(path.join(clientDir, 'node_modules', '.bin', 'eslint.cmd'));

    if (hasEslintConfig && hasEslintBin) {
        console.log('[lint-check] Ejecutando eslint en client/...');
        execSync('npm run lint --prefix client', { cwd: ROOT_DIR, stdio: 'inherit' });
    } else {
        console.log('[lint-check] eslint en client/ omitido (sin eslint.config.*); se validará compilación con Vite build.');
    }
}

main();
