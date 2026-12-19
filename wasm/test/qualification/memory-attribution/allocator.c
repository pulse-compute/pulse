#define _GNU_SOURCE
#include <node_api.h>
#include <malloc.h>
#include <stdio.h>
#include <stdlib.h>

/* Diagnostic child only. No production binding or package dependency. */
static napi_value info(napi_env env, napi_callback_info ignored) {
  char *text = NULL;
  size_t length = 0;
  FILE *stream = open_memstream(&text, &length);
  if (!stream) { napi_throw_error(env, NULL, "open_memstream failed"); return NULL; }
  int result = malloc_info(0, stream);
  int closed = fclose(stream);
  if (result || closed) { free(text); napi_throw_error(env, NULL, "malloc_info failed"); return NULL; }
  napi_value value;
  napi_status status = napi_create_string_utf8(env, text, length, &value);
  free(text);
  if (status != napi_ok) return NULL;
  return value;
}
static napi_value trim(napi_env env, napi_callback_info ignored) {
  napi_value value;
  napi_create_int32(env, malloc_trim(0), &value);
  return value;
}
NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "info", NAPI_AUTO_LENGTH, info, NULL, &fn);
  napi_set_named_property(env, exports, "info", fn);
  napi_create_function(env, "trim", NAPI_AUTO_LENGTH, trim, NULL, &fn);
  napi_set_named_property(env, exports, "trim", fn);
  return exports;
}
