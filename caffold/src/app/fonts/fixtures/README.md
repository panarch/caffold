# Font test fixtures

Small fonts the uploaded-font tests read. Each is cut from
[`vercel/geist-font`](https://github.com/vercel/geist-font) release `v1.7.2`,
`geist-font-v1.7.2.zip`
(`7fc800d2ac6b92844895196e5041aca55d814c15db70c44f79b3b83ab82b04e2`), down to
printable ASCII, keeping every name record. `OFL.txt` is the release's license.

| Fixture | Source | What the tests use it for |
| --- | --- | --- |
| `GeistMono-Regular.ttf` | `GeistMono/ttf/GeistMono-Regular.ttf` | static monospaced Regular |
| `GeistMono-Bold.otf` | `GeistMono/otf/GeistMono-Bold.otf` | static monospaced Bold, OpenType |
| `GeistMono-Medium.ttf` | `GeistMono/ttf/GeistMono-Medium.ttf` | an unused weight; family name from name ID 16 |
| `GeistMono-Italic.ttf` | `GeistMono/ttf/GeistMono-Italic.ttf` | italic |
| `GeistMono-Variable.ttf` | `GeistMono/variable/GeistMono[wght].ttf` | monospaced variable, weights 100 to 900 |
| `GeistMono-Narrow.ttf` | the same, instanced to weights 300 to 500 | a variable range that misses 700 |
| `Geist-Variable.ttf` | `Geist/variable/Geist[wght].ttf` | proportional variable |
| `Geist-Regular.ttf` | `Geist/ttf/Geist-Regular.ttf` | static proportional |
| `GeistMono-Regular.woff2` | `GeistMono-Regular.ttf` above as WOFF2 | a web font |
| `GeistMono.ttc` | `GeistMono-Regular.ttf` above and the Bold TTF, cut the same way | a collection |

Made with fontTools `4.66.1` (Brotli `1.2.0`), for example:

```sh
fonttools subset GeistMono-Regular.ttf --unicodes=U+0020-007E --name-IDs='*' --name-languages='*' --output-file=GeistMono-Regular.ttf
fonttools varLib.instancer 'GeistMono[wght].ttf' wght=300:500 -o GeistMono-Narrow.ttf
```

`GeistMono.ttc` is the two subsets saved together with
`fontTools.ttLib.ttCollection.TTCollection`.

`preset.tar.xz` packages `GeistMono-Regular.ttf` and `OFL.txt` from this
directory as a USTAR archive compressed with XZ for offline preset installation tests.
