const serverless = require('serverless-http');
const { connectLambda } = require('@netlify/blobs');
const app = require('./index');

const serverlessHandler = serverless(app);

module.exports.handler = async (event, context) => {
    try {
        connectLambda(event);
    } catch (_) {
        // Permite invocaciones locales de prueba sin contexto completo de Netlify Lambda
    }

    if (event && typeof event.path === 'string' && event.path.startsWith('/.netlify/functions/netlify-handler')) {
        const suffix = event.path.slice('/.netlify/functions/netlify-handler'.length);
        event.path = suffix.startsWith('/api') ? suffix : `/api${suffix}`;
    }

    return serverlessHandler(event, context);
};
