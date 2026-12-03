import cotWorker from '../netlify-cot-worker.js';

export default async (req, context) => cotWorker.handleWebRequest(req, context);
