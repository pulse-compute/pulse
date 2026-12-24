'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const packageManifest = require('./package.json');

const JWT_NATIVE_SOURCE_CONTRACT_VERSION = 'pulse.jwt-native-source.v1';
const sourceRelativeFile = 'as/index.as.ts';

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function pulseJwtAssemblyScriptSource(options = {}) {
  const sourceFiles = [sourceRelativeFile];
  if (options.includeSigning === true) sourceFiles.push('as/sign.as.ts');
  if (options.includeFetchedJwks === true) sourceFiles.push('as/fetched-jwks.as.ts');
  const source = sourceFiles.map(file => fs.readFileSync(path.join(__dirname, file), 'utf8')).join('\n');
  return Object.freeze({
    version: JWT_NATIVE_SOURCE_CONTRACT_VERSION,
    id: 'pulse-jwt-as',
    owner: '@pulse-compute/jwt',
    packageVersion: packageManifest.version,
    kind: 'package-source',
    language: 'assemblyscript',
    license: 'Apache-2.0',
    origin: 'package-source',
    sourceIncluded: true,
    sourceFile: sourceRelativeFile,
    sourceFiles: Object.freeze(sourceFiles),
    source,
    sourceBytes: Buffer.byteLength(source),
    sourceSha256: sha256(source),
    imports: Object.freeze([]),
    exports: Object.freeze([
      'pulse_jwt_verify',
      'pulse_jwt_fastly_verify',
      'pulse_jwt_sign',
      ...(options.includeSigning === true ? ['pulse_jwt_fastly_sign'] : [])
    ]),
    semanticOwnership: Object.freeze([
      'compact-jws-parsing',
      'protected-header-policy',
      'exact-signing-input',
      'registered-claims',
      'result-shaping'
    ]),
    providerAuthorities: Object.freeze([
      'request',
      'secret',
      'wall-clock',
      'schema',
      'redaction',
      'error-transport'
    ]),
    cryptoRealization: 'guest-source:pulse-hmac-as',
    automaticFallback: false
  });
}

module.exports = Object.freeze({
  JWT_NATIVE_SOURCE_CONTRACT_VERSION,
  pulseJwtAssemblyScriptSource
});
