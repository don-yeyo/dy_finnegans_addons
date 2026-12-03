import cotWorker from '../../server/netlify-cot-worker.js';

export default async (req, context) => cotWorker.handleWebRequest(req, context);
