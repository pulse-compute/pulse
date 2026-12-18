'use strict';
// Inject only into the separate probe. Fail if any compiler site moves.
module.exports = function phases(mark) {
  mark('const url = __pulse_fastly_string(unchecked(payload.values[urlIndex]));','',
    ' phaseBegin(url);');
  mark('value.bodyHandle = __pulse_fastly_out_value(bodyOut); return __pulse_fastly_put(value)',
    'phaseEnd(); ');
  mark('value.text = __pulse_fastly_read_body(value.bodyHandle, -1); value.bodyLoaded = 1',
    '', '; phaseBody = stamp()');
  mark('if (__fixture_fill(h, 64, ptr, ptr+120) != 0)', 'phaseInsert = stamp()\n  ');
  mark('if (!written || status != 0) return failure("write", "unknown")', 'phaseClosed = stamp()\n  ');
  mark('recordProbe(responseHandle); ', 'recordPhases(responseHandle); ');
};
