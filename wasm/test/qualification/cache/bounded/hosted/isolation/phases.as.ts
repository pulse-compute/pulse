// Nanoseconds from the same guest entry as the lookup trace.
// All fixture calls are serial. A missing end remains -1 on expiry.
let phaseInitial: i64 = -1, phaseAuthorized: i64 = -1
let phaseValue: i64 = -1, phaseHeaders: i64 = -1, phaseBody: i64 = -1
let phaseVerify: i64 = -1, phaseVerified: i64 = -1
let phaseInsert: i64 = -1, phaseClosed: i64 = -1
let phase: i32 = 0
function phaseBegin(url: string): void {
  if (url.endsWith("/current")) { phase = 1; phaseInitial = stamp() }
  else if (url.endsWith("/value")) { phase = 2; phaseValue = stamp() }
  else if (url.endsWith("/verify")) { phase = 3; phaseVerify = stamp() }
}
function phaseEnd(): void {
  if (phase == 1) phaseAuthorized = stamp()
  if (phase == 2) phaseHeaders = stamp()
  if (phase == 3) phaseVerified = stamp()
  phase = 0
}
function recordPhases(h: i32): void {
  const data = phaseInitial.toString()+","+phaseAuthorized.toString()+","+phaseValue.toString()+","+
    phaseHeaders.toString()+","+phaseBody.toString()+","+phaseVerify.toString()+","+
    phaseVerified.toString()+","+phaseInsert.toString()+","+phaseClosed.toString()
  const name = String.UTF8.encode("x-b05-stages"), value = String.UTF8.encode(data)
  fastly_http_resp_header_append(h,changetype<usize>(name),name.byteLength,changetype<usize>(value),value.byteLength)
}
