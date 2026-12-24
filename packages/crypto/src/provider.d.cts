import type { MacTextSignatureResult, RandomHandleResult, MacTextOptions, MacTextVerificationResult } from './mac-text.js';
export declare function normalizeMacTextOptions(value: unknown): MacTextOptions | null;
export declare function normalizeMacTextResult(value: unknown): MacTextVerificationResult;
import type { TextDigestResult } from './digest.js';
export declare function normalizeTextDigestResult(value: unknown): TextDigestResult;
export declare function normalizeRandomHandle(value: unknown): RandomHandleResult;
export declare function normalizeMacSignature(value: unknown): MacTextSignatureResult;
declare const provider: { normalizeRandomHandle: typeof normalizeRandomHandle; normalizeMacSignature: typeof normalizeMacSignature; normalizeMacTextOptions: typeof normalizeMacTextOptions; normalizeMacTextResult: typeof normalizeMacTextResult; rsaPrivateKeyBytes: typeof rsaPrivateKeyBytes; normalizeTextDigestResult: typeof normalizeTextDigestResult };
export default provider;

export declare function rsaPrivateKeyBytes(components: Readonly<Record<string, unknown>>): Promise<Uint8Array>;
