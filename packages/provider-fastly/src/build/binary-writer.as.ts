function __pulse_fastly_write_binary(handle: i32, data: Uint8Array): i32 {
  const written = new StaticArray<i32>(1); let offset = 0;
  while (offset < data.length) {
    if (fastly_http_body_write(handle, data.dataStart + offset, data.length - offset, 0, changetype<usize>(written)) != 0 || written[0] <= 0 || written[0] > data.length - offset) return 1;
    offset += written[0];
  }
  return 0;
}
