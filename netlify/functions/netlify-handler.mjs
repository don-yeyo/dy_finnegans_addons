import netlifyHandler from '../../server/netlify-handler.js';

export default async (req, context) => netlifyHandler.handleWebRequest(req, context);
