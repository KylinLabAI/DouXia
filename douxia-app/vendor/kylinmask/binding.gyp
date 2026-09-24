{
  "targets": [
    {
      "target_name": "kylinmask",
      "sources": ["native/kylinmask.cc"],
      "include_dirs": [
        "<!@(node -p \"require('node-addon-api').include\")",
        "<!@(node -e \"const p=require('path');const d=process.env.KYLINMASK_DIR?p.join(process.env.KYLINMASK_DIR,'include'):p.resolve(process.cwd(),'..','kylinmask-core','include');console.log(d)\")"
      ],
      "libraries": [
        "<!@(node -e \"const p=require('path');const ext=process.platform==='win32'?'lib':'a';const f=process.env.KYLINMASK_DIR?p.join(process.env.KYLINMASK_DIR,'lib','libkylinmask.'+ext):p.resolve(process.cwd(),'..','kylinmask-core','lib','libkylinmask.'+ext);console.log(f)\")"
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
          "AdditionalLibraryDirectories": "<!(node -e \"const p=require('path');const d=process.env.KYLINMASK_DIR?p.join(process.env.KYLINMASK_DIR,'lib'):p.resolve(process.cwd(),'..','kylinmask-core','lib');console.log(d)\")",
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
