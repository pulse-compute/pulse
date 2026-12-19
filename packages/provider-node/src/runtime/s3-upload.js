'use strict';
const https = require('node:https');
const { boundedBody } = require('../javascript/incoming-body.js');

function lengthFromHeaders(headers, maximum) {
  let value;
  for (const [name, raw] of headers) {
    switch (name.toLowerCase()) {
      case 'transfer-encoding':
      case 'content-encoding':
        return {reason: 'invalid-length'};
      case 'content-length':
        if (value !== undefined || !/^[0-9]+$/.test(raw)) return {reason: 'invalid-length'};
        value = raw;
    }
  }
  if (value === undefined) return {reason: 'invalid-length'};
  const length = Number(value);
  return length > maximum ? {reason: 'too-large'} : {length};
}

// The origin may respond while input is stalled. Stop the source immediately
// and leave the response readable until its bounded acknowledgement settles.
function send(request, source, length, maximum, signal) {
  const wire = https.request(request.url, {
    method: 'PUT', headers: request.headers, signal, agent: false, maxHeaderSize: 16384
  });
  // A Web Request can already own one large chunk. Borrow it and write bounded
  // slices under backpressure. The raw HTTP adapter supplies 16 KiB chunks.
  const input = boundedBody(source, maximum, signal, undefined, undefined, true);
  const reader = input.stream.getReader();
  return new Promise((resolve, reject) => {
    let received = false, eof = false;
    wire.once('error', error => { input.stop(error); reject(error); });
    wire.once('response', res => {
      received = true;
      input.stop();
      const headers = [];
      try {
        const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
        for (let i = 0; i < res.rawHeaders.length; i += 2) {
          headers.push([res.rawHeaders[i], decoder.decode(Buffer.from(res.rawHeaders[i + 1], 'latin1'))]);
        }
      } catch { headers.push(['content-length', 'invalid']); }
      resolve({status: res.statusCode, headers, body: res, finished: eof && wire.writableFinished,
        close() { res.destroy(); wire.destroy(); }});
    });
    async function pump() {
      wire.flushHeaders();
      let total = 0;
      while (!received) {
        const item = await reader.read();
        if (received) return;
        signal.throwIfAborted();
        if (item.done) {
          if (total === length) { eof = true; wire.end(); return; }
          break;
        }
        total += item.value.length;
        if (total > length) break;
        await new Promise((done, fail) => wire.write(item.value, err => err ? fail(err) : done()));
      }
      if (!received) throw Object.assign(new Error('Incoming length mismatch.'), {code:'PULSE_UPLOAD_LENGTH'});
    }
    pump().catch(error => { input.stop(error); wire.destroy(error); reject(error); })
      .finally(() => reader.releaseLock());
  });
}

module.exports = { lengthFromHeaders, send };
