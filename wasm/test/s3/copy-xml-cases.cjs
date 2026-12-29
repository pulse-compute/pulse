'use strict';

module.exports = function copyXmlCases(copy, unknown) {
  const copied = {status:'copied'};
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const bytes = Buffer.from(copy.body);
  // Supply exact transport bytes so a second BOM cannot disappear in the fixture.
  const rows = [1, 2, 3].map(count => ({
    ...copy, body:Buffer.concat([...Array(count).fill(bom), bytes]),
    expected:count === 1 ? copied : unknown
  }));
  const close = '</CopyObjectResult>';
  const padding = ' '.repeat(16384 - bytes.length);
  rows.push(
    {...copy, body:copy.body.replace('new', 'n<!--split-->&#101;w'), expected:copied},
    {...copy, body:copy.body.replace(close, padding + close), expected:copied},
    {...copy, body:copy.body.replace(close, padding.slice(1) + 'x' + close), expected:unknown},
    {...copy, body:copy.body.replace(close, padding + ' ' + close), expected:unknown}
  );
  return rows;
};
