// TEMPORARY (remove after reading): shows how Hostinger's proxy fills in the visitor address headers,
// so lib/http.js ip() can pick the entry the proxy adds. Shows the caller only their own request.
const { send, handler } = require('../lib/http');
module.exports = handler(async (req, res) => send(res, 200, {
  xff: req.headers['x-forwarded-for'] || null, xri: req.headers['x-real-ip'] || null,
  cf: req.headers['cf-connecting-ip'] || null, via: req.headers.via || null, remote: req.socket?.remoteAddress || null,
}));
