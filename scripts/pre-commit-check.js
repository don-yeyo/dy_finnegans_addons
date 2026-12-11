#!/usr/bin/env node
/**
 * Gate de validación pre-commit:
 * Ejecuta lint -> pruebas (unitarias, integración y cancelación) -> build cliente -> chequeo anti-secretos.
 */
const path = require('path');
const { execSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');

function runStep(label, cmd) {
    console.log(`\n[precommit] === ${label} ===`);
    execSync(cmd, { cwd: ROOT_DIR, stdio: 'inherit' });
}

function main() {
    try {
        runStep('1/4 Verificación de sintaxis y lint', 'node scripts/lint-check.js');
        runStep('2/4 Suite completa de pruebas (unitarias, API, worker y cancelación)', 'npm test');
        runStep('3/4 Build de producción del cliente (Vite)', 'npm run build --prefix client');
        runStep('4/4 Verificación anti-secretos y archivos sensibles', 'node scripts/check-secrets.js');
        console.log('\n[precommit] OK: todas las validaciones pasaron.');
    } catch (err) {
        console.error(`\n[precommit] FALLÓ la validación pre-commit (${err.message}). No realizar commit.`);
        process.exit(1);
    }
}

main();
