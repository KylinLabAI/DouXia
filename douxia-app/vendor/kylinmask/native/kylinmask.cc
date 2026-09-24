// KylinMask Node.js native addon (N-API / node-addon-api).
// Bridges the stable C-ABI core (kylinmask.h, contract v2) into JS objects.
// Build via `npm run build`. The core binary is NOT vendored here: it is pulled
// from KylinArtifacts via `kyart install` (scripts/pull-kylinmask.py) and linked
// into vendor/kylinmask-core; binding.gyp consumes it through KYLINMASK_DIR.
//
// Adapted to the v0.1.0-rc1 C-ABI: every fallible call takes an explicit
// (data, len) span plus a nullable int32_t* err out-parameter, and reports
// failure via kylinmask_last_error().

#include <napi.h>

#include <string>
#include <vector>

#include "kylinmask.h"

// Thin error helper: surface the last library message as a JS Error.
static Napi::Error LastError(const Napi::Env &env, const char *what) {
  std::string msg = what;
  const char *le = kylinmask_last_error();
  if (le && le[0]) {
    msg += ": ";
    msg += le;
  }
  return Napi::Error::New(env, msg);
}

class StreamWrap : public Napi::ObjectWrap<StreamWrap> {
 public:
  static Napi::FunctionReference constructor;
  static Napi::FunctionReference ctor;
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(
        env, "Stream",
        {InstanceMethod("push", &StreamWrap::Push),
         InstanceMethod("finish", &StreamWrap::Finish)});
    constructor = Napi::Persistent(func);
    constructor.SuppressDestruct();
    ctor = Napi::Persistent(func);
    exports.Set("Stream", func);
    return exports;
  }

  StreamWrap(const Napi::CallbackInfo &info) : Napi::ObjectWrap<StreamWrap>(info) {
    Napi::Env env = info.Env();
    auto ext = info[0].As<Napi::External<KylinMaskEngine>>();
    int32_t err = 0;
    stream_ = kylinmask_stream_create(ext.Data(), &err);
    if (!stream_) {
      LastError(env, "KylinMask: failed to create stream").ThrowAsJavaScriptException();
    }
  }

  ~StreamWrap() {
    if (stream_) kylinmask_stream_destroy(stream_);
  }

 private:
  KylinMaskStream *stream_ = nullptr;

  Napi::Value Push(const Napi::CallbackInfo &info) {
    std::string chunk = info[0].As<Napi::String>().Utf8Value();
    char *out = kylinmask_stream_push(stream_, chunk.c_str(), chunk.size());
    if (!out) {
      LastError(info.Env(), "KylinMask: stream push failed").ThrowAsJavaScriptException();
      return info.Env().Undefined();
    }
    Napi::String r = Napi::String::New(info.Env(), out);
    kylinmask_free_string(out);
    return r;
  }

  Napi::Value Finish(const Napi::CallbackInfo &info) {
    char *out = kylinmask_stream_finish(stream_);
    if (!out) {
      LastError(info.Env(), "KylinMask: stream finish failed").ThrowAsJavaScriptException();
      return info.Env().Undefined();
    }
    Napi::String r = Napi::String::New(info.Env(), out);
    kylinmask_free_string(out);
    return r;
  }
};

Napi::FunctionReference StreamWrap::constructor;
Napi::FunctionReference StreamWrap::ctor;

class EngineWrap : public Napi::ObjectWrap<EngineWrap> {
 public:
  static Napi::FunctionReference constructor;
  static Napi::FunctionReference ctor;
  static Napi::Object Init(Napi::Env env, Napi::Object exports) {
    Napi::Function func = DefineClass(
        env, "Engine",
        {InstanceMethod("mask", &EngineWrap::Mask),
         InstanceMethod("maskJson", &EngineWrap::MaskJson),
         InstanceMethod("maskBatch", &EngineWrap::MaskBatch),
         InstanceMethod("stream", &EngineWrap::Stream),
         InstanceMethod("stats", &EngineWrap::Stats)});
    constructor = Napi::Persistent(func);
    constructor.SuppressDestruct();
    exports.Set("Engine", func);
    return exports;
  }

  EngineWrap(const Napi::CallbackInfo &info) : Napi::ObjectWrap<EngineWrap>(info) {
    Napi::Env env = info.Env();
    int32_t err = 0;
    if (info.Length() > 0 && info[0].IsString()) {
      std::string json = info[0].As<Napi::String>().Utf8Value();
      engine_ = kylinmask_create(json.c_str(), json.size(), &err);
    } else {
      engine_ = kylinmask_create(nullptr, 0, &err);
    }
    if (!engine_) {
      LastError(env, "KylinMask: invalid config").ThrowAsJavaScriptException();
    }
  }

  ~EngineWrap() {
    if (engine_) kylinmask_destroy(engine_);
  }

  KylinMaskEngine *engine() const { return engine_; }

 private:
  KylinMaskEngine *engine_ = nullptr;

  Napi::Value Mask(const Napi::CallbackInfo &info) {
    std::string t = info[0].As<Napi::String>().Utf8Value();
    int32_t err = 0;
    char *out = kylinmask_mask_text(engine_, t.c_str(), t.size(), &err);
    if (!out) {
      LastError(info.Env(), "KylinMask: mask failed").ThrowAsJavaScriptException();
      return info.Env().Undefined();
    }
    Napi::String r = Napi::String::New(info.Env(), out);
    kylinmask_free_string(out);
    return r;
  }

  Napi::Value MaskJson(const Napi::CallbackInfo &info) {
    std::string t = info[0].As<Napi::String>().Utf8Value();
    int32_t err = 0;
    char *out = kylinmask_mask_json(engine_, t.c_str(), t.size(), &err);
    // Documented contract: return undefined on error / no structured config.
    // The logger relies on this to fall back to fail-closed masking.
    if (!out) return info.Env().Undefined();
    Napi::String r = Napi::String::New(info.Env(), out);
    kylinmask_free_string(out);
    return r;
  }

  Napi::Value MaskBatch(const Napi::CallbackInfo &info) {
    Napi::Array arr = info[0].As<Napi::Array>();
    uint32_t n = arr.Length();
    std::vector<const char *> ptrs(n);
    std::vector<std::string> owned(n);
    for (uint32_t i = 0; i < n; ++i) {
      owned[i] = arr.Get(i).As<Napi::String>().Utf8Value();
      ptrs[i] = owned[i].c_str();
    }
    int32_t err = 0;
    // lens == nullptr => each element is treated as a NUL-terminated C string.
    KylinMaskStringArray res =
        kylinmask_mask_batch(engine_, ptrs.data(), nullptr, n, &err);
    if (err != 0) {
      LastError(info.Env(), "KylinMask: maskBatch failed").ThrowAsJavaScriptException();
      return info.Env().Undefined();
    }
    Napi::Array out = Napi::Array::New(info.Env(), res.len);
    for (size_t i = 0; i < res.len; ++i) {
      out.Set(i, res.data[i] ? Napi::String::New(info.Env(), res.data[i])
                             : info.Env().Null());
    }
    kylinmask_free_string_array(&res);
    return out;
  }

  Napi::Value Stream(const Napi::CallbackInfo &info) {
    return StreamWrap::ctor.New(
        {Napi::External<KylinMaskEngine>::New(info.Env(), engine_)});
  }

  Napi::Value Stats(const Napi::CallbackInfo &info) {
    KylinMaskStats s = kylinmask_stats(engine_);
    Napi::Object out = Napi::Object::New(info.Env());
    out.Set("total", Napi::Number::New(info.Env(), static_cast<double>(s.total)));
    Napi::Object rules = Napi::Object::New(info.Env());
    for (size_t i = 0; i < s.rule_count; ++i) {
      std::string name = s.names[i] ? s.names[i] : "";
      rules.Set(name, Napi::Number::New(info.Env(), static_cast<double>(s.counts[i])));
    }
    out.Set("rules", rules);
    kylinmask_free_stats(&s);
    return out;
  }
};

Napi::FunctionReference EngineWrap::constructor;
Napi::FunctionReference EngineWrap::ctor;

Napi::Object InitAll(Napi::Env env, Napi::Object exports) {
  EngineWrap::Init(env, exports);
  StreamWrap::Init(env, exports);
  exports.Set("version", Napi::Function::New(env, [](const Napi::CallbackInfo &info) {
                return Napi::String::New(info.Env(), kylinmask_version());
              }));
  // Wire Stream ctor into Engine ctor.
  exports.Set("__streamCtor", StreamWrap::constructor.Value());
  return exports;
}

NODE_API_MODULE(kylinmask, InitAll)
