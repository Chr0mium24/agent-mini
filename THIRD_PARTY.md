# 第三方代码

| 文件 | 来源 | 许可 |
|---|---|---|
| `public/heif.js`、`public/heif.wasm` | [libheif-js](https://github.com/catdad-experiments/libheif-js) 1.23.5，由 [libheif](https://github.com/strukturag/libheif) 和 [libde265](https://github.com/strukturag/libde265) 编译而来，未改动 | LGPL-3.0，全文见 `public/heif-LICENSE` |

它是单独的两个文件，由页面按需加载，可以直接换成你自己编译的版本。源码和编译方法在上面的仓库里。不需要 HEIC 支持的话，删掉这两个文件也能用，上传时会说这张图转不了。
