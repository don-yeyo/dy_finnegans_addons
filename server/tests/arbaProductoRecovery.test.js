const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ArbaPlaywrightService = require('../services/arbaPlaywrightService');

function makeLocatorMock({ getVal, setVal, onClick, isVisible = true }) {
    return {
        first() { return this; },
        async waitFor({ state } = {}) {
            if (state === 'visible' && typeof isVisible === 'function' && !isVisible()) {
                throw new Error('Element not visible');
            }
        },
        async scrollIntoViewIfNeeded() { },
        async focus() { },
        async boundingBox() { return null; },
        async click() { if (onClick) await onClick(); },
        async fill(v) { if (setVal) setVal(v); },
        async inputValue() { return getVal ? getVal() : ''; },
        async evaluate(fn) {
            return fn({
                dispatchEvent() { },
                blur() { }
            });
        }
    };
}

describe('ArbaPlaywrightService - integridad humanType y recuperación #descProducto/#eliminar', () => {
    it('_getNearbyTypoChar solo devuelve dígitos para entradas numéricas 0-9', () => {
        const svc = new ArbaPlaywrightService();
        for (const digit of '0123456789') {
            for (let i = 0; i < 40; i++) {
                const typo = svc._getNearbyTypoChar(digit);
                assert.match(typo, /^\d$/, `Esperaba un dígito vecino para "${digit}", obtuve "${typo}"`);
            }
        }
    });

    it('humanType con enabled=true sobre valores numéricos no inyecta typos y repara si inputValue difiere', async () => {
        const svc = new ArbaPlaywrightService();
        svc.typoProbability = 1; // forzar 100% de probabilidad de typo si estuviera habilitado
        svc.minDelayMs = 1;
        svc.maxDelayMs = 2;
        svc.actionPauseMs = 1;

        let val = '';
        const typedKeys = [];
        let fillCalledWith = null;

        const mockPage = {
            locator: () => makeLocatorMock({
                getVal: () => '21069', // simulamos que ARBA perdió un dígito
                setVal: (v) => { fillCalledWith = v; val = v; }
            }),
            mouse: { move: async () => { }, click: async () => { } },
            keyboard: {
                press: async (k) => {
                    typedKeys.push(`PRESS:${k}`);
                },
                type: async (ch) => {
                    typedKeys.push(ch);
                    val += ch;
                }
            }
        };

        await svc.humanType(mockPage, '[name="operacionProductoTablaCodigoUnico[0]"]', '210690', true);
        // No debe haber ningún Backspace de typo dentro de la secuencia de dígitos
        const backspaces = typedKeys.filter(k => k === 'PRESS:Backspace');
        assert.equal(backspaces.length, 1); // únicamente el Backspace inicial de limpieza
        assert.equal(fillCalledWith, '210690');
        assert.equal(val, '210690');
    });

    it('_cargarItemProductoEnGrilla espera #descProducto antes de cargar el resto de la fila', async () => {
        const svc = new ArbaPlaywrightService();
        svc.productoDescTimeoutMs = 500;
        svc.productoDescRetries = 2;
        svc.productoRetryDelayMs = 10;

        const callOrder = [];
        const domState = {
            codigo: '',
            unidad: '0',
            cant: '',
            detalle: '',
            unidadPropia: '',
            cantPropia: '',
            desc: ''
        };

        svc.humanType = async (_page, sel, value, _enabled, options = {}) => {
            callOrder.push(`type:${sel}:${value}:${options.allowTypos === false ? 'noTypo' : 'auto'}:${options.forceKeyboard ? 'kbd' : 'fill'}:${options.pressTabAfter ? 'tab' : 'noTab'}`);
            if (sel.includes('CodigoUnico')) {
                domState.codigo = String(value);
                domState.desc = 'PASTAS FRESCAS';
            } else if (sel.includes('CantidadPropia')) {
                domState.cantPropia = String(value);
            } else if (sel.includes('Cantidad')) {
                domState.cant = String(value);
            } else if (sel.includes('Detalle')) {
                domState.detalle = String(value);
            } else if (sel.includes('UnidadMedidaPropia')) {
                domState.unidadPropia = String(value);
            }
        };
        svc._selectUnidadMedidaItem = async (_page, _idx, val) => {
            callOrder.push(`select:${val}`);
            domState.unidad = String(val);
        };

        const mockPage = {
            waitForFunction: async () => {
                callOrder.push('waitDesc');
                assert.equal(domState.codigo, '190220');
            },
            evaluate: async (fn, args) => {
                if (args && args.dSel && !args.cSel) {
                    return { desc: domState.desc, errMsg: '' };
                }
                if (args && args.cSel) {
                    return {
                        codigo: domState.codigo,
                        unidad: domState.unidad,
                        cant: domState.cant,
                        cantPropia: domState.cantPropia,
                        desc: domState.desc
                    };
                }
                return null;
            },
            locator: () => makeLocatorMock({ getVal: () => '', setVal: () => { } })
        };

        const res = await svc._cargarItemProductoEnGrilla(mockPage, {
            idx: 0,
            item: {
                codigoArba: '190220',
                cantidadTexto: '228',
                descripcion: 'PASTAS FRESCAS',
                unidadMedida: '3'
            },
            useHumanSim: false
        });

        assert.equal(res.intentos, 1);
        assert.equal(callOrder[0], 'type:[name="operacionProductoTablaCodigoUnico[0]"]:190220:noTypo:kbd:tab');
        assert.equal(callOrder[1], 'waitDesc');
        assert.equal(callOrder[2], 'select:3');
    });

    it('humanType con enabled=false y forceKeyboard=true+pressTabAfter usa teclado real y Tab', async () => {
        const svc = new ArbaPlaywrightService();
        let val = '';
        let clicked = false;
        const events = [];

        const mockPage = {
            locator: () => makeLocatorMock({
                getVal: () => val,
                setVal: (v) => { val = v; events.push(`fill:${v}`); },
                onClick: () => { clicked = true; events.push('click'); }
            }),
            mouse: { move: async () => { }, click: async () => { } },
            keyboard: {
                press: async (k) => { events.push(`press:${k}`); },
                type: async (txt) => { val = txt; events.push(`type:${txt}`); }
            }
        };

        await svc.humanType(mockPage, '[name="operacionProductoTablaCodigoUnico[0]"]', '210690', false, {
            allowTypos: false,
            forceKeyboard: true,
            verify: true,
            pressTabAfter: true,
            blurAfter: true
        });

        assert.equal(clicked, true);
        assert.equal(val, '210690');
        assert.ok(events.includes('type:210690'));
        assert.ok(events.includes('press:Tab'));
        assert.equal(events.includes('fill:210690'), false);
    });

    it('_cargarItemProductoEnGrilla recupera fila [1] con #eliminar1 visible que oculta fila -> botonAgregar', async () => {
        const svc = new ArbaPlaywrightService();
        svc.productoDescTimeoutMs = 200;
        svc.productoDescRetries = 2;
        svc.productoRetryDelayMs = 10;

        let attempt = 0;
        let rowVisible = true;
        let clickedEliminar = false;
        let clickedAgregar = false;

        const domState = { codigo: '', unidad: '0', cant: '', cantPropia: '', desc: '' };
        svc.humanType = async (_page, sel, value) => {
            if (sel.includes('CodigoUnico')) {
                attempt++;
                domState.codigo = String(value);
                domState.desc = attempt === 1 ? '' : 'TAPAS Y PASCUALINAS';
            } else if (sel.includes('CantidadPropia')) {
                domState.cantPropia = String(value);
            } else if (sel.includes('Cantidad')) {
                domState.cant = String(value);
            }
        };
        svc._selectUnidadMedidaItem = async (_page, _idx, val) => { domState.unidad = String(val); };
        svc.humanMoveAndClick = async (_page, sel) => {
            if (sel === svc.selectors.botonAgregarItem) {
                clickedAgregar = true;
                rowVisible = true;
            }
        };

        const mockPage = {
            waitForFunction: async () => {
                if (!domState.desc) throw new Error('timeout');
            },
            evaluate: async (_fn, args) => {
                if (typeof args === 'string' && args.startsWith('#eliminar')) {
                    return true; // #eliminar1 visible
                }
                if (typeof args === 'string' && args.includes('CodigoUnico')) {
                    return rowVisible; // tras eliminar1 quedó oculta -> false
                }
                if (args && args.dSel && !args.cSel) {
                    return { desc: domState.desc, errMsg: '' };
                }
                if (args && args.cSel) {
                    return { ...domState };
                }
                return null;
            },
            locator: (sel) => makeLocatorMock({
                isVisible: () => (sel.includes('CodigoUnico') ? rowVisible : true),
                onClick: async () => {
                    if (sel === '#eliminar1') {
                        clickedEliminar = true;
                        rowVisible = false;
                    }
                }
            })
        };

        const res = await svc._cargarItemProductoEnGrilla(mockPage, {
            idx: 1,
            item: { codigoArba: '210690', cantidadTexto: '100', descripcion: 'TAPAS Y PASCUALINAS', unidadMedida: '3' },
            useHumanSim: false
        });

        assert.equal(clickedEliminar, true);
        assert.equal(clickedAgregar, true);
        assert.equal(res.intentos, 2);
        assert.equal(res.desc, 'TAPAS Y PASCUALINAS');
    });

    it('_cargarItemProductoEnGrilla recupera fila [0] con #eliminar0 oculto limpiando código in-place', async () => {
        const svc = new ArbaPlaywrightService();
        svc.productoDescTimeoutMs = 200;
        svc.productoDescRetries = 2;
        svc.productoRetryDelayMs = 10;

        let attempt = 0;
        let clearedInPlace = false;
        let clickedAgregar = false;

        const domState = { codigo: '', unidad: '0', cant: '', cantPropia: '', desc: '' };
        svc.humanType = async (_page, sel, value) => {
            if (sel.includes('CodigoUnico')) {
                attempt++;
                domState.codigo = String(value);
                domState.desc = attempt === 1 ? '' : 'PASTAS FRESCAS';
            } else if (sel.includes('CantidadPropia')) {
                domState.cantPropia = String(value);
            } else if (sel.includes('Cantidad')) {
                domState.cant = String(value);
            }
        };
        svc._selectUnidadMedidaItem = async (_page, _idx, val) => { domState.unidad = String(val); };
        svc.humanMoveAndClick = async (_page, sel) => {
            if (sel === svc.selectors.botonAgregarItem) clickedAgregar = true;
        };

        const mockPage = {
            waitForFunction: async () => {
                if (!domState.desc) throw new Error('timeout');
            },
            evaluate: async (_fn, args) => {
                if (typeof args === 'string' && args.startsWith('#eliminar')) {
                    return false; // #eliminar0 no visible
                }
                if (args && args.dSel && !args.cSel) {
                    return { desc: domState.desc, errMsg: '' };
                }
                if (args && args.cSel) {
                    return { ...domState };
                }
                return null;
            },
            locator: (sel) => makeLocatorMock({
                setVal: (v) => {
                    if (sel.includes('CodigoUnico') && v === '') {
                        clearedInPlace = true;
                        domState.codigo = '';
                    }
                }
            })
        };

        const res = await svc._cargarItemProductoEnGrilla(mockPage, {
            idx: 0,
            item: { codigoArba: '190220', cantidadTexto: '50', descripcion: 'PASTAS FRESCAS', unidadMedida: '3' },
            useHumanSim: false
        });

        assert.equal(clearedInPlace, true);
        assert.equal(clickedAgregar, false);
        assert.equal(res.intentos, 2);
        assert.equal(res.desc, 'PASTAS FRESCAS');
    });
});
