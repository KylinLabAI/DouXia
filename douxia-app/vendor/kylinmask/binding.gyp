{
  "targets": [
    {
      "target_name": "kylinmask",
      "sources": ["native/kylinmask.cc"],
      "include_dirs": [
        "<!@(node -p \"require('node-addon-api').include\")",
        "<(module_root_dir)/include"
      ],
      "libraries": [
        "-L<(module_root_dir)/prebuilt",
        "-lkylinmask"
      ],
      "cflags": ["-std=c++17"],
      "cflags_cc": ["-std=c++17"],
      "defines": ["NAPI_CPP_EXCEPTIONS"],
      "xcode_settings": {
        "MACOSX_DEPLOYMENT_TARGET": "10.15",
        "OTHER_CPLUSPLUSFLAGS": ["-std=c++17", "-fexceptions"]
      },
      "msvs_settings": {
        "VCCLCompilerTool": {
          "ExceptionHandling": 1,
          "AdditionalOptions": ["/utf-8"]
        },
        "VCLinkerTool": {
          "AdditionalLibraryDirectories": "<(module_root_dir)\\prebuilt",
          "AdditionalOptions": [
            "/DEFAULTLIB:ws2_32.lib",
            "/DEFAULTLIB:ntdll.lib",
            "/DEFAULTLIB:bcrypt.lib",
            "/DEFAULTLIB:userenv.lib",
            "/DEFAULTLIB:synchronization.lib",
            "/DEFAULTLIB:advapi32.lib"
          ]
        }
      }
    }
  ]
}
