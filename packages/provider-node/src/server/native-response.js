'use strict';

const { Readable } = require('node:stream');

// Canonical opaque snapshots may carry finite byte chunks instead of a stream.
// Realize them as bytes; passing the snapshot to Response would stringify it.
function nativeResponseBody(body) {
  if (body && Array.isArray(body.chunks)) body = Readable.from(body.chunks, { objectMode: false });
  return body && typeof body.pipe === 'function' ? Readable.toWeb(body) : body;
}

module.exports = { nativeResponseBody };
