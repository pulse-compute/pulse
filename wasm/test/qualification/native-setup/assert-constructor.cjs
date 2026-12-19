'use strict';
const path = require('node:path');
const { compileCanonicalSource } = require('../../../packages/compiler/src/canonical-api-compiler');
const { buildCanonicalNativePlan } = require('../../../packages/compiler/src/canonical-native-plan');
const { compileCanonicalNativePlan } = require('../../../packages/compiler/src/canonical-native-compiler');
const assertConstructorValidation = require('../../runtime/native-constructor-validation.cjs');
(async () => {
  const compiled = compileCanonicalNativePlan(buildCanonicalNativePlan(compileCanonicalSource(
    `export default async function handler(ctx){return ctx.text('isolated')}`, { requireAsync: true, strict: false })),
    { cwd: path.resolve(__dirname, '../../../..'), emitWat: false });
  await assertConstructorValidation(compiled);
})().catch(error => { console.error(error); process.exitCode=1; });
